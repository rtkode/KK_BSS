"""Server-side sessions. The cookie holds a random token; the database holds only its hash."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.config import Settings
from app.core.crypto import new_token, sha256_hex
from app.models import (
    AuthSession,
    Role,
    RolePermission,
    Tenant,
    TenantModule,
    TenantType,
    User,
    UserRole,
    UserStatus,
)
from app.models.base import utcnow
from app.services.tenancy import is_active_chain


@dataclass
class ActiveSession:
    session: AuthSession
    user: User
    idle_seconds: float = 0.0  # time since the request before this one


def create_session(
    db: Session, settings: Settings, user: User, *, ip: str | None, user_agent: str | None
) -> tuple[str, AuthSession]:
    token = new_token()
    now = utcnow()
    row = AuthSession(
        id=sha256_hex(token),
        user_id=user.id,
        csrf_token=new_token(24),
        mfa_passed=False,
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(hours=settings.session_ttl_hours),
        ip=ip,
        user_agent=(user_agent or "")[:255] or None,
    )
    db.add(row)
    db.flush()
    return token, row


def _main_active(db: Session, user: User) -> bool:
    """A linked account lives only while the sign-in it hangs from is active."""
    if user.login_user_id is None:
        return True
    main = db.get(User, user.login_user_id)
    return main is not None and main.status is UserStatus.ACTIVE


def load_session(db: Session, settings: Settings, token: str | None) -> ActiveSession | None:
    """Return the live session for this token, sliding its idle timer; None if invalid."""
    if not token:
        return None
    row = db.get(AuthSession, sha256_hex(token))
    if row is None:
        return None
    now = utcnow()
    idle_limit = row.last_seen_at + timedelta(minutes=settings.session_idle_minutes)
    if now >= row.expires_at or now >= idle_limit:
        db.delete(row)
        db.flush()
        return None
    user = db.get(User, row.user_id)
    if (
        user is None
        or user.status is not UserStatus.ACTIVE
        or not is_active_chain(db, user.tenant_id)
        or not _main_active(db, user)
    ):
        db.delete(row)
        db.flush()
        return None
    idle = (now - row.last_seen_at).total_seconds()
    if idle > 30:
        row.last_seen_at = now
    return ActiveSession(row, user, idle)


def end_session(db: Session, row: AuthSession) -> None:
    db.delete(row)
    db.flush()


def end_other_sessions(db: Session, user_id: uuid.UUID, keep_id: str | None) -> None:
    stmt = delete(AuthSession).where(AuthSession.user_id == user_id)
    if keep_id:
        stmt = stmt.where(AuthSession.id != keep_id)
    db.execute(stmt)


def rotate_session(db: Session, row: AuthSession) -> str:
    """Give the session a new token (after privilege changes such as passing 2FA)."""
    token = new_token()
    new_row = AuthSession(
        id=sha256_hex(token),
        user_id=row.user_id,
        csrf_token=new_token(24),
        mfa_passed=row.mfa_passed,
        created_at=row.created_at,
        last_seen_at=utcnow(),
        expires_at=row.expires_at,
        ip=row.ip,
        user_agent=row.user_agent,
        login_method=row.login_method,
        device_check=row.device_check,
    )
    db.delete(row)
    db.flush()
    db.add(new_row)
    db.flush()
    return token


_PERMISSION_MODULE = {p.key: p.module_key for p in catalog.PERMISSIONS}
_PERMISSION_PART = {perm: sm.key for sm in catalog.SUBMODULES for perm in sm.permissions}


@dataclass(frozen=True)
class ModuleAccess:
    """Modules switched on for an account ({module_key: "full" | "view"}) and the parts of
    those modules that are switched off."""

    levels: dict[str, str]
    parts_off: frozenset[str] = frozenset()

    def get(self, key: str, default: str | None = None) -> str | None:
        return self.levels.get(key, default)


def module_access(db: Session, tenant_id: uuid.UUID) -> ModuleAccess:
    levels: dict[str, str] = {}
    off: set[str] = set()
    for key, access, parts in db.execute(
        select(TenantModule.module_key, TenantModule.access, TenantModule.parts_off).where(
            TenantModule.tenant_id == tenant_id, TenantModule.enabled.is_(True)
        )
    ).tuples():
        levels[key] = access
        off.update(parts or ())
    return ModuleAccess(levels, frozenset(off))


def allowed_by_modules(perms: set[str], access: ModuleAccess | dict[str, str]) -> set[str]:
    """Keep only permissions whose module (and part of it) is on; a view-only module keeps only
    *.view ones."""
    if isinstance(access, dict):
        access = ModuleAccess(access)
    out = set()
    for p in perms:
        level = access.get(_PERMISSION_MODULE.get(p, ""))
        if _PERMISSION_PART.get(p) in access.parts_off:
            continue
        if level == "full" or (level == "view" and p.endswith(".view")):
            out.add(p)
    return out


def inert_permissions(db: Session, user: User) -> set[str]:
    """Permissions that do nothing in the user's account because the module is off (or view-only).

    A child account never gets more module access than its parent, so the same permissions are
    inert below too: holding them in a role you give out grants nothing. Granting checks add
    them to what the granter holds, so a partner admin can still give its partners the standard
    admin role even when, say, the Partner API is off for the partner.
    """
    tenant = db.get(Tenant, user.tenant_id)
    if tenant is None or tenant.type is TenantType.PLATFORM:
        return set()
    access = module_access(db, user.tenant_id)
    every = set(_PERMISSION_MODULE) - catalog.PLATFORM_ONLY_PERMISSIONS
    return every - allowed_by_modules(every, access)


def view_only_permissions(db: Session, tenant_id: uuid.UUID) -> set[str]:
    """Permissions that change things in modules the account only has view access to.

    Whoever holds them in a role still can't use them there: the screens show those parts as
    view only, and the API refuses the calls (403)."""
    tenant = db.get(Tenant, tenant_id)
    if tenant is None or tenant.type is TenantType.PLATFORM:
        return set()
    access = module_access(db, tenant_id)
    return {
        p
        for p, module in _PERMISSION_MODULE.items()
        if access.get(module) == "view" and not p.endswith(".view")
    } - catalog.PLATFORM_ONLY_PERMISSIONS


def user_permissions(db: Session, user: User) -> set[str]:
    """What the user's roles allow, limited to the modules their account has access to."""
    rows = set(
        db.scalars(
            select(RolePermission.permission_key)
            .join(Role, Role.id == RolePermission.role_id)
            .join(UserRole, UserRole.role_id == Role.id)
            .where(UserRole.user_id == user.id)
        )
    )
    tenant = db.get(Tenant, user.tenant_id)
    if tenant is None:
        return set()
    if tenant.type is TenantType.PLATFORM:
        return rows
    rows -= catalog.PLATFORM_ONLY_PERMISSIONS
    return allowed_by_modules(rows, module_access(db, user.tenant_id))


def user_role_keys(db: Session, user: User) -> list[str]:
    return list(
        db.scalars(
            select(Role.key)
            .join(UserRole, UserRole.role_id == Role.id)
            .where(UserRole.user_id == user.id)
        )
    )


def purge_expired(db: Session) -> int:
    result = db.execute(delete(AuthSession).where(AuthSession.expires_at < utcnow()))
    return int(getattr(result, "rowcount", 0) or 0)
