"""Settings > Security: platform-wide sign-in switches (Super Admin only)."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import func, or_, select

from app.core.deps import DbDep, MetaDep, SettingsDep
from app.models import AuditLog, User
from app.models.base import utcnow
from app.modules.system.database_router import AdminCtx, Confirm, _reauth
from app.services import audit, geoip, security, signin_guard, signin_policy

router = APIRouter(prefix="/system/security", tags=["system"])


class SecurityState(BaseModel):
    two_factor_on: bool


class TwoFactorForm(Confirm):
    enabled: bool


@router.get("", response_model=SecurityState)
def get_security(db: DbDep, ctx: AdminCtx) -> SecurityState:
    return SecurityState(two_factor_on=security.two_factor_enabled(db))


@router.put("/two-factor", response_model=SecurityState)
def set_two_factor(
    form: TwoFactorForm,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> SecurityState:
    """Switch two-factor sign-in on or off for everyone. Needs the password (and, while it is
    on, a code), because switching it off weakens every account."""
    _reauth(request, db, settings, ctx.user, form)
    if form.enabled != security.two_factor_enabled(db):
        security.set_two_factor(db, form.enabled)
        audit.record(
            db,
            action="security.two_factor_enabled"
            if form.enabled
            else "security.two_factor_disabled",
            meta=meta,
            tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="setting",
            entity_id=security.TWO_FACTOR_KEY,
            after={"enabled": form.enabled},
        )
    return SecurityState(two_factor_on=security.two_factor_enabled(db))


# ---------------------------------------------------------------- sign-in protections


class SignInPolicyOut(signin_policy.SignInPolicy):
    your_ip: str | None = None  # so the admin can put their own address in the list


class SignInPolicyForm(Confirm):
    policy: signin_policy.SignInPolicy


@router.get("/policy", response_model=SignInPolicyOut)
def get_policy(db: DbDep, ctx: AdminCtx, meta: MetaDep) -> SignInPolicyOut:
    return SignInPolicyOut(**signin_policy.get(db).model_dump(), your_ip=meta.ip)


@router.put("/policy", response_model=SignInPolicyOut)
def set_policy(
    form: SignInPolicyForm,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> SignInPolicyOut:
    """Switch the sign-in protections on or off. Needs the password (and, with two-factor on,
    a code). The admin address list must include the address saving it, so nobody locks
    themselves out."""
    _reauth(request, db, settings, ctx.user, form)
    new = form.policy
    if new.limits and new.captcha and new.captcha_after >= new.max_failures:
        # The picture must come before the lock, or people are locked without ever seeing it.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ["Ask for the picture after fewer failures than the lock needs."],
        )
    if new.ip_allowlist and not new.allowed_ips:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Add at least one address."])
    if new.ip_allowlist and not signin_policy.ip_allowed(new, meta.ip):
        raise HTTPException(status.HTTP_409_CONFLICT, "own_ip_not_listed")
    before = signin_policy.get(db)
    if new != before:
        signin_policy.save(db, new)
        changed = {k: v for k, v in new.model_dump().items() if before.model_dump().get(k) != v}
        audit.record(
            db,
            action="security.policy_changed",
            meta=meta,
            tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="setting",
            entity_id=signin_policy.KEY,
            before={k: before.model_dump()[k] for k in changed},
            after=changed,
        )
    return SignInPolicyOut(**new.model_dump(), your_ip=meta.ip)


FAILED_ACTIONS = (
    "auth.login_failed",
    "auth.login_locked",
    "auth.mfa_failed",
    "auth.captcha_failed",
    "auth.device_check_failed",
    "auth.login_ip_refused",
    "auth.login_code_refused",
    "auth.locked_by_owner",
    "auth.new_device",
)


class Attempt(BaseModel):
    at: datetime
    action: str
    email: str | None
    ip: str | None
    country: str | None
    device: str


class Count(BaseModel):
    key: str
    count: int


class LockedUser(BaseModel):
    id: str
    email: str
    account: str
    until: datetime | None  # None: locked by the person (needs a password reset)
    by_owner: bool


class FailedView(BaseModel):
    days: int
    total: int
    items: list[Attempt]
    top_emails: list[Count]
    top_ips: list[Count]
    locked: list[LockedUser]


@router.get("/failed", response_model=FailedView)
def failed_attempts(db: DbDep, settings: SettingsDep, ctx: AdminCtx, days: int = 7) -> FailedView:
    """Failed and refused sign-ins, new devices and locked accounts, for the Super Admin."""
    days = max(1, min(days, 90))
    since = utcnow() - timedelta(days=days)
    where = (AuditLog.action.in_(FAILED_ACTIONS), AuditLog.created_at > since)
    rows = db.scalars(select(AuditLog).where(*where).order_by(AuditLog.id.desc()).limit(200)).all()
    total = int(db.scalar(select(func.count()).select_from(AuditLog).where(*where)) or 0)
    bad = (*where, AuditLog.action.in_(signin_guard.FAILURE_ACTIONS))

    def top(col: Any) -> list[Count]:
        q = (
            select(col, func.count())
            .where(*bad, col.is_not(None))
            .group_by(col)
            .order_by(func.count().desc())
            .limit(8)
        )
        return [Count(key=k, count=n) for k, n in db.execute(q).tuples()]

    now = utcnow()
    locked = db.scalars(
        select(User)
        .where(or_(User.locked_until > now, User.self_locked_at.is_not(None)))
        .order_by(User.email)
        .limit(100)
    ).all()
    return FailedView(
        days=days,
        total=total,
        items=[
            Attempt(
                at=r.created_at,
                action=r.action,
                email=r.actor_email,
                ip=r.ip,
                country=geoip.country(settings, r.ip),
                device=signin_guard.describe(r.user_agent),
            )
            for r in rows
        ],
        top_emails=top(AuditLog.actor_email),
        top_ips=top(AuditLog.ip),
        locked=[
            LockedUser(
                id=str(u.id),
                email=u.email,
                account=u.tenant.name,
                until=None if u.self_locked_at else u.locked_until,
                by_owner=u.self_locked_at is not None,
            )
            for u in locked
        ],
    )


@router.post("/unlock/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def unlock_user(user_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> None:
    """End a lock from wrong passwords or codes. A person who locked their own account from
    a sign-in email is unlocked by a password reset (Users), so their password changes."""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if user.self_locked_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "locked_by_owner")
    user.locked_until = None
    user.failed_login_count = 0
    audit.record(
        db,
        action="security.user_unlocked",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="user",
        entity_id=str(user.id),
    )
