"""Admin screens for API access: the B2B and B2C APIs, each with Development and Production.

Keys (create, rotate, revoke, recent calls), what is still missing before an API can be used,
which catalogues are open for B2C, and the developer guides. B2B needs the api.credentials.*
rights, B2C its own b2c.* rights."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core import catalog
from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import (
    ApiCredential,
    ApiCredentialStatus,
    ApiEnvironment,
    ApiRequestLog,
    AuditLog,
    PartnerCatalogue,
    SimCard,
    Tenant,
    User,
    UserStatus,
)
from app.models.base import utcnow
from app.modules.system.database_router import Confirm, _reauth
from app.services import (
    api_guide,
    api_keys,
    audit,
    b2b_orders,
    business_types,
    mail,
    payments,
    wallets,
)
from app.services import catalogues as cat
from app.services import storefronts as shops
from app.services.tenants import enabled_modules

router = APIRouter(prefix="/api-credentials", tags=["partner api keys"])

ViewCtx = Annotated[SessionContext, Depends(require_any("api.credentials.view", "b2c.view"))]
ManageCtx = Annotated[
    SessionContext, Depends(require_any("api.credentials.manage", "b2c.manage"))
]
B2cViewCtx = Annotated[SessionContext, Depends(require("b2c.view"))]
B2cManageCtx = Annotated[SessionContext, Depends(require("b2c.manage"))]
Api = Literal["b2b", "b2c"]
RIGHTS = {"b2b": "api.credentials", "b2c": "b2c"}


def _need(ctx: SessionContext, api: str, what: Literal["view", "manage"]) -> None:
    """The guards above let either API's people in; this checks the right one."""
    if f"{RIGHTS[api]}.{what}" not in ctx.permissions:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")


class CredentialOut(BaseModel):
    id: uuid.UUID
    tenant_id: uuid.UUID
    api: Api
    name: str
    environment: ApiEnvironment
    key_hint: str
    scopes: list[str]
    ip_allowlist: list[str]
    websites: list[str]
    status: ApiCredentialStatus
    paused: bool
    expired: bool
    expires_at: datetime | None
    previous_key_valid_until: datetime | None
    last_used_at: datetime | None
    last_used_ip: str | None
    created_at: datetime
    created_by: str | None
    rotated_at: datetime | None
    rate_per_minute: int | None
    daily_orders: int | None
    daily_spend: float | None
    # Used today of the daily limits (B2B Production).
    orders_today: int
    spent_today: float
    calls_24h: int
    errors_24h: int
    # What makes the key less safe than it could be: no_ip_list, no_daily_limit, no_expiry,
    # expires_soon, unused, creator_left.
    warnings: list[str]


class CredentialIssued(BaseModel):
    credential: CredentialOut
    api_key: str


class ScopeOption(BaseModel):
    key: str
    description: str
    available: bool


class ApiOptions(BaseModel):
    module_enabled: bool
    live_approved: bool
    sandbox_available: bool
    scopes: list[ScopeOption]
    base_path: str
    base_url: str
    # The caller may switch the API on for this account, and approve Production.
    can_switch: bool
    can_approve: bool
    # B2B: orders are paid from the prepaid wallet, so the account must have one.
    wallet: bool
    currency: str | None
    default_rate: int
    max_rate: int
    # The API is reached over https, so keys can't be read on the way.
    secure: bool


class B2cCatalogue(BaseModel):
    id: str
    name: str
    status: str
    plans: int
    countries: int
    open: bool
    # eSIMs allotted to the account that fit this catalogue's supplier and type.
    stock: int


class B2cSetup(BaseModel):
    """What a B2C sale needs: catalogues open for it, allotted eSIMs and a payment gateway."""

    catalogues: list[B2cCatalogue]
    allotted: int
    payments_ready: bool
    payments_mode: str | None
    sells_retail: bool


class B2cOpenForm(BaseModel):
    open: bool


class GuideOut(BaseModel):
    html: str
    filename: str


