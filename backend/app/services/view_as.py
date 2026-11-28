"""View as partner: look at the app exactly as an account below you sees it, read-only.

A platform admin (or a partner admin, for its own sub-partners and resellers) with
`tenants.view_as` can switch their session to show the app as a chosen account sees it, either
as that account's admin or as one named user of it. While viewing:

- Every request is scoped to the viewed account: menus, module switches, reports, wallet,
  catalogues and rate cards follow the same rules that account's own people get, so nothing
  above it (the parent's costs, notes or supplier list) shows.
- Rights are what the viewed account's admin role (or the chosen user) has, limited by the
  account's modules and never more than the viewer's own rights.
- Nothing can be changed. Requests other than GET are refused, apart from leaving the view and
  signing out, and a guard on the database session refuses any write in the request
  (see guard_session), so a screen that tries to save fails rather than saving.
- Starting and ending are written to the viewer's audit log. A view ends by itself after
  VIEW_HOURS, or as soon as the viewer loses the right or the account leaves their branch.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core import catalog
from app.models import AuditLog, AuthSession, Tenant, TenantType, User
from app.models.base import utcnow
from app.services import audit, sessions
from app.services.audit import RequestMeta
from app.services.tenancy import can_access

PERMISSION = "tenants.view_as"
VIEW_HOURS = 2

# Requests (method, path after the API prefix) that still work while viewing. Everything else
# that is not GET/HEAD/OPTIONS is refused with 403 view_as_read_only.
ALLOWED_WRITES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/view-as/stop"),
        ("POST", "/auth/logout"),
        # Pure previews that save nothing: the promotion editor's bundle impact, the checkout
        # tester and the email preview. The session guard still refuses any write they made.
        ("POST", "/promotions/preview"),
        ("POST", "/promotions/quote"),
        ("POST", "/mail/preview"),
    }
)

# The role whose rights "view as the account" uses, per account type.
_ADMIN_ROLE = {TenantType.PARTNER: "partner_admin", TenantType.RESELLER: "reseller_admin"}
_ROLE_PERMS = {r.key: frozenset(r.permissions) for r in catalog.ROLES}


class ViewAsError(ValueError):
    """Why a view can't start (a short code the screen translates)."""


class ReadOnlyViolation(PermissionError):
    """Something tried to write to the database while the session is viewing as a partner."""


class ViewedUser:
    """Stands in for the signed-in user while viewing: the same person (id, email, name,
    language, appearance), but in the viewed account. Read-only."""

    __slots__ = ("_real", "_tenant")

    def __init__(self, real: User, tenant: Tenant) -> None:
        object.__setattr__(self, "_real", real)
        object.__setattr__(self, "_tenant", tenant)

    _real: User
    _tenant: Tenant

    @property
    def tenant_id(self) -> uuid.UUID:
        tenant: Tenant = object.__getattribute__(self, "_tenant")
        return tenant.id

    @property
    def tenant(self) -> Tenant:
        tenant: Tenant = object.__getattribute__(self, "_tenant")
        return tenant

    @property
    def real(self) -> User:
        real: User = object.__getattribute__(self, "_real")
        return real

    def __getattr__(self, name: str) -> Any:
        return getattr(self._real, name)

    def __setattr__(self, name: str, value: Any) -> None:
        raise ReadOnlyViolation(f"view_as: can't change {name}")


@dataclass
class ViewState:
    tenant: Tenant
    user: User | None  # viewing as this one user of the account; None: as its admin
    started_at: datetime
    expires_at: datetime
    permissions: set[str]
    roles: list[str]


def viewer_may_view(db: Session, viewer: User, viewer_perms: set[str], tenant: Tenant) -> bool:
    """Strictly below the viewer's own account, and the viewer holds the right."""
    return (
        PERMISSION in viewer_perms
        and tenant.id != viewer.tenant_id
        and tenant.type is not TenantType.PLATFORM
        and can_access(db, viewer.tenant_id, tenant.id)
    )


def _permissions(
    db: Session, tenant: Tenant, as_user: User | None, viewer_perms: set[str]
) -> tuple[set[str], list[str]]:
    if as_user is not None:
        perms = sessions.user_permissions(db, as_user)
        roles = sessions.user_role_keys(db, as_user)
    else:
        role = _ADMIN_ROLE.get(tenant.type, "partner_viewer")
        perms = sessions.allowed_by_modules(
            set(_ROLE_PERMS[role]) - catalog.PLATFORM_ONLY_PERMISSIONS,
            sessions.module_access(db, tenant.id),
        )
        roles = [role]
    # Never more than the viewer holds, and no viewing from inside a view.
    perms = (perms & viewer_perms) - {PERMISSION} - catalog.PLATFORM_ONLY_PERMISSIONS
    return perms, [r for r in roles if r != catalog.SUPER_ADMIN_ROLE]


