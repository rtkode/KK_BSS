"""Partners > Storefronts: the template library and each account's customer shop.

Templates are uploaded by the platform's admins (storefront.templates) and offered to every
account. An account's shop is set up by the account itself or any account above it
(storefront.manage): pick a template, fill in its settings, give it an address, check it with a
preview link, then open it. Opening needs a template and at least one catalogue on sale.

Every change is written to the audit log.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import (
    Branding,
    PartnerCatalogue,
    Storefront,
    StorefrontTemplate,
    StorefrontTemplateVersion,
    Tenant,
    TenantStatus,
    TenantType,
)
from app.models.base import utcnow
from app.services import audit, customers, partners
from app.services import business_types as btypes
from app.services import partner_rates as pr
from app.services import shop_domains as dns
from app.services import storefront_next as nxt
from app.services import storefront_templates as tpl
from app.services import storefronts as svc
from app.services.login_portal import clean_host
from app.services.media import MediaError, media_url, save_image
from app.services.tenancy import is_active_chain
from app.services.tenants import module_enabled

router = APIRouter(prefix="/storefronts", tags=["storefronts"])

ViewCtx = Annotated[SessionContext, Depends(require("storefront.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("storefront.manage"))]
TemplatesCtx = Annotated[SessionContext, Depends(require("storefront.templates"))]
DOMAIN = re.compile(r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")


# ---------------------------------------------------------------- shapes


class SubFieldOut(BaseModel):
    key: str
    label: str
    type: Literal["text", "textarea", "url"]
    max_length: int | None = None


class SettingFieldOut(BaseModel):
    key: str
    label: str
    type: tpl.FieldType
    default: Any = None
    help: str | None = None
    group: str | None = None
    options: list[str] = []
    max_length: int | None = None
    fields: list[SubFieldOut] = []
    max_items: int = 20
    option_help: dict[str, str] = {}
    preview: str | None = None


class TemplateVersionOut(BaseModel):
    id: str
    version: str
    files: int
    size_bytes: int
    notes: str | None
    settings: int
    sells: list[str]
    preview_url: str | None
    shops: int
    created_by: str | None
    created_at: datetime


class ShopTemplateOut(BaseModel):
    id: str
    key: str
    name: str
    description: str | None
    is_active: bool
    latest_version: str | None
    latest_version_id: str | None
    preview_url: str | None
    shops: int
    versions: list[TemplateVersionOut]
    created_at: datetime
    # The latest version has the drag-and-drop builder.
    builder: bool = False


class TemplatesOut(BaseModel):
    templates: list[ShopTemplateOut]
    can_upload: bool


class TemplateIn(BaseModel):
    is_active: bool


class ShopChatBot(BaseModel):
    id: str
    name: str
    live: bool


class ShopChat(BaseModel):
    enabled: bool
    # The chatbot picked (None: the account's first live one).
    bot_id: str | None
    # The account has the Customer service module (its chatbots need it).
    service: bool
    bots: list[ShopChatBot]
    # The bot the shop's pages show now (on, service on, bot live), if any.
    showing: str | None


class ShopChatIn(BaseModel):
    enabled: bool
    bot_id: str | None = Field(default=None, max_length=36)


class ShopAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    status: TenantStatus
    parent_name: str | None
    own: bool
    logo_url: str | None
    currency: str | None
    catalogues_on_sale: int
    template_name: str | None
    version: str | None
    newer_version: str | None
    enabled: bool
    open: bool
    address: str | None
    # Whose customer data settings the shop uses: its own, an account above it's, or the
    # defaults (edited under the shop's Customer data section).
    customer_data: Literal["own", "inherited", "default"]
    # The account's chatbot on the shop's pages (the switch on the shop's card).
    chat: ShopChat
    # Retail is one of the account's business types: without it the account can't have a shop
    # (the page shows "not enabled for storefront").
    retail: bool = True
    # The shop's front end: "static" (its template) or "nextjs" (Next.js server rendering).
    framework: Literal["static", "nextjs"] = "static"


class ShopCheckOut(BaseModel):
    key: str
    label: str
    done: bool


class StorefrontOut(BaseModel):
    account: ShopAccount
    template_id: str | None
    version_id: str | None
    template: ShopTemplateOut | None
    settings_schema: list[SettingFieldOut]
    settings: dict[str, Any]
    display_name: str | None
    domain: str | None
    # The last check of that domain ("Connect your own domain" window).
    domain_status: str | None = None
    domain_checked_at: datetime | None = None
    enabled: bool
    open: bool
    opened_at: datetime | None
    addresses: list[str]
    checks: list[ShopCheckOut]
    store_domain: str | None
    platform_host: str | None
    can_manage: bool
    updated_at: datetime | None
    updated_by: str | None
    # What the shop shows: its own logo and icon if uploaded, else the account's branding.
    logo_url: str | None
    favicon_url: str | None
    own_logo: bool
    own_favicon: bool
    # The shop's template version has the drag-and-drop builder (Builder page).
    builder: bool = False
    builder_published_at: datetime | None = None
    builder_changed: bool = False
    # The front end, and whether the platform's Next.js storefront server is set up
    # (NEXTJS_STORE_URL) and answering. A Next.js shop shows its template (or a "starting" page)
    # while it isn't.
    framework: Literal["static", "nextjs"] = "static"
    nextjs_configured: bool = False
    nextjs_ready: bool = False


class StorefrontIn(BaseModel):
    # Left out: keep the shop's front end as it is.
    framework: Literal["static", "nextjs"] | None = None
    template_id: str | None = Field(default=None, max_length=36)
    version_id: str | None = Field(default=None, max_length=36)
    display_name: str | None = Field(default=None, max_length=100)
    domain: str | None = Field(default=None, max_length=253)
    settings: dict[str, Any] = Field(default_factory=dict)


class ShopStatusIn(BaseModel):
    enabled: bool


class ShopPreviewOut(BaseModel):
    url: str
    expires_in: int


# ---------------------------------------------------------------- helpers


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _fallback(request: Request) -> str:
    return str(request.base_url)


def _is_platform(db: Session, ctx: SessionContext) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    return t is not None and t.type is TenantType.PLATFORM


def _account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _usage(db: Session) -> dict[str, int]:
    rows = db.execute(
        select(Storefront.version_id, func.count())
        .where(Storefront.version_id.is_not(None))
        .group_by(Storefront.version_id)
    ).tuples()
    return {vid: n for vid, n in rows if vid}


def _preview_url(v: StorefrontTemplateVersion) -> str | None:
    if not v.manifest.get("preview"):
        return None
    return f"/api/v1/storefronts/templates/{v.template_id}/versions/{v.id}/preview"


def _template_out(t: StorefrontTemplate, usage: dict[str, int]) -> ShopTemplateOut:
    versions = [
        TemplateVersionOut(
            id=v.id, version=v.version, files=v.files, size_bytes=v.size_bytes, notes=v.notes,
            settings=len(v.manifest.get("settings") or []),
            sells=list(v.manifest.get("sells") or ["esim"]), preview_url=_preview_url(v),
            shops=usage.get(v.id, 0), created_by=v.created_by, created_at=v.created_at,
        )
        for v in t.versions
    ]  # fmt: skip
    latest = t.latest
    return ShopTemplateOut(
        id=t.id, key=t.key, name=t.name, description=t.description, is_active=t.is_active,
        latest_version=latest.version if latest else None,
        latest_version_id=latest.id if latest else None,
        preview_url=_preview_url(latest) if latest else None,
        shops=sum(v.shops for v in versions), versions=versions, created_at=t.created_at,
        builder=bool(latest and latest.manifest.get("builder")),
    )  # fmt: skip


def _schema(v: StorefrontTemplateVersion | None) -> list[SettingFieldOut]:
    if v is None:
        return []
    return [SettingFieldOut.model_validate(f.model_dump()) for f in tpl.manifest_of(v).settings]


def _on_sale(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not ids:
        return {}
    return dict(
        db.execute(
            select(PartnerCatalogue.tenant_id, func.count())
            .where(PartnerCatalogue.tenant_id.in_(ids), PartnerCatalogue.status == "active")
            .group_by(PartnerCatalogue.tenant_id)
        )
        .tuples()
        .all()
    )


def _shop_account(
    db: Session, settings: SettingsDep, request: Request, ctx: SessionContext, t: Tenant,
    sf: Storefront | None, parents: dict[uuid.UUID, Tenant], on_sale: dict[uuid.UUID, int],
    currency: str | None,
) -> ShopAccount:  # fmt: skip
    parent = parents.get(t.parent_id) if t.parent_id else None
    latest = sf.template.latest if sf and sf.template else None
    newer = (
        latest.version
        if sf and sf.version and latest and latest.id != sf.version_id
        and tpl.version_tuple(latest.version) > tpl.version_tuple(sf.version.version)
        else None
    )  # fmt: skip
    shop = svc.Shop(sf, t) if sf else None
    owner = customers.settings_for(db, t.id).owner
    return ShopAccount(
        id=t.id, name=t.name, type=t.type.value, status=t.status,
        parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
        own=t.id == ctx.user.tenant_id, logo_url=media_url(t.logo_file), currency=currency,
        catalogues_on_sale=on_sale.get(t.id, 0),
        template_name=sf.template.name if sf and sf.template else None,
        version=sf.version.version if sf and sf.version else None, newer_version=newer,
        enabled=bool(sf and sf.enabled), open=bool(shop and svc.is_open(db, shop)),
        address=svc.addresses(settings, shop, _fallback(request))[0] if shop else None,
        customer_data="default" if owner is None else "own" if owner == t.id else "inherited",
        chat=_chat(db, t, sf),
        retail=btypes.storefront_allowed(db, t.id),
        framework=_framework(sf),
    )  # fmt: skip


def _framework(sf: Storefront | None) -> Literal["static", "nextjs"]:
    return "nextjs" if sf and sf.framework == nxt.NEXTJS else "static"


def _chat(db: Session, t: Tenant, sf: Storefront | None) -> ShopChat:
    bots = svc.chat_bots(db, t.id)
    showing = svc.chat_bot(db, sf)
    return ShopChat(
        enabled=bool(sf and sf.chat_enabled), bot_id=sf.chat_bot_id if sf else None,
        service=module_enabled(db, t.id, svc.CHAT_MODULE),
        bots=[ShopChatBot(id=b.id, name=b.name, live=b.status == "live") for b in bots],
        showing=showing.name if showing else None,
    )  # fmt: skip


def _checks(db: Session, t: Tenant, sf: Storefront | None, on_sale: int) -> list[ShopCheckOut]:
    return [
        ShopCheckOut(
            key="retail",
            label="Retail is one of the account's business types",
            done=btypes.storefront_allowed(db, t.id),
        ),
        ShopCheckOut(
            key="template",
            label="A template is picked, or the Next.js front end",
            done=svc.has_front(sf),
        ),
        ShopCheckOut(key="catalogues", label="At least one catalogue is on sale", done=on_sale > 0),
        ShopCheckOut(key="account", label="The account is active", done=is_active_chain(db, t.id)),
        ShopCheckOut(
            key="module",
            label="The Storefronts module is on for the account",
            done=module_enabled(db, t.id, "storefront"),
        ),
        # Without it the shop opens but shows no plans (nothing is on sale), so say so here.
        ShopCheckOut(
            key="catalogue_module",
            label="The Catalogue and pricing module is on for the account",
            done=module_enabled(db, t.id, "catalogue"),
        ),
        # Onboarding comes first (rajivt 2026-12-17): the shop opens only once the partner has
        # an active supplier, a rate card from the account above and a payment gateway.
        *[
            ShopCheckOut(key=k, label=_NEED_LABELS[k], done=ok)
            for k, ok in partners.shop_needs(db, t).items()
        ],
    ]


_NEED_LABELS = {
    "supplier": "An active supplier is given to the account",
    "rate_card": "A rate card from the account above is in use",
    "payments": "A payment gateway is switched on",
}


def _out(
    db: Session, settings: SettingsDep, request: Request, ctx: SessionContext, t: Tenant
) -> StorefrontOut:
    sf = db.get(Storefront, t.id)
    parents = {t.parent_id: db.get(Tenant, t.parent_id)} if t.parent_id else {}
    on_sale = _on_sale(db, [t.id])
    card = pr.active_card(db, t.id)
    acc = _shop_account(db, settings, request, ctx, t, sf, parents, on_sale,  # type: ignore[arg-type]
                        card.currency if card else None)  # fmt: skip
    shop = svc.Shop(sf, t) if sf else None
    b = db.get(Branding, t.id)
    base = urlsplit(settings.public_base_url or _fallback(request))
    return StorefrontOut(
        account=acc, template_id=sf.template_id if sf else None,
        version_id=sf.version_id if sf else None,
        template=_template_out(sf.template, _usage(db)) if sf and sf.template else None,
        settings_schema=_schema(sf.version if sf else None),
        settings=dict(sf.settings or {}) if sf else {},
        display_name=sf.display_name if sf else None, domain=sf.domain if sf else None,
        domain_status=sf.domain_status if sf and sf.domain else None,
        domain_checked_at=sf.domain_checked_at if sf and sf.domain else None,
        enabled=bool(sf and sf.enabled), open=acc.open, opened_at=sf.opened_at if sf else None,
        addresses=svc.addresses(settings, shop, _fallback(request)) if shop else [
            *([u] if (u := svc.subdomain_url(settings, t, _fallback(request))) else []),
            svc.path_url(settings, t, _fallback(request)),
        ],
        checks=_checks(db, t, sf, on_sale.get(t.id, 0)),
        store_domain=clean_host(settings.store_domain) or None, platform_host=base.hostname,
        can_manage="storefront.manage" in ctx.permissions,
        updated_at=sf.updated_at if sf else None, updated_by=sf.updated_by if sf else None,
        logo_url=media_url(svc.shop_logo(sf, t, b) if sf else (_b_logo(b) or t.logo_file)),
        favicon_url=media_url(svc.shop_favicon(sf, b) if sf else (b.favicon_file if b else None)),
        own_logo=bool(sf and sf.logo_file), own_favicon=bool(sf and sf.favicon_file),
        builder=bool(sf and sf.version and sf.version.manifest.get("builder")),
        builder_published_at=sf.layout_published_at if sf else None,
        builder_changed=bool(sf and sf.layout_draft is not None),
        framework=_framework(sf), nextjs_configured=nxt.configured(settings),
        nextjs_ready=nxt.ready(settings),
    )  # fmt: skip


def _b_logo(b: Branding | None) -> str | None:
    return b.logo_file if b else None


def _snap(sf: Storefront) -> dict[str, Any]:
    return {
        "framework": sf.framework,
        "template": sf.template.key if sf.template else None,
        "version": sf.version.version if sf.version else None,
        "display_name": sf.display_name, "domain": sf.domain, "enabled": sf.enabled,
        "logo": sf.logo_file, "favicon": sf.favicon_file,
        "settings": sorted((sf.settings or {}).keys()),
        "chat": sf.chat_enabled, "chat_bot": sf.chat_bot_id,
    }  # fmt: skip


def _record(
    db: Session, meta: MetaDep, ctx: SessionContext, sf: Storefront, action: str,
    before: dict[str, Any] | None,
) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=sf.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="storefront", entity_id=str(sf.tenant_id),
        before=before, after=_snap(sf),
    )  # fmt: skip


def _set_domain(sf: Storefront, domain: str | None) -> None:
    """A new domain starts unchecked."""
    if sf.domain != domain:
        sf.domain_status = sf.domain_checked_at = sf.domain_connected_at = None
    sf.domain = domain


def _clean_domain(db: Session, settings: SettingsDep, request: Request, tenant_id: uuid.UUID,
                  raw: str | None) -> str | None:  # fmt: skip
    domain = (raw or "").strip().lower().rstrip(".")
    if domain.startswith(("http://", "https://")):
        domain = urlsplit(domain).hostname or ""
    if not domain:
        return None
    if not DOMAIN.match(domain):
        raise _bad("Enter a domain name such as shop.example.com, without https://.")
    platform = urlsplit(settings.public_base_url or _fallback(request)).hostname
    store = clean_host(settings.store_domain)
    if domain == platform or (store and (domain == store or domain.endswith(f".{store}"))):
        raise _bad(
            "Use the partner's own domain here; the platform's addresses come by themselves."
        )
    if db.scalar(select(func.count()).where(Branding.custom_domain == domain)):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            [
                "That domain is a sign-in page's address. "
                "A shop needs its own, such as shop.example.com."
            ],
        )  # fmt: skip
    if db.scalar(select(func.count()).where(Storefront.domain == domain,
                                            Storefront.tenant_id != tenant_id)):  # fmt: skip
        raise HTTPException(
            status.HTTP_409_CONFLICT, ["That domain is already used by another shop."]
        )
    return domain


# ---------------------------------------------------------------- templates


@router.get("/templates", response_model=TemplatesOut)
def list_templates(db: DbDep, ctx: ViewCtx) -> TemplatesOut:
    platform = _is_platform(db, ctx)
    rows = db.scalars(select(StorefrontTemplate).order_by(StorefrontTemplate.name))
    usage = _usage(db)
    return TemplatesOut(
        templates=[_template_out(t, usage) for t in rows if platform or t.is_active],
        can_upload=platform and "storefront.templates" in ctx.permissions,
    )


@router.post("/templates", response_model=ShopTemplateOut, status_code=status.HTTP_201_CREATED)
async def upload_template(
    file: UploadFile, db: DbDep, meta: MetaDep, settings: SettingsDep, ctx: TemplatesCtx,
    notes: Annotated[str | None, Form(max_length=2000)] = None,
) -> ShopTemplateOut:  # fmt: skip
    """A new template, or a new version of one (same key in storefront.json, higher version)."""
    if not _is_platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    data = await file.read(settings.max_template_bytes + 1)
    try:
        v = tpl.install(db, settings, data, ctx.user.email, (notes or "").strip() or None)
    except tpl.TemplateError as e:
        raise _bad(str(e)) from None
    t = v.template
    audit.record(
        db, action="storefront.template.upload", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="storefront_template",
        entity_id=t.id, after={"key": t.key, "version": v.version, "files": v.files},
    )  # fmt: skip
    return _template_out(t, _usage(db))


@router.put("/templates/{template_id}", response_model=ShopTemplateOut)
def update_template(
    template_id: str, body: TemplateIn, db: DbDep, meta: MetaDep, ctx: TemplatesCtx
) -> ShopTemplateOut:
    if not _is_platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    t = db.get(StorefrontTemplate, template_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    before = {"is_active": t.is_active}
    t.is_active = body.is_active
    audit.record(
        db, action="storefront.template.update", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="storefront_template",
        entity_id=t.id, before=before, after={"is_active": t.is_active},
    )  # fmt: skip
    return _template_out(t, _usage(db))


@router.delete("/templates/{template_id}/versions/{version_id}", status_code=204)
def delete_version(
    template_id: str, version_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
    ctx: TemplatesCtx,
) -> None:  # fmt: skip
    """Remove a version no shop uses; removing the last one removes the template."""
    if not _is_platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    v = db.get(StorefrontTemplateVersion, version_id)
    if v is None or v.template_id != template_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if _usage(db).get(v.id):
        raise _bad("Shops use this version: move them to another version first.")
    t = v.template
    gone_template = len(t.versions) == 1
    if gone_template and db.scalar(select(func.count()).where(Storefront.template_id == t.id)):
        raise _bad("Shops use this template.")
    audit.record(
        db, action="storefront.template.delete", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="storefront_template",
        entity_id=t.id, before={"key": t.key, "version": v.version},
    )  # fmt: skip
    tpl.remove_files(settings, v)
    if gone_template:
        db.delete(t)
    else:
        t.versions.remove(v)
        db.delete(v)


@router.get("/templates/{template_id}/versions/{version_id}/preview", include_in_schema=False)
def template_preview(
    template_id: str, version_id: str, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> FileResponse:
    v = db.get(StorefrontTemplateVersion, version_id)
    pic = v.manifest.get("preview") if v is not None and v.template_id == template_id else None
    path = tpl.file_path(settings, v, pic) if v is not None and pic else None
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(path, media_type=tpl.content_type(path),
                        headers={"Cache-Control": "private, max-age=3600"})  # fmt: skip


# ---------------------------------------------------------------- shops


@router.get("/accounts", response_model=list[ShopAccount])
def accounts(request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx) -> list[ShopAccount]:
    """The accounts whose shop the caller can see: its own (unless it is the platform) and every
    partner, sub-partner and reseller below it."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = [t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
            if t.type is not TenantType.PLATFORM]  # fmt: skip
    tids = [t.id for t in rows]
    parents = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    shops = {s.tenant_id: s for s in db.scalars(select(Storefront).where(
        Storefront.tenant_id.in_(tids or [uuid.uuid4()])))}  # fmt: skip
    on_sale = _on_sale(db, tids)
    cards = pr.active_cards(db, tids)
    out = [
        _shop_account(db, settings, request, ctx, t, shops.get(t.id), parents, on_sale,
                      cards[t.id].currency if t.id in cards else None)
        for t in rows
    ]  # fmt: skip
    out.sort(key=lambda a: (not a.own, not a.enabled, a.name.lower()))
    return out


