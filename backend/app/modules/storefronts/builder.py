"""Partners > Storefronts > a shop > Builder: the drag-and-drop page builder.

Only for shops on a template with a `builder` section (services/storefront_builder.py). The
partner works on a draft (saved as they go, never seen by customers) and publishes it when it is
ready; every published layout is kept (the newest 20) so they can go back to one. Pictures are
uploaded into the shop's own list and the shop serves them from the Store API.

Publishing, discarding, restoring and uploads are written to the audit log; draft saves are not
(they happen every few seconds while someone works).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep
from app.models import Storefront, StorefrontLayout, Tenant
from app.models.base import utcnow
from app.services import audit
from app.services import storefront_builder as sb
from app.services import storefronts as svc
from app.services.media import MediaError, media_url, save_image

from .router import ManageCtx, ViewCtx, _account, _bad, _fallback

router = APIRouter(prefix="/storefronts", tags=["storefronts"])

KEEP = 20
MAX_ASSETS = 200
MAX_IMAGE = 5 * 1024 * 1024


class BuilderAsset(BaseModel):
    name: str
    ref: str
    url: str


class BuilderVersion(BaseModel):
    id: str
    note: str | None
    blocks: int
    created_by: str | None
    created_at: datetime


class BuilderTemplate(BaseModel):
    key: str
    name: str
    version: str


class BuilderOut(BaseModel):
    tenant_id: uuid.UUID
    shop_name: str
    template: BuilderTemplate
    # The template's builder section: pages, theme and style fields, blocks, presets.
    spec: dict[str, Any]
    draft: dict[str, Any]
    published: dict[str, Any] | None
    published_at: datetime | None
    published_by: str | None
    # The draft differs from what customers see.
    changed: bool
    assets: list[BuilderAsset]
    history: list[BuilderVersion]
    can_manage: bool
    open: bool
    # The shop's preview link (no hash) and its Store API, for the live canvas and pickers.
    preview_url: str
    store_api: str
    preview_token: str
    address: str


class DraftIn(BaseModel):
    layout: dict[str, Any]


class DraftOut(BaseModel):
    draft: dict[str, Any]
    changed: bool
    saved_at: datetime


class PublishIn(BaseModel):
    note: str | None = Field(default=None, max_length=200)


# ---------------------------------------------------------------- helpers


ShopSpec = tuple[Tenant, Storefront, sb.BuilderSpec]


def _shop(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> ShopSpec:
    t = _account(db, ctx, tenant_id)
    sf = db.get(Storefront, t.id)
    spec = sb.spec_of(sf.version.manifest) if sf and sf.version else None
    if sf is None or spec is None:
        raise _bad("This shop's template has no builder. Pick one that has, such as Studio.")
    return t, sf, spec


def _count(layout: dict[str, Any]) -> int:
    return (
        len(layout.get("top") or [])
        + len(layout.get("bottom") or [])
        + sum(len(p.get("blocks") or []) for p in layout.get("pages") or [])
    )


def _out(db: Session, settings: SettingsDep, request: Request, ctx: SessionContext, t: Tenant,
         sf: Storefront, spec: sb.BuilderSpec) -> BuilderOut:  # fmt: skip
    draft = sb.draft_of(sf, spec)
    published = sb.published_of(sf, spec)
    history = db.scalars(
        select(StorefrontLayout).where(StorefrontLayout.tenant_id == t.id)
        .order_by(StorefrontLayout.created_at.desc()).limit(KEEP)
    )  # fmt: skip
    shop = svc.Shop(sf, t)
    preview = svc.path_url(settings, t, _fallback(request))
    token = svc.preview_token(settings, t.id)
    v = sf.version
    assert v is not None
    return BuilderOut(
        tenant_id=t.id, shop_name=sf.display_name or t.name,
        template=BuilderTemplate(key=v.template.key, name=v.template.name, version=v.version),
        spec=spec.model_dump(mode="json"), draft=draft, published=published,
        published_at=sf.layout_published_at, published_by=sf.layout_published_by,
        changed=published is None or draft != published,
        assets=[BuilderAsset(name=n, ref=f"asset:{n}", url=media_url(n) or "")
                for n in reversed(sf.layout_assets or [])],
        history=[BuilderVersion(id=h.id, note=h.note, blocks=h.blocks, created_by=h.created_by,
                                created_at=h.created_at) for h in history],
        can_manage="storefront.manage" in ctx.permissions,
        open=svc.is_open(db, shop),
        preview_url=f"{preview}?preview={token}", store_api=f"/store-api/v1/stores/{t.slug}",
        preview_token=token, address=svc.addresses(settings, shop, _fallback(request))[0],
    )  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, sf: Storefront, action: str,
            after: dict[str, Any]) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=sf.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="storefront", entity_id=str(sf.tenant_id),
        after=after,
    )  # fmt: skip


# ---------------------------------------------------------------- the builder


@router.get("/{tenant_id}/builder", response_model=BuilderOut)
def get_builder(tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep,
                ctx: ViewCtx) -> BuilderOut:  # fmt: skip
    t, sf, spec = _shop(db, ctx, tenant_id)
    return _out(db, settings, request, ctx, t, sf, spec)


@router.put("/{tenant_id}/builder/draft", response_model=DraftOut)
def save_draft(tenant_id: uuid.UUID, body: DraftIn, db: DbDep, ctx: ManageCtx) -> DraftOut:
    """The partner's work in progress (the builder saves it as they go)."""
    _, sf, spec = _shop(db, ctx, tenant_id)
    try:
        draft = sb.clean_layout(spec, body.layout, assets=sb.layout_assets(sf), fill=True)
    except sb.BuilderError as e:
        raise _bad(str(e)) from None
    changed = draft != sb.published_of(sf, spec)
    # A draft that matches the live shop isn't kept (the shop list says "unpublished changes").
    sf.layout_draft = draft if changed else None
    sf.updated_by = ctx.user.email
    db.flush()
    return DraftOut(draft=draft, changed=changed, saved_at=utcnow())