class Limits(BaseModel):
    rate_per_minute: int | None = Field(default=None, ge=1, le=api_keys.MAX_RATE)
    daily_orders: int | None = Field(default=None, ge=1, le=1_000_000)
    daily_spend: Decimal | None = Field(default=None, gt=0, le=10_000_000, decimal_places=2)


class CredentialCreate(BaseModel):
    tenant_id: uuid.UUID | None = None
    api: Api = "b2b"
    name: str = Field(min_length=2, max_length=100)
    environment: ApiEnvironment = ApiEnvironment.SANDBOX
    scopes: list[str] = []
    ip_allowlist: list[str] = Field(default=[], max_length=50)
    websites: list[str] = Field(default=[], max_length=20)
    expires_at: datetime | None = None
    limits: Limits = Limits()
    # The caller's password (and code), needed for whatever touches a Production key.
    proof: Confirm | None = None


class CredentialUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=100)
    ip_allowlist: list[str] | None = Field(default=None, max_length=50)
    websites: list[str] | None = Field(default=None, max_length=20)
    limits: Limits | None = None
    proof: Confirm | None = None


class ResumeForm(BaseModel):
    proof: Confirm | None = None


class StopForm(BaseModel):
    tenant_id: uuid.UUID | None = None
    api: Api


class StopOut(BaseModel):
    stopped: int


class KeyEvent(BaseModel):
    created_at: datetime
    action: str
    key_name: str
    environment: str
    by: str | None
    ip: str | None


class RotateForm(BaseModel):
    proof: Confirm | None = None
    grace_hours: int = Field(default=24, ge=0, le=api_keys.MAX_GRACE_HOURS)


class RequestLogOut(BaseModel):
    created_at: datetime
    method: str
    path: str
    status_code: int
    duration_ms: int
    ip: str | None
    error: str | None
    request_id: str | None


UNUSED_DAYS = 90
SOON_DAYS = 14


def _warnings(c: ApiCredential, now: datetime, creator: User | None) -> list[str]:
    if c.status is not ApiCredentialStatus.ACTIVE or c.environment is not ApiEnvironment.LIVE:
        return []
    out = []
    if c.api == "b2b":
        if not c.ip_allowlist:
            out.append("no_ip_list")
        if c.daily_orders is None and c.daily_spend is None and "orders.write" in c.scopes:
            out.append("no_daily_limit")
        if c.expires_at is None:
            out.append("no_expiry")
    if c.expires_at is not None and now < c.expires_at <= now + timedelta(days=SOON_DAYS):
        out.append("expires_soon")
    if (c.last_used_at or c.created_at) < now - timedelta(days=UNUSED_DAYS):
        out.append("unused")
    if c.created_by is not None and (creator is None or creator.status is not UserStatus.ACTIVE):
        out.append("creator_left")
    return out


def _one(db: DbDep, c: ApiCredential) -> CredentialOut:
    return _all(db, [c])[0]


def _all(db: DbDep, creds: list[ApiCredential]) -> list[CredentialOut]:
    ids = [c.id for c in creds]
    if not ids:
        return []
    calls = {
        k: (int(n), int(bad or 0))
        for k, n, bad in db.execute(
            select(
                ApiRequestLog.credential_id,
                func.count(),
                func.sum(ApiRequestLog.status_code >= 400),
            )
            .where(
                ApiRequestLog.credential_id.in_(ids),
                ApiRequestLog.created_at > utcnow() - timedelta(days=1),
            )
            .group_by(ApiRequestLog.credential_id)
        ).tuples()
    }
    used = b2b_orders.today(db, ids)
    people = {
        u.id: u
        for u in db.scalars(
            select(User).where(User.id.in_({c.created_by for c in creds if c.created_by}))
        )
    }
    return [
        _out(
            c,
            calls.get(c.id, (0, 0)),
            used.get(c.id, (0, Decimal(0))),
            people.get(c.created_by) if c.created_by else None,
        )
        for c in creds
    ]


