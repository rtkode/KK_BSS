"""Settings > Security: platform-wide sign-in switches (Super Admin only)."""

from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.core.deps import DbDep, MetaDep, SettingsDep
from app.modules.system.database_router import AdminCtx, Confirm, _reauth
from app.services import audit, security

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