@router.get("/{tenant_id}", response_model=StorefrontOut)
def get_storefront(
    tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> StorefrontOut:
    return _out(db, settings, request, ctx, _account(db, ctx, tenant_id))


@router.put("/{tenant_id}", response_model=StorefrontOut)
def save_storefront(
    tenant_id: uuid.UUID, body: StorefrontIn, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> StorefrontOut:  # fmt: skip
    """Pick the template (and version), its settings, the shop's name and domain."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    before = _snap(sf) if sf else None
    if sf is None:
        sf = Storefront(tenant_id=t.id, settings={}, enabled=False)
        db.add(sf)
    framework = body.framework or sf.framework or nxt.STATIC
    if body.template_id is None:
        if sf.enabled and framework != nxt.NEXTJS:
            raise _bad("Close the shop before taking its template away.")
        sf.template_id = sf.version_id = None
        sf.template = sf.version = None
    else:
        tmpl = db.get(StorefrontTemplate, body.template_id)
        if tmpl is None or not tmpl.versions:
            raise _bad("Pick one of the templates.")
        if not tmpl.is_active and sf.template_id != tmpl.id and not _is_platform(db, ctx):
            raise _bad("That template is no longer offered.")
        if body.version_id:
            v = next((x for x in tmpl.versions if x.id == body.version_id), None)
            if v is None:
                raise _bad("Pick a version of that template.")
        elif sf.template_id == tmpl.id and sf.version is not None:
            v = sf.version  # same template: stay on its version unless asked
        else:
            v = tmpl.latest
        try:
            assert v is not None
            # Moving to another template: values made for the old one that don't fit are dropped.
            sf.settings = tpl.clean_settings(
                tpl.manifest_of(v), body.settings or {}, keep_what_fits=sf.template_id != tmpl.id
            )
        except tpl.TemplateError as e:
            raise _bad(str(e)) from None
        sf.template, sf.version = tmpl, v
    sf.framework = framework
    sf.display_name = (body.display_name or "").strip() or None
    _set_domain(sf, _clean_domain(db, settings, request, t.id, body.domain))
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, "storefront.update", before)
    return _out(db, settings, request, ctx, t)


@router.post("/{tenant_id}/status", response_model=StorefrontOut)
def set_status(
    tenant_id: uuid.UUID, body: ShopStatusIn, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> StorefrontOut:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    if sf is None:
        raise _bad("Pick a template first.")
    before = _snap(sf)
    if body.enabled:
        missing = [c.label for c in _checks(db, t, sf, _on_sale(db, [t.id]).get(t.id, 0))
                   if not c.done]  # fmt: skip
        if missing:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, missing)
        if not sf.enabled:
            sf.opened_at = utcnow()
    sf.enabled = body.enabled
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, "storefront.open" if body.enabled else "storefront.close", before)
    return _out(db, settings, request, ctx, t)


@router.post("/{tenant_id}/chat", response_model=ShopAccount)
def set_chat(
    tenant_id: uuid.UUID, body: ShopChatIn, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> ShopAccount:  # fmt: skip
    """Show the account's chatbot on its shop, or take it off. The bot is the account's own, so
    it answers with that account's customers, eSIMs, tickets and knowledge base."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    before = _snap(sf) if sf else None
    bots = svc.chat_bots(db, t.id)
    if body.bot_id is not None and not any(b.id == body.bot_id for b in bots):
        raise _bad("Pick one of this account's chatbots.")
    if body.enabled:
        if not module_enabled(db, t.id, svc.CHAT_MODULE):
            raise _bad("Turn on Customer service for this account first: its chatbot needs it.")
        live = [b for b in bots if b.status == "live"]
        picked = next((b for b in bots if b.id == body.bot_id), None) if body.bot_id else None
        if picked is not None and picked.status != "live":
            raise _bad(f"{picked.name} isn't live yet. Put it live under Customer service first.")
        if not live:
            raise _bad("This account has no live chatbot yet. Set one up under Customer service.")
    if sf is None:
        sf = Storefront(tenant_id=t.id, settings={}, enabled=False)
        db.add(sf)
    sf.chat_enabled = body.enabled
    if body.bot_id is not None or body.enabled:
        sf.chat_bot_id = body.bot_id
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, "storefront.chat_on" if body.enabled else "storefront.chat_off",
            before)  # fmt: skip
    parent = db.get(Tenant, t.parent_id) if t.parent_id else None
    parents = {parent.id: parent} if parent else {}
    cards = pr.active_cards(db, [t.id])
    return _shop_account(db, settings, request, ctx, t, sf, parents, _on_sale(db, [t.id]),
                         cards[t.id].currency if t.id in cards else None)  # fmt: skip


@router.post("/{tenant_id}/preview", response_model=ShopPreviewOut)
def preview_link(
    tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> ShopPreviewOut:
    """A link that shows the shop for a few hours, open or not (for checking it first)."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    if not svc.has_front(sf):
        raise _bad("Pick a template first.")
    assert sf is not None
    url = svc.addresses(settings, svc.Shop(sf, t), _fallback(request))[-1]
    token = svc.preview_token(settings, t.id)
    # Templates route with the hash; Next.js shops have real paths.
    tail = "" if sf.framework == nxt.NEXTJS else "#/"
    return ShopPreviewOut(url=f"{url}?preview={token}{tail}", expires_in=svc.PREVIEW_TTL)


ImageKind = Literal["logo", "favicon"]


@router.post("/{tenant_id}/images/{kind}", response_model=StorefrontOut)
def upload_image(
    tenant_id: uuid.UUID, kind: ImageKind, file: UploadFile, request: Request, db: DbDep,
    meta: MetaDep, settings: SettingsDep, ctx: ManageCtx,
) -> StorefrontOut:  # fmt: skip
    """The shop's own logo (PNG, JPG or WebP) or browser-tab icon (also ICO). Without one the
    shop shows the account's branding."""
    t = _account(db, ctx, tenant_id)
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        name = save_image(settings, data, allow_ico=kind == "favicon")
    except MediaError as exc:
        raise _bad(str(exc)) from None
    sf = db.get(Storefront, t.id)
    before = _snap(sf) if sf else None
    if sf is None:
        sf = Storefront(tenant_id=t.id, settings={}, enabled=False)
        db.add(sf)
    if kind == "logo":
        sf.logo_file = name
    else:
        sf.favicon_file = name
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, f"storefront.{kind}_changed", before)
    return _out(db, settings, request, ctx, t)


@router.delete("/{tenant_id}/images/{kind}", response_model=StorefrontOut)
def remove_image(
    tenant_id: uuid.UUID, kind: ImageKind, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> StorefrontOut:  # fmt: skip
    """Back to the account's branding logo or icon."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    if sf is not None and (sf.logo_file if kind == "logo" else sf.favicon_file):
        before = _snap(sf)
        if kind == "logo":
            sf.logo_file = None
        else:
            sf.favicon_file = None
        sf.updated_by = ctx.user.email
        db.flush()
        _record(db, meta, ctx, sf, f"storefront.{kind}_removed", before)
    return _out(db, settings, request, ctx, t)


# ---------------------------------------------------------------- own domain


class DnsRecordOut(BaseModel):
    type: Literal["A", "CNAME"]
    host: str
    value: str | None
    required: bool


class DomainCheckOut(BaseModel):
    found_ips: list[str]
    found_alias: str | None
    expected_ips: list[str]
    dns_ok: bool
    reaches: bool
    https: bool
    # not_found (the name doesn't resolve yet), elsewhere (points at another server),
    # no_answer (points here, but the server doesn't answer for it), "" when connected.
    message: str


class DomainOut(BaseModel):
    domain: str | None
    # What the window shows for: the saved domain, or the one being typed (?domain=).
    planned: str | None
    root: str | None
    is_root: bool
    records: list[DnsRecordOut]
    target_host: str | None
    target_ip: str | None
    status: Literal["not_set", "waiting", "pointing", "connected"]
    checked_at: datetime | None
    connected_at: datetime | None
    check: DomainCheckOut | None = None
    can_manage: bool


class DomainIn(BaseModel):
    domain: str | None = Field(default=None, max_length=253)


def _host(settings: SettingsDep, request: Request) -> str | None:
    return urlsplit(settings.public_base_url or _fallback(request)).hostname


def _domain_out(
    settings: SettingsDep, request: Request, ctx: SessionContext, sf: Storefront | None,
    planned: str | None = None, result: dns.Check | None = None,
) -> DomainOut:  # fmt: skip
    saved = sf.domain if sf else None
    show = planned or saved
    p = dns.plan(settings, show, _host(settings, request)) if show else None
    status_ = (sf.domain_status if sf and saved and show == saved else None) or (
        "waiting" if show else "not_set"
    )
    return DomainOut(
        domain=saved, planned=show, root=p.root if p else None, is_root=bool(p and p.is_root),
        records=[DnsRecordOut(type=r.type, host=r.host, value=r.value, required=r.required)
                 for r in (p.records if p else [])],
        target_host=p.target_host if p else dns.targets(settings, _host(settings, request))[0],
        target_ip=p.target_ip if p else dns.targets(settings, _host(settings, request))[1],
        status=status_,
        checked_at=sf.domain_checked_at if sf and saved else None,
        connected_at=sf.domain_connected_at if sf and saved else None,
        check=DomainCheckOut(
            found_ips=result.found_ips, found_alias=result.found_alias,
            expected_ips=result.expected_ips, dns_ok=result.dns_ok, reaches=result.reaches,
            https=result.https, message=result.message,
        ) if result else None,
        can_manage="storefront.manage" in ctx.permissions,
    )  # fmt: skip


@router.get("/{tenant_id}/domain", response_model=DomainOut)
def get_domain(
    tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx,
    domain: str | None = None,
) -> DomainOut:  # fmt: skip
    """The shop's own domain and the DNS records to add at the registrar. With ?domain= the
    records for a domain being typed (nothing saved)."""
    t = _account(db, ctx, tenant_id)
    planned = (domain or "").strip().lower().rstrip(".") or None
    if planned and planned.startswith(("http://", "https://")):
        planned = urlsplit(planned).hostname
    if planned and not DOMAIN.match(planned):
        planned = None
    return _domain_out(settings, request, ctx, db.get(Storefront, t.id), planned)


@router.put("/{tenant_id}/domain", response_model=DomainOut)
def save_domain(
    tenant_id: uuid.UUID, body: DomainIn, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> DomainOut:  # fmt: skip
    """Save (or, with null, remove) the shop's own domain; nothing else of the shop changes."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    before = _snap(sf) if sf else None
    if sf is None:
        sf = Storefront(tenant_id=t.id, settings={}, enabled=False)
        db.add(sf)
    _set_domain(sf, _clean_domain(db, settings, request, t.id, body.domain))
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, "storefront.domain", before)
    return _domain_out(settings, request, ctx, sf)


@router.post("/{tenant_id}/domain/check", response_model=DomainOut)
def check_domain(
    tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep, ctx: ManageCtx,
) -> DomainOut:  # fmt: skip
    """Look the saved domain up: does it point here, and does this server answer for it."""
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    if sf is None or not sf.domain:
        raise _bad("Save the domain first.")
    result = dns.check(settings, sf.domain, _host(settings, request))
    now = utcnow()
    sf.domain_status, sf.domain_checked_at = result.status, now
    if result.status == "connected":
        sf.domain_connected_at = sf.domain_connected_at or now
    db.flush()
    return _domain_out(settings, request, ctx, sf, result=result)