def _out(
    c: ApiCredential, calls: tuple[int, int], used: tuple[int, Decimal], creator: User | None
) -> CredentialOut:
    now = utcnow()
    grace = c.previous_expires_at if c.previous_expires_at and c.previous_expires_at > now else None
    return CredentialOut(
        id=c.id,
        tenant_id=c.tenant_id,
        api="b2c" if c.api == "b2c" else "b2b",
        name=c.name,
        environment=c.environment,
        key_hint=f"{api_keys.PREFIX[c.api, c.environment]}{c.public_id}_…",
        scopes=list(c.scopes),
        ip_allowlist=list(c.ip_allowlist),
        websites=list(c.websites or []),
        status=c.status,
        paused=c.paused_at is not None and c.status is ApiCredentialStatus.ACTIVE,
        expired=c.expires_at is not None and c.expires_at <= now,
        expires_at=c.expires_at,
        previous_key_valid_until=grace,
        last_used_at=c.last_used_at,
        last_used_ip=c.last_used_ip,
        created_at=c.created_at,
        created_by=creator.email if creator is not None else None,
        rotated_at=c.rotated_at,
        rate_per_minute=c.rate_per_minute,
        daily_orders=c.daily_orders,
        daily_spend=float(c.daily_spend) if c.daily_spend is not None else None,
        orders_today=used[0],
        spent_today=float(used[1]),
        calls_24h=calls[0],
        errors_24h=calls[1],
        warnings=_warnings(c, now, creator),
    )


def _prove(request: Request, db: DbDep, settings: SettingsDep, ctx: SessionContext,
           env: ApiEnvironment, proof: Confirm | None) -> None:  # fmt: skip
    """A session left open, or stolen, must not be enough to get or loosen a Production key."""
    if env is not ApiEnvironment.LIVE:
        return
    if proof is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "confirm_with_password")
    _reauth(request, db, settings, ctx.user, proof)


def _notice(
    db: DbDep, mailer: MailerDep, ctx: SessionContext, c: ApiCredential, change: str
) -> None:
    """Security notice to everyone who manages the account's keys (Production only)."""
    if c.environment is ApiEnvironment.LIVE:
        mailer.send(
            c.tenant_id,
            "api_key_changed",
            mail.tenant_recipients(db, c.tenant_id, f"{RIGHTS[c.api]}.manage"),
            {
                "key_name": c.name,
                "api_name": api_keys.NAME[c.api],
                "change": change,
                "changed_by": ctx.user.email,
            },
        )


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)])


def _credential(
    db: DbDep, ctx: SessionContext, credential_id: uuid.UUID, what: Literal["view", "manage"]
) -> ApiCredential:
    cred = db.get(ApiCredential, credential_id)
    if cred is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, cred.tenant_id)
    _need(ctx, cred.api, what)
    return cred


def _audit(
    db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, c: ApiCredential, **extra: object
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=c.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="api_credential",
        entity_id=str(c.id),
        after={"name": c.name, "api": c.api, "environment": c.environment.value, **extra},
    )


@router.get("", response_model=list[CredentialOut])
def list_credentials(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: Annotated[uuid.UUID | None, Query()] = None,
    api: Api = "b2b",
) -> list[CredentialOut]:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    _need(ctx, api, "view")
    rows = db.scalars(
        select(ApiCredential)
        .where(ApiCredential.tenant_id == tenant.id, ApiCredential.api == api)
        .order_by(ApiCredential.status, ApiCredential.created_at.desc())
    )
    return _all(db, list(rows))


@router.get("/options", response_model=ApiOptions)
def credential_options(
    request: Request,
    db: DbDep,
    ctx: ViewCtx,
    settings: SettingsDep,
    tenant_id: Annotated[uuid.UUID | None, Query()] = None,
    api: Api = "b2b",
) -> ApiOptions:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    _need(ctx, api, "view")
    on = enabled_modules(db, tenant.id)
    below = tenant.id != ctx.user.tenant_id
    return ApiOptions(
        module_enabled=api_keys.MODULE[api] in on,
        live_approved=api_keys.live_approved(tenant, api),
        sandbox_available=request.app.state.sandbox_database.configured,
        scopes=[
            ScopeOption(key=s.key, description=s.description, available=s.module_key in on)
            for s in catalog.API_SCOPES
            if api == "b2b"
        ],
        base_path=api_guide.PATHS[api],
        base_url=_base_url(request, settings, api),
        can_switch=below and "modules.manage" in ctx.permissions,
        can_approve=below and APPROVE[api] in ctx.permissions,
        wallet=wallets.on_wallet(db, tenant.id),
        currency=shops.Shelf.load(db, tenant.id, cover=False).currency if api == "b2b" else None,
        default_rate=settings.partner_api_rate_limit_per_minute,
        max_rate=api_keys.MAX_RATE,
        secure=_base_url(request, settings, api).startswith("https://"),
    )