@router.post("/{tenant_id}/builder/publish", response_model=BuilderOut)
def publish(tenant_id: uuid.UUID, body: PublishIn, request: Request, db: DbDep, meta: MetaDep,
            settings: SettingsDep, ctx: ManageCtx) -> BuilderOut:  # fmt: skip
    """The draft becomes what customers see, and is kept in the history."""
    t, sf, spec = _shop(db, ctx, tenant_id)
    layout = sb.draft_of(sf, spec)
    sf.layout = layout
    sf.layout_draft = None
    sf.layout_published_at = utcnow()
    sf.layout_published_by = ctx.user.email
    sf.updated_by = ctx.user.email
    note = (body.note or "").strip() or None
    db.add(StorefrontLayout(tenant_id=t.id, layout=layout, note=note, blocks=_count(layout),
                            created_by=ctx.user.email))  # fmt: skip
    db.flush()
    keep = list(db.scalars(
        select(StorefrontLayout.id).where(StorefrontLayout.tenant_id == t.id)
        .order_by(StorefrontLayout.created_at.desc()).limit(KEEP)
    ))  # fmt: skip
    db.execute(delete(StorefrontLayout).where(StorefrontLayout.tenant_id == t.id,
                                              StorefrontLayout.id.not_in(keep)))  # fmt: skip
    _record(
        db,
        meta,
        ctx,
        sf,
        "storefront.layout_published",
        {"blocks": _count(layout), "pages": len(layout["pages"]), "note": note},
    )
    return _out(db, settings, request, ctx, t, sf, spec)


@router.post("/{tenant_id}/builder/discard", response_model=BuilderOut)
def discard(tenant_id: uuid.UUID, request: Request, db: DbDep, meta: MetaDep,
            settings: SettingsDep, ctx: ManageCtx) -> BuilderOut:  # fmt: skip
    """Throw the draft away: back to what customers see."""
    t, sf, spec = _shop(db, ctx, tenant_id)
    sf.layout_draft = None
    db.flush()
    _record(db, meta, ctx, sf, "storefront.layout_discarded", {})
    return _out(db, settings, request, ctx, t, sf, spec)


@router.post("/{tenant_id}/builder/history/{layout_id}/restore", response_model=BuilderOut)
def restore(tenant_id: uuid.UUID, layout_id: str, request: Request, db: DbDep, meta: MetaDep,
            settings: SettingsDep, ctx: ManageCtx) -> BuilderOut:  # fmt: skip
    """An earlier published layout becomes the draft (publish it to put it live again)."""
    t, sf, spec = _shop(db, ctx, tenant_id)
    h = db.get(StorefrontLayout, layout_id[:36])
    if h is None or h.tenant_id != t.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    try:
        sf.layout_draft = sb.clean_layout(spec, h.layout, assets=sb.layout_assets(sf), fill=True)
    except sb.BuilderError as e:
        raise _bad(str(e)) from None
    db.flush()
    _record(db, meta, ctx, sf, "storefront.layout_restored", {"from": h.id})
    return _out(db, settings, request, ctx, t, sf, spec)


@router.post("/{tenant_id}/builder/assets", response_model=BuilderAsset,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def upload_asset(tenant_id: uuid.UUID, file: UploadFile, db: DbDep, meta: MetaDep,
                 settings: SettingsDep, ctx: ManageCtx) -> BuilderAsset:  # fmt: skip
    """A picture for the builder (PNG, JPG or WebP, up to 5 MB)."""
    _, sf, _spec = _shop(db, ctx, tenant_id)
    if len(sf.layout_assets or []) >= MAX_ASSETS:
        raise _bad(f"A shop holds at most {MAX_ASSETS} pictures: remove some first.")
    data = file.file.read(MAX_IMAGE + 1)
    try:
        name = save_image(settings, data, allow_ico=False, max_bytes=MAX_IMAGE)
    except MediaError as exc:
        raise _bad(str(exc)) from None
    sf.layout_assets = [*(sf.layout_assets or []), name]
    sf.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, sf, "storefront.layout_picture_added", {"picture": name})
    return BuilderAsset(name=name, ref=f"asset:{name}", url=media_url(name) or "")


@router.delete("/{tenant_id}/builder/assets/{name}", status_code=204)
def remove_asset(tenant_id: uuid.UUID, name: str, db: DbDep, meta: MetaDep,
                 ctx: ManageCtx) -> None:  # fmt: skip
    """Take a picture out of the shop's list. One the draft, the live shop or a kept version
    still uses stays."""
    _, sf, _spec = _shop(db, ctx, tenant_id)
    if name not in (sf.layout_assets or []):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    used = sb.assets_in(sf.layout) | sb.assets_in(sf.layout_draft)
    for h in db.scalars(select(StorefrontLayout.layout).where(
            StorefrontLayout.tenant_id == sf.tenant_id)):  # fmt: skip
        used |= sb.assets_in(h)
    if name in used:
        raise _bad("The shop uses this picture: take it out of the pages first.")
    sf.layout_assets = [n for n in sf.layout_assets if n != name]
    db.flush()
    _record(db, meta, ctx, sf, "storefront.layout_picture_removed", {"picture": name})