def start(
    db: Session,
    row: AuthSession,
    viewer: User,
    viewer_perms: set[str],
    tenant_id: uuid.UUID,
    user_id: uuid.UUID | None,
    meta: RequestMeta,
) -> ViewState:
    tenant = db.get(Tenant, tenant_id)
    if tenant is None or not viewer_may_view(db, viewer, viewer_perms, tenant):
        raise ViewAsError("not_found")
    as_user = None
    if user_id is not None:
        as_user = db.get(User, user_id)
        if as_user is None or as_user.tenant_id != tenant.id:
            raise ViewAsError("user_not_found")
    now = utcnow()
    row.view_tenant_id = tenant.id
    row.view_user_id = as_user.id if as_user else None
    row.view_started_at = now
    row.view_expires_at = now + timedelta(hours=VIEW_HOURS)
    audit.record(
        db,
        action="view_as.started",
        meta=meta,
        tenant_id=viewer.tenant_id,
        actor_user_id=viewer.id,
        actor_email=viewer.email,
        entity_type="tenant",
        entity_id=str(tenant.id),
        after={
            "account": tenant.name,
            "as_user": as_user.email if as_user else None,
            "until": row.view_expires_at.isoformat(),
        },
    )
    db.flush()
    perms, roles = _permissions(db, tenant, as_user, viewer_perms)
    return ViewState(tenant, as_user, now, row.view_expires_at, perms, roles)


def stop(
    db: Session, row: AuthSession, viewer: User, meta: RequestMeta, reason: str = "exit"
) -> None:
    if row.view_tenant_id is None:
        return
    tenant = db.get(Tenant, row.view_tenant_id)
    started = row.view_started_at
    minutes = round((utcnow() - started).total_seconds() / 60, 1) if started else None
    audit.record(
        db,
        action="view_as.ended",
        meta=meta,
        tenant_id=viewer.tenant_id,
        actor_user_id=viewer.id,
        actor_email=viewer.email,
        entity_type="tenant",
        entity_id=str(row.view_tenant_id),
        after={"account": tenant.name if tenant else None, "reason": reason, "minutes": minutes},
    )
    row.view_tenant_id = None
    row.view_user_id = None
    row.view_started_at = None
    row.view_expires_at = None
    db.flush()


def current(
    db: Session, row: AuthSession, viewer: User, viewer_perms: set[str], meta: RequestMeta
) -> ViewState | None:
    """The session's view, checked again on every request; ends it if no longer allowed."""
    if row.view_tenant_id is None:
        return None
    tenant = db.get(Tenant, row.view_tenant_id)
    reason = None
    if row.view_expires_at is None or utcnow() >= row.view_expires_at:
        reason = "expired"
    elif tenant is None or not viewer_may_view(db, viewer, viewer_perms, tenant):
        reason = "no_longer_allowed"
    as_user = None
    if reason is None and row.view_user_id is not None:
        as_user = db.get(User, row.view_user_id)
        if as_user is None or as_user.tenant_id != row.view_tenant_id:
            reason = "user_gone"
    if reason is not None or tenant is None:
        stop(db, row, viewer, meta, reason or "no_longer_allowed")
        return None
    perms, roles = _permissions(db, tenant, as_user, viewer_perms)
    assert row.view_started_at is not None and row.view_expires_at is not None
    return ViewState(tenant, as_user, row.view_started_at, row.view_expires_at, perms, roles)


# ------------------------------------------------------------------ the write guard

_READ_ONLY_KEY = "view_as_read_only"
# What may still be written while viewing: the session row itself (idle timer, leaving the
# view) and the audit log (view started / ended).
_ALLOWED_TYPES = (AuthSession, AuditLog)


def guard_session(db: Session) -> None:
    """Refuse any database write in this request other than the session row and audit log."""
    db.info[_READ_ONLY_KEY] = True


@event.listens_for(Session, "before_flush")
def _refuse_writes(db: Session, _flush_context: Any, _instances: Any) -> None:
    if not db.info.get(_READ_ONLY_KEY):
        return
    for obj in (*db.new, *db.dirty, *db.deleted):
        if isinstance(obj, _ALLOWED_TYPES):
            continue
        if obj in db.dirty and not db.is_modified(obj):
            continue
        raise ReadOnlyViolation(f"view_as: refused write to {type(obj).__name__}")


@event.listens_for(Session, "do_orm_execute")
def _refuse_bulk_writes(state: Any) -> None:
    """update()/delete()/insert() statements run straight through the session."""
    if not state.session.info.get(_READ_ONLY_KEY):
        return
    if state.is_update or state.is_delete or state.is_insert:
        table = getattr(getattr(state.statement, "table", None), "name", "")
        if table not in ("auth_sessions", "audit_log"):
            raise ReadOnlyViolation(f"view_as: refused bulk write to {table}")