APPROVE = {"b2b": "api.live.approve", "b2c": "b2c.approve"}


def _base_url(request: Request, settings: SettingsDep, api: str) -> str:
    base = (settings.public_base_url or str(request.base_url)).rstrip("/")
    return f"{base}{api_guide.PATHS[api]}"


@router.get("/guide", response_model=GuideOut)
def developer_guide(
    request: Request, ctx: ViewCtx, settings: SettingsDep, api: Api = "b2b"
) -> GuideOut:
    """The developer guide of one API, as a page to read here or to send to the client's
    developers. Only this API is in it."""
    _need(ctx, api, "view")
    return GuideOut(
        html=api_guide.page(api, _base_url(request, settings, api)),
        filename=f"{api}-api-guide.html",
    )


def _setup(db: DbDep, tenant: Tenant) -> B2cSetup:
    free = {
        (sid, typ): n
        for sid, typ, n in db.execute(
            select(SimCard.supplier_id, SimCard.supply_type, func.count())
            .where(
                SimCard.partner_id == tenant.id,
                SimCard.status == "available",
                SimCard.form_factor == "esim",
                SimCard.tenant_id.is_(None),
            )
            .group_by(SimCard.supplier_id, SimCard.supply_type)
        ).tuples()
    }
    # Counted from the shelf, so a plan the shop wouldn't sell isn't promised here either.
    shelf = shops.Shelf.load(db, tenant.id, cover=False)
    plans: dict[str, int] = {}
    for o in shelf.offers():
        plans[o.catalogue.id] = plans.get(o.catalogue.id, 0) + 1
    tg = payments.active_gateway(db, tenant.id)
    ready = tg is not None and payments.can_charge(tg, shelf.currency)
    return B2cSetup(
        catalogues=[
            B2cCatalogue(
                id=c.id,
                name=c.name,
                status=c.status,
                plans=plans.get(c.id, 0),
                countries=len(c.countries or []),
                open=c.b2c_open,
                stock=free.get((c.supplier_id or "", c.supply_type), 0),
            )
            for c in cat.list_catalogues(db, tenant.id)
        ],
        allotted=sum(free.values()),
        payments_ready=ready,
        payments_mode=tg.mode if ready and tg is not None else None,
        sells_retail=business_types.storefront_allowed(db, tenant.id),
    )


@router.get("/b2c", response_model=B2cSetup)
def b2c_setup(
    db: DbDep, ctx: B2cViewCtx, tenant_id: Annotated[uuid.UUID | None, Query()] = None
) -> B2cSetup:
    return _setup(db, tenant_in_scope(db, ctx, tenant_id))


@router.put("/b2c/catalogues/{catalogue_id}", response_model=B2cSetup)
def open_for_b2c(
    catalogue_id: str, form: B2cOpenForm, db: DbDep, meta: MetaDep, ctx: B2cManageCtx
) -> B2cSetup:
    """Open a catalogue for the B2C API, or close it. The hosted shop doesn't change."""
    c = db.get(PartnerCatalogue, catalogue_id)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant = tenant_in_scope(db, ctx, c.tenant_id)
    if c.b2c_open != form.open:
        c.b2c_open = form.open
        audit.record(
            db,
            action="catalogue.b2c_opened" if form.open else "catalogue.b2c_closed",
            meta=meta,
            tenant_id=c.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="catalogue",
            entity_id=c.id,
            after={"name": c.name},
        )
        db.flush()
    return _setup(db, tenant)


