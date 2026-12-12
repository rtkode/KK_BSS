"""View as partner: start and leave a read-only view of the app as an account below sees it.

The state of a view is part of GET /auth/me (`view_as`). See services/view_as for the rules.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import CurrentDep, DbDep, MetaDep, SessionContext, SessionDep, require
from app.models import Role, Tenant, TenantType, User, UserRole, UserStatus
from app.services import licensing, view_as
from app.services.tenancy import visible_tenant_ids

router = APIRouter(prefix="/view-as", tags=["view-as"])

ViewerCtx = Annotated[SessionContext, Depends(require(view_as.PERMISSION))]


class ViewAsState(BaseModel):
    tenant_id: str
    tenant_name: str
    tenant_type: str
    tenant_status: str
    user_id: str | None
    user_name: str | None
    user_email: str | None
    started_at: datetime
    expires_at: datetime
    viewer_name: str
    viewer_email: str
    # Why the viewed account can't work right now (its people can't sign in or sell): suspended,
    # onboarding, license_pending, license_suspended, license_revoked, license_expired. None: it
    # works. blocked_by names the account causing it when that is one above the viewed account.
    blocked: str | None = None
    blocked_by: str | None = None


class StartForm(BaseModel):
    tenant_id: uuid.UUID
    # View as this one user of the account; left out: as the account's admin sees it.
    user_id: uuid.UUID | None = None


class Target(BaseModel):
    id: str
    name: str
    type: str
    status: str
    parent_name: str | None
    tier: str  # partner (straight under the platform), sub_partner or reseller


class TargetUser(BaseModel):
    id: str
    full_name: str
    email: str
    status: str
    roles: list[str]


def state_of(ctx: SessionContext, db: Session | None = None) -> ViewAsState | None:
    v, viewer = ctx.view, ctx.viewer
    if v is None or viewer is None:
        return None
    block = licensing.access_block(db, v.tenant) if db is not None else None
    return ViewAsState(
        blocked=block[0] if block else None,
        blocked_by=block[1].name if block and block[1].id != v.tenant.id else None,
        tenant_id=str(v.tenant.id),
        tenant_name=v.tenant.name,
        tenant_type=v.tenant.type.value,
        tenant_status=v.tenant.status.value,
        user_id=str(v.user.id) if v.user else None,
        user_name=v.user.full_name if v.user else None,
        user_email=v.user.email if v.user else None,
        started_at=v.started_at,
        expires_at=v.expires_at,
        viewer_name=viewer.full_name,
        viewer_email=viewer.email,
    )


@router.get("/targets", response_model=list[Target])
def targets(ctx: ViewerCtx, db: DbDep) -> list[Target]:
    """Every account below the caller's own, which they may view as."""
    ids = [i for i in visible_tenant_ids(db, ctx.user.tenant_id) if i != ctx.user.tenant_id]
    if not ids:
        return []
    rows = db.scalars(select(Tenant).where(Tenant.id.in_(ids)).order_by(Tenant.name)).all()
    names = {t.id: t.name for t in rows}
    names[ctx.user.tenant_id] = ctx.user.tenant.name
    platform_ids = {t.id for t in [*rows, ctx.user.tenant] if t.type is TenantType.PLATFORM}

    def tier(t: Tenant) -> str:
        if t.type is TenantType.RESELLER:
            return "reseller"
        return "partner" if t.parent_id in platform_ids else "sub_partner"

    return [
        Target(
            id=str(t.id),
            name=t.name,
            type=t.type.value,
            status=t.status.value,
            parent_name=names.get(t.parent_id) if t.parent_id else None,
            tier=tier(t),
        )
        for t in rows
    ]


@router.get("/targets/{tenant_id}/users", response_model=list[TargetUser])
def target_users(tenant_id: uuid.UUID, ctx: ViewerCtx, db: DbDep) -> list[TargetUser]:
    """The people of an account below, to view as one of them. Needs `users.view` too."""
    if "users.view" not in ctx.permissions:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    tenant = db.get(Tenant, tenant_id)
    if tenant is None or not view_as.viewer_may_view(db, ctx.user, ctx.permissions, tenant):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    users = db.scalars(select(User).where(User.tenant_id == tenant.id).order_by(User.full_name))
    out = []
    for u in users:
        roles = list(
            db.scalars(
                select(Role.name)
                .join(UserRole, UserRole.role_id == Role.id)
                .where(UserRole.user_id == u.id)
            )
        )
        out.append(
            TargetUser(
                id=str(u.id),
                full_name=u.full_name,
                email=u.email,
                status=u.status.value if isinstance(u.status, UserStatus) else str(u.status),
                roles=sorted(roles),
            )
        )
    return out


@router.post("/start", response_model=ViewAsState)
def start(form: StartForm, ctx: CurrentDep, db: DbDep, meta: MetaDep) -> ViewAsState:
    """Switch this session to a read-only view as an account below (or one of its users)."""
    if ctx.view is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "already_viewing")
    if view_as.PERMISSION not in ctx.permissions:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    if form.user_id is not None and "users.view" not in ctx.permissions:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    try:
        v = view_as.start(
            db, ctx.session, ctx.user, ctx.permissions, form.tenant_id, form.user_id, meta
        )
    except view_as.ViewAsError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from None
    db.commit()
    return state_of(
        SessionContext(
            session=ctx.session,
            user=ctx.user,
            permissions=v.permissions,
            roles=v.roles,
            view=v,
            viewer=ctx.user,
        ),
        db,
    )  # type: ignore[return-value]


@router.post("/stop", status_code=status.HTTP_204_NO_CONTENT)
def stop(ctx: SessionDep, db: DbDep, meta: MetaDep) -> None:
    """Leave the view and return to your own account. Does nothing if not viewing."""
    if ctx.view is None or ctx.viewer is None:
        return
    view_as.stop(db, ctx.session, ctx.viewer, meta)
