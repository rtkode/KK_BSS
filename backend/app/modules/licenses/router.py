"""License Management: the Super Admin's window for partner licenses (services/licensing).

Every admin route here is for the Super Admin only. /license/check and /license/redeem are
public: the partner pastes the emailed key on the activation page (no sign-in needed, since the
account can't sign in before it is activated).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MailerDep, SessionContext, SettingsDep, require
from app.models import Tenant, TenantType
from app.models.base import utcnow
from app.models.license import LicenseEvent, PartnerLicense
from app.models.partner import TenantProfile
from app.services import licensing
from app.services.licensing import LicenseError, Terms
from app.services.tenancy import platform_tenant

router = APIRouter(prefix="/licenses", tags=["licenses"])
public = APIRouter(prefix="/license", tags=["licenses"])

EXPIRING_DAYS = 30
_USED = {"code": "not_open", "message": "The key was already used."}


def super_admin(
    ctx: Annotated[SessionContext, Depends(require("platform.settings.manage"))],
) -> SessionContext:
    if not ctx.is_super_admin or ctx.view is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


AdminCtx = Annotated[SessionContext, Depends(super_admin)]


def _fail(exc: LicenseError, code: int = status.HTTP_422_UNPROCESSABLE_CONTENT) -> HTTPException:
    return HTTPException(code, {"code": exc.code, "message": str(exc)})


# ---------------------------------------------------------------- shapes


class LicenseOut(BaseModel):
    id: str
    number: str
    plan: str
    status: str  # issued, active, expired, suspended, revoked, replaced
    starts_at: datetime
    expires_at: datetime | None
    days_left: int | None
    max_sub_partners: int | None
    max_users: int | None
    covers_sub_partners: bool
    key_open: bool  # an unused key exists (can be copied, sent, activated)
    key_hint: str | None
    redeemed_at: datetime | None
    redeemed_by: str | None
    sent_to: str | None
    sent_at: datetime | None
    send_count: int
    note: str | None
    issued_by: str | None
    created_at: datetime
    reason: str | None


class LicenseUsage(BaseModel):
    sub_partners: int
    users: int


class LicensePartnerRow(BaseModel):
    tenant_id: str
    name: str
    code: str | None
    level: Literal["partner", "sub_partner"]
    parent_id: str | None
    parent_name: str | None
    account_status: str  # active, suspended, onboarding
    state: str  # pending, active, covered, expiring, expired, suspended, revoked
    works: bool  # can sign in and sell (its whole chain is licensed and active)
    email: str | None
    license: LicenseOut | None
    covered_by: str | None  # parent name when covered
    usage: LicenseUsage


class LicenseKpis(BaseModel):
    total: int
    active: int
    pending: int
    expiring: int
    expired: int
    suspended: int
    revoked: int
    covered: int


class LicenseOverview(BaseModel):
    enforced: bool  # in effect
    switch_on: bool  # the Super Admin's own switch
    config_on: bool  # LICENSING_ENFORCED
    kpis: LicenseKpis
    items: list[LicensePartnerRow]


class LicenseEventOut(BaseModel):
    id: str
    tenant_id: str
    tenant_name: str | None
    license_number: str | None
    action: str
    actor: str | None
    at: datetime
    details: dict[str, object]


class LicensePartnerDetail(BaseModel):
    row: LicensePartnerRow
    licenses: list[LicenseOut]
    events: list[LicenseEventOut]
    sub_partners: list[LicensePartnerRow]
    plan_defaults: dict[str, dict[str, object]]


class TermsIn(BaseModel):
    plan: Literal["starter", "growth", "enterprise", "custom", "legacy"] = "starter"
    starts_at: datetime | None = None
    expires_at: datetime | None = None
    no_end: bool = False
    max_sub_partners: int | None = Field(default=None, ge=0, le=100000)
    max_users: int | None = Field(default=None, ge=0, le=100000)
    covers_sub_partners: bool = True
    note: str | None = Field(default=None, max_length=2000)

    def terms(self) -> Terms:
        return Terms(
            plan=self.plan,
            starts_at=_naive(self.starts_at),
            expires_at=None if self.no_end else _naive(self.expires_at),
            max_sub_partners=self.max_sub_partners,
            max_users=self.max_users,
            covers_sub_partners=self.covers_sub_partners,
            note=self.note,
        )


class IssueIn(TermsIn):
    activate_now: bool = False
    email_to: str | None = Field(default=None, max_length=254)
    app_url: str | None = Field(default=None, max_length=300)


class Issued(BaseModel):
    detail: LicensePartnerDetail
    key: str | None  # shown once here (also copyable later while unused)
    emailed: bool


class KeyOut(BaseModel):
    key: str


class SendIn(BaseModel):
    to: str = Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    app_url: str | None = Field(default=None, max_length=300)


class ReasonIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class RevokeIn(ReasonIn):
    code: str = Field(min_length=1, max_length=40)  # the partner's code typed to confirm


class ExtendIn(BaseModel):
    days: int = Field(ge=1, le=3650)


class SettingsIn(BaseModel):
    enforced: bool
    confirm: Literal[True]


class KeyIn(BaseModel):
    key: str = Field(min_length=10, max_length=2000)


class KeyCheck(BaseModel):
    ok: bool
    code: str | None = None  # why not: key_invalid, key_used, key_withdrawn, key_expired
    partner_name: str | None = None
    plan: str | None = None
    number: str | None = None
    expires_at: datetime | None = None


class Redeemed(BaseModel):
    partner_name: str
    number: str
    plan: str
    expires_at: datetime | None
    works: bool  # False when an account above it still needs its own license


# ---------------------------------------------------------------- helpers


def _naive(d: datetime | None) -> datetime | None:
    """As aware UTC (a time without a zone is taken as UTC)."""
    if d is None:
        return None
    return d.replace(tzinfo=UTC) if d.tzinfo is None else d.astimezone(UTC)


def _lic_out(lic: PartnerLicense) -> LicenseOut:
    days = None
    if lic.expires_at is not None:
        days = (lic.expires_at - utcnow()).days
    return LicenseOut(
        id=lic.id,
        number=lic.number,
        plan=lic.plan,
        status=licensing.shown_status(lic),
        starts_at=lic.starts_at,
        expires_at=lic.expires_at,
        days_left=days,
        max_sub_partners=lic.max_sub_partners,
        max_users=lic.max_users,
        covers_sub_partners=lic.covers_sub_partners,
        key_open=lic.status == "issued" and lic.key_hash is not None,
        key_hint=lic.key_hint if lic.status == "issued" else None,
        redeemed_at=lic.redeemed_at,
        redeemed_by=lic.redeemed_by,
        sent_to=lic.sent_to,
        sent_at=lic.sent_at,
        send_count=lic.send_count or 0,
        note=lic.note,
        issued_by=lic.issued_by,
        created_at=lic.created_at,
        reason=lic.reason,
    )


def _state(t: Tenant, lic: PartnerLicense | None) -> str:
    st = t.license_status or "pending"
    if st == "active" and t.license_expires_at is not None:
        if t.license_expires_at <= utcnow():
            return "expired"
        if t.license_expires_at <= utcnow() + timedelta(days=EXPIRING_DAYS):
            return "expiring"
    return st


def _partners(db: Session) -> list[Tenant]:
    return list(
        db.scalars(select(Tenant).where(Tenant.type == TenantType.PARTNER).order_by(Tenant.name))
    )


def _rows(
    db: Session, tenants: list[Tenant], everyone: dict[uuid.UUID, Tenant]
) -> list[LicensePartnerRow]:
    profiles = (
        {
            p.tenant_id: p
            for p in db.scalars(
                select(TenantProfile).where(TenantProfile.tenant_id.in_([t.id for t in tenants]))
            )
        }
        if tenants
        else {}
    )
    platform = platform_tenant(db)
    out = []
    enforced = licensing.enforced(db)
    for t in tenants:
        lic = licensing.current(db, t.id)
        parent = everyone.get(t.parent_id) if t.parent_id else None
        p = profiles.get(t.id)
        st = _state(t, lic)
        chain_ok = all(
            a.status.value == "active" and _state(a, None) in ("active", "covered", "expiring")
            for a in _ancestors(t, everyone)
        )
        out.append(
            LicensePartnerRow(
                tenant_id=str(t.id),
                name=t.name,
                code=p.code if p else None,
                level="partner"
                if parent is None
                or parent.id == getattr(platform, "id", None)
                or parent.type is not TenantType.PARTNER
                else "sub_partner",
                parent_id=str(parent.id) if parent else None,
                parent_name=parent.name if parent else None,
                account_status=t.status.value,
                state=st,
                works=chain_ok if enforced else t.status.value == "active",
                email=(p.admin_email or p.email) if p else None,
                license=_lic_out(lic) if lic else None,
                covered_by=parent.name if st == "covered" and parent else None,
                usage=LicenseUsage(
                    sub_partners=licensing.sub_partner_count(db, t.id),
                    users=licensing.user_count(db, t.id),
                ),
            )
        )
    return out


def _ancestors(t: Tenant, everyone: dict[uuid.UUID, Tenant]) -> list[Tenant]:
    chain: list[Tenant] = []
    cur: Tenant | None = t
    while cur is not None and cur.type is TenantType.PARTNER:
        chain.append(cur)
        cur = everyone.get(cur.parent_id) if cur.parent_id else None
    return chain


def _everyone(db: Session) -> dict[uuid.UUID, Tenant]:
    return {t.id: t for t in db.scalars(select(Tenant))}


def _tenant(db: Session, tenant_id: uuid.UUID) -> Tenant:
    t = db.get(Tenant, tenant_id)
    if t is None or t.type is not TenantType.PARTNER:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _license(db: Session, license_id: str) -> PartnerLicense:
    lic = db.get(PartnerLicense, license_id)
    if lic is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return lic


def _events(db: Session, rows: list[LicenseEvent]) -> list[LicenseEventOut]:
    names = (
        {
            t.id: t.name
            for t in db.scalars(select(Tenant).where(Tenant.id.in_({r.tenant_id for r in rows})))
        }
        if rows
        else {}
    )
    nums = (
        {
            lic.id: lic.number
            for lic in db.scalars(
                select(PartnerLicense).where(
                    PartnerLicense.id.in_({r.license_id for r in rows if r.license_id})
                )
            )
        }
        if rows
        else {}
    )
    return [
        LicenseEventOut(
            id=r.id,
            tenant_id=str(r.tenant_id),
            tenant_name=names.get(r.tenant_id),
            license_number=nums.get(r.license_id) if r.license_id else None,
            action=r.action,
            actor=r.actor,
            at=r.at,
            details=r.details or {},
        )
        for r in rows
    ]


def _detail(db: Session, t: Tenant) -> LicensePartnerDetail:
    everyone = _everyone(db)
    row = _rows(db, [t], everyone)[0]
    subs = [x for x in everyone.values() if x.parent_id == t.id and x.type is TenantType.PARTNER]
    events = list(
        db.scalars(
            select(LicenseEvent)
            .where(LicenseEvent.tenant_id == t.id)
            .order_by(LicenseEvent.at.desc())
            .limit(200)
        )
    )
    return LicensePartnerDetail(
        row=row,
        licenses=[_lic_out(x) for x in licensing.licenses(db, t.id)],
        events=_events(db, events),
        sub_partners=_rows(db, sorted(subs, key=lambda x: x.name), everyone),
        plan_defaults=licensing.PLAN_DEFAULTS,
    )


def _actor(ctx: SessionContext) -> str:
    return ctx.user.email


def _app_url(raw: str | None, request: Request) -> str:
    if raw and (raw.startswith("https://") or raw.startswith("http://")) and " " not in raw:
        return raw.rstrip("/")
    return str(request.base_url).rstrip("/")


def _send(
    db: Session,
    mailer: MailerDep,
    lic: PartnerLicense,
    key: str,
    to: str,
    app_url: str,
    actor: str,
) -> bool:
    t = db.get(Tenant, lic.tenant_id)
    platform = platform_tenant(db)
    assert t is not None and platform is not None
    link = f"{app_url}/activate?key={key}"
    emailed = mailer.send(
        platform.id,
        "partner_license_key",
        [(to, t.name)],
        {
            "partner_name": t.name,
            "license_number": lic.number,
            "plan": lic.plan.title(),
            "valid_until": lic.expires_at.strftime("%d %b %Y") if lic.expires_at else "No end date",
            "activation_key": key,
            "activate_url": link,
        },
    )
    licensing.mark_sent(db, lic, to, actor, emailed)
    return emailed


# ---------------------------------------------------------------- admin routes


@router.get("", response_model=LicenseOverview)
def overview(db: DbDep, ctx: AdminCtx) -> LicenseOverview:
    everyone = _everyone(db)
    rows = _rows(db, _partners(db), everyone)
    k = {s: 0 for s in ("active", "pending", "expiring", "expired", "suspended", "revoked",
                        "covered")}  # fmt: skip
    for r in rows:
        k[r.state] = k.get(r.state, 0) + 1
    return LicenseOverview(
        enforced=licensing.enforced(db),
        switch_on=licensing.switch_on(db),
        config_on=licensing.CONFIG_ENFORCED,
        kpis=LicenseKpis(total=len(rows), **k),
        items=rows,
    )


@router.get("/activity", response_model=list[LicenseEventOut])
def activity(db: DbDep, ctx: AdminCtx, limit: int = 100) -> list[LicenseEventOut]:
    rows = list(
        db.scalars(
            select(LicenseEvent).order_by(LicenseEvent.at.desc()).limit(min(max(limit, 1), 500))
        )
    )
    return _events(db, rows)


@router.put("/settings", response_model=LicenseOverview)
def settings_(form: SettingsIn, db: DbDep, ctx: AdminCtx) -> LicenseOverview:
    licensing.set_enforced(db, form.enforced)
    platform = platform_tenant(db)
    if platform is not None:
        licensing.event(db, platform.id, None, "enforcement_on" if form.enforced
                        else "enforcement_off", _actor(ctx))  # fmt: skip
    db.flush()
    return overview(db, ctx)


@router.get("/partners/{tenant_id}", response_model=LicensePartnerDetail)
def partner(tenant_id: uuid.UUID, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    return _detail(db, _tenant(db, tenant_id))


@router.post("/partners/{tenant_id}/issue", response_model=Issued)
def issue(
    tenant_id: uuid.UUID,
    form: IssueIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
    ctx: AdminCtx,
) -> Issued:
    t = _tenant(db, tenant_id)
    secret = settings.app_secret_key.get_secret_value()
    try:
        lic, key = licensing.issue(db, secret, t, form.terms(), _actor(ctx))
        emailed = False
        if form.email_to and not form.activate_now:
            emailed = _send(db, mailer, lic, key, form.email_to.strip(),
                            _app_url(form.app_url, request), _actor(ctx))  # fmt: skip
        if form.activate_now:
            licensing.activate_now(db, lic, _actor(ctx))
    except LicenseError as exc:
        db.rollback()
        raise _fail(exc) from None
    db.flush()
    return Issued(detail=_detail(db, t), key=None if form.activate_now else key, emailed=emailed)


@router.get("/{license_id}/key", response_model=KeyOut)
def reveal_key(license_id: str, db: DbDep, settings: SettingsDep, ctx: AdminCtx) -> KeyOut:
    lic = _license(db, license_id)
    key = licensing.stored_key(settings.app_secret_key.get_secret_value(), lic)
    if key is None or lic.status != "issued":
        raise HTTPException(status.HTTP_409_CONFLICT, _USED)
    licensing.event(db, lic.tenant_id, lic, "key_viewed", _actor(ctx))
    return KeyOut(key=key)


@router.post("/{license_id}/send", response_model=LicensePartnerDetail)
def send_key(
    license_id: str,
    form: SendIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
    ctx: AdminCtx,
) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    key = licensing.stored_key(settings.app_secret_key.get_secret_value(), lic)
    if key is None or lic.status != "issued":
        raise HTTPException(status.HTTP_409_CONFLICT, _USED)
    if not _send(db, mailer, lic, key, form.to.strip(), _app_url(form.app_url, request),
                 _actor(ctx)):  # fmt: skip
        db.flush()
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "mail_off", "message":
                            "The email could not be sent. Check the mail settings, or copy the "
                            "key and share it yourself."})  # fmt: skip
    db.flush()
    return _detail(db, _tenant(db, lic.tenant_id))


def _step(db: Session, lic: PartnerLicense, fn: object, *args: object) -> LicensePartnerDetail:
    try:
        fn(*args)  # type: ignore[operator]
    except LicenseError as exc:
        db.rollback()
        raise _fail(exc, status.HTTP_409_CONFLICT) from None
    db.flush()
    return _detail(db, _tenant(db, lic.tenant_id))


@router.post("/{license_id}/rotate", response_model=Issued)
def rotate(license_id: str, db: DbDep, settings: SettingsDep, ctx: AdminCtx) -> Issued:
    lic = _license(db, license_id)
    try:
        key = licensing.rotate_key(db, settings.app_secret_key.get_secret_value(), lic,
                                   _actor(ctx))  # fmt: skip
    except LicenseError as exc:
        raise _fail(exc, status.HTTP_409_CONFLICT) from None
    return Issued(detail=_detail(db, _tenant(db, lic.tenant_id)), key=key, emailed=False)


@router.post("/{license_id}/activate", response_model=LicensePartnerDetail)
def activate(license_id: str, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    return _step(db, lic, licensing.activate_now, db, lic, _actor(ctx))


@router.post("/{license_id}/suspend", response_model=LicensePartnerDetail)
def suspend(license_id: str, form: ReasonIn, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    return _step(db, lic, licensing.suspend, db, lic, _actor(ctx), form.reason.strip())


@router.post("/{license_id}/resume", response_model=LicensePartnerDetail)
def resume(license_id: str, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    return _step(db, lic, licensing.resume, db, lic, _actor(ctx))


@router.post("/{license_id}/revoke", response_model=LicensePartnerDetail)
def revoke(license_id: str, form: RevokeIn, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    profile = db.get(TenantProfile, lic.tenant_id)
    expected = profile.code if profile else str(lic.tenant_id)
    if form.code.strip().upper() != expected.upper():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, {"code": "confirm_code",
                            "message": "Type the partner's code to confirm."})  # fmt: skip
    return _step(db, lic, licensing.revoke, db, lic, _actor(ctx), form.reason.strip())


@router.patch("/{license_id}", response_model=LicensePartnerDetail)
def change(license_id: str, form: TermsIn, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    return _step(db, lic, licensing.change, db, lic, form.terms(), _actor(ctx))


@router.post("/{license_id}/extend", response_model=LicensePartnerDetail)
def extend(license_id: str, form: ExtendIn, db: DbDep, ctx: AdminCtx) -> LicensePartnerDetail:
    lic = _license(db, license_id)
    return _step(db, lic, licensing.extend, db, lic, form.days, _actor(ctx))


# ---------------------------------------------------------------- public activation


def _limit(request: Request) -> None:
    ip = request.client.host if request.client else "?"
    if not request.app.state.license_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")


@public.post("/check", response_model=KeyCheck)
def check_key(form: KeyIn, request: Request, db: DbDep, settings: SettingsDep) -> KeyCheck:
    """What a key is for, before using it (nothing changes)."""
    _limit(request)
    secret = settings.app_secret_key.get_secret_value()
    try:
        body = licensing.read_key(secret, form.key)
    except LicenseError as exc:
        return KeyCheck(ok=False, code=exc.code)
    lic = db.get(PartnerLicense, str(body.get("lid")))
    if lic is None or lic.tenant_id.hex != body.get("tid"):
        return KeyCheck(ok=False, code="key_invalid")
    t = db.get(Tenant, lic.tenant_id)
    info = {"partner_name": t.name if t else None, "plan": lic.plan, "number": lic.number,
            "expires_at": lic.expires_at}  # fmt: skip
    from app.core.crypto import sha256_hex

    if lic.key_hash != sha256_hex("".join(form.key.split())) or lic.status != "issued":
        code = "key_used" if lic.redeemed_at is not None else "key_withdrawn"
        return KeyCheck(ok=False, code=code, **info)
    if licensing.is_expired(lic):
        return KeyCheck(ok=False, code="key_expired", **info)
    return KeyCheck(ok=True, **info)


@public.post("/redeem", response_model=Redeemed)
def redeem(form: KeyIn, request: Request, db: DbDep, settings: SettingsDep) -> Redeemed:
    _limit(request)
    ip = request.client.host if request.client else "?"
    try:
        lic = licensing.redeem(db, settings.app_secret_key.get_secret_value(), form.key,
                               f"activation page ({ip})")  # fmt: skip
    except LicenseError as exc:
        db.rollback()
        raise _fail(exc, status.HTTP_409_CONFLICT) from None
    t = db.get(Tenant, lic.tenant_id)
    assert t is not None
    db.flush()
    return Redeemed(
        partner_name=t.name,
        number=lic.number,
        plan=lic.plan,
        expires_at=lic.expires_at,
        works=not licensing.chain_unlicensed(db, t.id),
    )