@router.post("", response_model=CredentialIssued, status_code=status.HTTP_201_CREATED)
def create_credential(
    form: CredentialCreate, request: Request, db: DbDep, meta: MetaDep, ctx: ManageCtx,
    mailer: MailerDep, settings: SettingsDep,
) -> CredentialIssued:
    tenant = tenant_in_scope(db, ctx, form.tenant_id)
    _need(ctx, form.api, "manage")
    _prove(request, db, settings, ctx, form.environment, form.proof)
    try:
        issued = api_keys.issue(
            db,
            tenant=tenant,
            name=form.name.strip(),
            environment=form.environment,
            scopes=form.scopes,
            ip_allowlist=form.ip_allowlist,
            expires_at=form.expires_at,
            created_by=ctx.user.id,
            api=form.api,
            websites=form.websites,
        )
        api_keys.set_limits(issued.credential, **form.limits.model_dump())
    except api_keys.ApiKeyRuleError as exc:
        raise _bad(exc) from None
    _audit(db, meta, ctx, "api_key.created", issued.credential, scopes=issued.credential.scopes)
    if form.environment is ApiEnvironment.LIVE:  # security notice to everyone who manages keys
        mailer.send(
            tenant.id,
            "api_key_created",
            mail.tenant_recipients(db, tenant.id, f"{RIGHTS[form.api]}.manage"),
            {"key_name": issued.credential.name, "created_by": ctx.user.email},
        )
    return CredentialIssued(credential=_one(db, issued.credential), api_key=issued.token)


@router.patch("/{credential_id}", response_model=CredentialOut)
def update_credential(
    credential_id: uuid.UUID, form: CredentialUpdate, request: Request, db: DbDep, meta: MetaDep,
    ctx: ManageCtx, mailer: MailerDep, settings: SettingsDep,
) -> CredentialOut:
    cred = _credential(db, ctx, credential_id, "manage")
    rules = form.ip_allowlist is not None or form.websites is not None or form.limits is not None
    if rules:
        _prove(request, db, settings, ctx, cred.environment, form.proof)
    if form.name is not None:
        cred.name = form.name.strip()
    try:
        if form.ip_allowlist is not None and cred.api == "b2b":
            cred.ip_allowlist = api_keys.normalise_allowlist(form.ip_allowlist)
        if form.websites is not None and cred.api == "b2c":
            cred.websites = api_keys.normalise_websites(form.websites, cred.environment)
        if form.limits is not None:
            api_keys.set_limits(cred, **form.limits.model_dump())
    except api_keys.ApiKeyRuleError as exc:
        raise _bad(exc) from None
    db.flush()
    _audit(db, meta, ctx, "api_key.updated", cred, ip_allowlist=cred.ip_allowlist,
           websites=cred.websites or [], rate_per_minute=cred.rate_per_minute,
           daily_orders=cred.daily_orders,
           daily_spend=str(cred.daily_spend) if cred.daily_spend is not None else None)  # fmt: skip
    if rules:
        _notice(db, mailer, ctx, cred, "its limits were changed")
    return _one(db, cred)


@router.post("/{credential_id}/rotate", response_model=CredentialIssued)
def rotate_credential(
    credential_id: uuid.UUID, form: RotateForm, request: Request, db: DbDep, meta: MetaDep,
    ctx: ManageCtx, mailer: MailerDep, settings: SettingsDep,
) -> CredentialIssued:
    cred = _credential(db, ctx, credential_id, "manage")
    _prove(request, db, settings, ctx, cred.environment, form.proof)
    try:
        issued = api_keys.rotate(db, cred, form.grace_hours)
    except api_keys.ApiKeyRuleError as exc:
        raise _bad(exc) from None
    _audit(db, meta, ctx, "api_key.rotated", cred, grace_hours=form.grace_hours)
    _notice(db, mailer, ctx, cred, "it was replaced by a new one")
    return CredentialIssued(credential=_one(db, cred), api_key=issued.token)


@router.post("/stop", response_model=StopOut)
def stop_all(
    form: StopForm, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> StopOut:
    """Emergency stop: every key of this API is refused from now on, until it is switched on
    again one by one. Needs no password, so nothing slows it down."""
    tenant = tenant_in_scope(db, ctx, form.tenant_id)
    _need(ctx, form.api, "manage")
    keys = db.scalars(
        select(ApiCredential).where(
            ApiCredential.tenant_id == tenant.id,
            ApiCredential.api == form.api,
            ApiCredential.status == ApiCredentialStatus.ACTIVE,
            ApiCredential.paused_at.is_(None),
        )
    ).all()
    for c in keys:
        api_keys.pause(c)
        _audit(db, meta, ctx, "api_key.paused", c, all_keys=True)
        _notice(db, mailer, ctx, c, "it was stopped, with all other keys")
    return StopOut(stopped=len(keys))


@router.get("/history", response_model=list[KeyEvent])
def key_history(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: Annotated[uuid.UUID | None, Query()] = None,
    api: Api = "b2b",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[KeyEvent]:
    """Who did what with the account's keys, newest first."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    _need(ctx, api, "view")
    rows = db.scalars(
        select(AuditLog)
        .where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.entity_type == "api_credential",
            # Entries from before the two APIs were told apart are B2B.
            func.coalesce(func.json_unquote(func.json_extract(AuditLog.after, "$.api")), "b2b")
            == api,
        )
        .order_by(AuditLog.id.desc())
        .limit(limit)
    )
    return [
        KeyEvent(
            created_at=r.created_at,
            action=r.action.removeprefix("api_key."),
            key_name=str((r.after or {}).get("name", "")),
            environment=str((r.after or {}).get("environment", "")),
            by=r.actor_email,
            ip=r.ip,
        )
        for r in rows
    ]


@router.post("/{credential_id}/pause", response_model=CredentialOut)
def pause_credential(
    credential_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> CredentialOut:
    cred = _credential(db, ctx, credential_id, "manage")
    if cred.status is ApiCredentialStatus.ACTIVE and cred.paused_at is None:
        api_keys.pause(cred)
        db.flush()
        _audit(db, meta, ctx, "api_key.paused", cred)
        _notice(db, mailer, ctx, cred, "it was stopped")
    return _one(db, cred)


@router.post("/{credential_id}/resume", response_model=CredentialOut)
def resume_credential(
    credential_id: uuid.UUID, form: ResumeForm, request: Request, db: DbDep, meta: MetaDep,
    ctx: ManageCtx, mailer: MailerDep, settings: SettingsDep,
) -> CredentialOut:  # fmt: skip
    cred = _credential(db, ctx, credential_id, "manage")
    _prove(request, db, settings, ctx, cred.environment, form.proof)
    if cred.paused_at is not None:
        try:
            api_keys.resume(cred)
        except api_keys.ApiKeyRuleError as exc:
            raise _bad(exc) from None
        db.flush()
        _audit(db, meta, ctx, "api_key.resumed", cred)
        _notice(db, mailer, ctx, cred, "it was switched on again")
    return _one(db, cred)


@router.post("/{credential_id}/revoke", response_model=CredentialOut)
def revoke_credential(
    credential_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> CredentialOut:
    cred = _credential(db, ctx, credential_id, "manage")
    if cred.status is ApiCredentialStatus.ACTIVE:
        api_keys.revoke(cred)
        db.flush()
        _audit(db, meta, ctx, "api_key.revoked", cred)
        _notice(db, mailer, ctx, cred, "it was revoked")
    return _one(db, cred)


@router.get("/{credential_id}/requests", response_model=list[RequestLogOut])
def credential_requests(
    credential_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[RequestLogOut]:
    cred = _credential(db, ctx, credential_id, "view")
    rows = db.scalars(
        select(ApiRequestLog)
        .where(ApiRequestLog.credential_id == cred.id)
        .order_by(ApiRequestLog.id.desc())
        .limit(limit)
    )
    return [
        RequestLogOut(
            created_at=r.created_at,
            method=r.method,
            path=r.path,
            status_code=r.status_code,
            duration_ms=r.duration_ms,
            ip=r.ip,
            error=r.error,
            request_id=r.request_id,
        )
        for r in rows
    ]
