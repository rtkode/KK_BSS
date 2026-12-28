"""Partner network: partners, sub-partners and resellers below the caller's own account."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select

from app.core import catalog
from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import (
    ApiCredential,
    Module,
    Tenant,
    TenantStatus,
    TenantTree,
    TenantType,
    User,
)
from app.models.base import utcnow
from app.services import api_keys, audit, iam, mail, partner_access, resellers, tenants
from app.services.media import media_url
from app.services.tenancy import TenantRuleError, ancestor_ids, can_access, limit_clause

router = APIRouter(prefix="/tenants", tags=["tenants"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tenants.manage"))]
ModulesCtx = Annotated[SessionContext, Depends(require("modules.manage"))]
ApproveCtx = Annotated[SessionContext, Depends(require_any("api.live.approve", "b2c.approve"))]


class TenantOut(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    type: TenantType
    name: str
    slug: str
    status: TenantStatus
    depth: int
    live_api_approved: bool
    created_at: datetime
    logo_url: str | None = None


class ModuleState(BaseModel):
    key: str
    name: str
    description: str
    is_core: bool
    enabled: bool
    available: bool
    parent_enabled: bool


class Crumb(BaseModel):
    id: uuid.UUID
    name: str


class TenantDetail(TenantOut):
    path: list[Crumb]
    modules: list[ModuleState]
    user_count: int
    api_key_count: int
    live_api_approved_at: datetime | None


class TenantCreate(BaseModel):
    parent_id: uuid.UUID | None = None
    type: Literal["partner", "reseller"]
    name: str = Field(min_length=2, max_length=200)
    slug: str = Field(min_length=2, max_length=100)
    modules: list[str] = []
    admin_email: EmailStr | None = None
    admin_name: str | None = Field(default=None, max_length=200)


class TenantCreated(BaseModel):
    tenant: TenantOut
    admin_email: str | None
    admin_temporary_password: str | None
    admin_emailed: bool = False


class TenantUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    status: TenantStatus | None = None


class ModuleSwitch(BaseModel):
    enabled: bool


class LiveApproval(BaseModel):
    approved: bool
    api: Literal["b2b", "b2c"] = "b2b"


def _out(t: Tenant, depth: int) -> TenantOut:
    return TenantOut(
        id=t.id,
        parent_id=t.parent_id,
        type=t.type,
        name=t.name,
        slug=t.slug,
        status=t.status,
        depth=depth,
        live_api_approved=t.live_api_approved_at is not None,
        created_at=t.created_at,
        logo_url=media_url(t.logo_file),
    )


def _depth(db: DbDep, ctx: SessionContext, tenant_id: uuid.UUID) -> int:
    return (
        db.scalar(
            select(TenantTree.depth).where(
                TenantTree.ancestor_id == ctx.user.tenant_id,
                TenantTree.descendant_id == tenant_id,
            )
        )
        or 0
    )


def _modules(db: DbDep, t: Tenant) -> list[ModuleState]:
    on = tenants.enabled_modules(db, t.id)
    parent_on = tenants.enabled_modules(db, t.parent_id) if t.parent_id else None
    out = []
    for m in db.scalars(select(Module).order_by(Module.sort_order)):
        out.append(
            ModuleState(
                key=m.key,
                name=m.name,
                description=m.description,
                is_core=m.is_core,
                enabled=m.key in on,
                available=m.key in catalog.AVAILABLE_MODULES
                and (t.type is not TenantType.RESELLER or m.key in resellers.RESELLER_MODULES),
                parent_enabled=True if parent_on is None else m.key in parent_on,
            )
        )
    return out


def _detail(db: DbDep, ctx: SessionContext, t: Tenant) -> TenantDetail:
    chain = [t.id, *ancestor_ids(db, t.id)]
    crumbs: list[Crumb] = []
    for tid in reversed(chain):
        if can_access(db, ctx.user.tenant_id, tid):
            row = db.get(Tenant, tid)
            assert row is not None
            crumbs.append(Crumb(id=row.id, name=row.name))
    base = _out(t, _depth(db, ctx, t.id))
    return TenantDetail(
        **base.model_dump(),
        path=crumbs,
        modules=_modules(db, t),
        user_count=db.scalar(select(func.count()).where(User.tenant_id == t.id)) or 0,
        api_key_count=db.scalar(select(func.count()).where(ApiCredential.tenant_id == t.id)) or 0,
        live_api_approved_at=t.live_api_approved_at,
    )


@router.get("", response_model=list[TenantOut])
def list_tenants(db: DbDep, ctx: ViewCtx) -> list[TenantOut]:
    """The caller's own account and everything below it, ordered for building a tree."""
    rows = db.execute(
        select(Tenant, TenantTree.depth)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(TenantTree.ancestor_id == ctx.user.tenant_id)
        .where(limit_clause(db, ctx.user.tenant_id, Tenant.id))
        .order_by(TenantTree.depth, Tenant.name)
    )
    return [_out(t, d) for t, d in rows]


@router.post("", response_model=TenantCreated, status_code=status.HTTP_201_CREATED)
def create_tenant(
    form: TenantCreate, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> TenantCreated:
    parent = tenant_in_scope(db, ctx, form.parent_id)
    if not tenants.module_enabled(db, parent.id, "tenants"):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ["This account cannot have partners or resellers below it."],
        )
    slug = form.slug.strip().lower()
    if db.scalar(select(Tenant.id).where(Tenant.slug == slug)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["That short name is already taken."])
    try:
        child = tenants.create_child(
            db,
            parent=parent,
            type=TenantType(form.type),
            name=form.name.strip(),
            slug=slug,
            modules=set(form.modules),
        )
        partner_access.after_create(db, ctx.user, child)  # a limited user keeps their new partner
        admin_email = admin_password = None
        admin_name = ""
        if form.admin_email:
            role = iam.default_admin_role(db, child)
            user, admin_password = iam.create_user(
                db,
                tenant=child,
                email=str(form.admin_email),
                full_name=(form.admin_name or "").strip() or str(form.admin_email).split("@")[0],
                role_ids=[role.id] if role else [],
                granter_permissions=ctx.grantable,
            )
            admin_email, admin_name = user.email, user.full_name
    except (TenantRuleError, tenants.ModuleRuleError, iam.IamRuleError) as exc:
        db.rollback()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    audit.record(
        db,
        action="tenant.created",
        meta=meta,
        tenant_id=child.id,
        entity_type="tenant",
        entity_id=str(child.id),
        after={
            "name": child.name,
            "type": child.type.value,
            "parent_id": str(parent.id),
            "admin_email": admin_email,
        },
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
    )
    emailed = False
    if admin_email and admin_password:
        db.flush()
        emailed = mailer.send(
            child.id,
            "welcome_user",
            [(admin_email, admin_name)],
            {"temporary_password": admin_password, "invited_by": ctx.user.email},
        )
    return TenantCreated(
        tenant=_out(child, _depth(db, ctx, child.id)),
        admin_email=admin_email,
        admin_temporary_password=admin_password,
        admin_emailed=emailed,
    )


@router.get("/{tenant_id}", response_model=TenantDetail)
def get_tenant(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> TenantDetail:
    return _detail(db, ctx, tenant_in_scope(db, ctx, tenant_id))


@router.patch("/{tenant_id}", response_model=TenantDetail)
def update_tenant(
    tenant_id: uuid.UUID,
    form: TenantUpdate,
    db: DbDep,
    meta: MetaDep,
    ctx: ManageCtx,
    mailer: MailerDep,
) -> TenantDetail:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    before = {"name": t.name, "status": t.status.value}
    if form.name is not None:
        t.name = form.name.strip()
    if form.status is not None:
        try:
            tenants.set_status(t, form.status)
        except tenants.ModuleRuleError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    old, new = audit.diff(before, {"name": t.name, "status": t.status.value})
    if new:
        action = "tenant.updated"
        if "status" in new:
            action = (
                "tenant.suspended" if t.status is TenantStatus.SUSPENDED else "tenant.reactivated"
            )
        audit.record(
            db,
            action=action,
            meta=meta,
            tenant_id=t.id,
            entity_type="tenant",
            entity_id=str(t.id),
            before=old,
            after=new,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
        )
    db.flush()
    if "status" in new:
        key = "account_suspended" if t.status is TenantStatus.SUSPENDED else "account_reactivated"
        mailer.send(t.id, key, mail.tenant_recipients(db, t.id))
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/modules/{module_key}", response_model=TenantDetail)
def switch_module(
    tenant_id: uuid.UUID,
    module_key: str,
    form: ModuleSwitch,
    db: DbDep,
    meta: MetaDep,
    ctx: ModulesCtx,
) -> TenantDetail:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    try:
        changed = tenants.set_module(db, t, module_key, form.enabled)
    except tenants.ModuleRuleError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    if changed:
        audit.record(
            db,
            action="tenant.module_enabled" if form.enabled else "tenant.module_disabled",
            meta=meta,
            tenant_id=t.id,
            entity_type="tenant",
            entity_id=str(t.id),
            after={"module": module_key, "tenants_changed": len(changed)},
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
        )
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/live-api", response_model=TenantDetail)
def set_live_api(
    tenant_id: uuid.UUID,
    form: LiveApproval,
    db: DbDep,
    meta: MetaDep,
    ctx: ApproveCtx,
    mailer: MailerDep,
) -> TenantDetail:
    """Approve (or withdraw) Production keys of one API (B2B or B2C, each on its own) for an
    account below the caller.

    Withdrawing does not revoke existing live keys automatically: they stop working because
    the partner API checks the approval on every call.
    """
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    right, manage = (
        ("b2c.approve", "b2c.manage")
        if form.api == "b2c"
        else ("api.live.approve", "api.credentials.manage")
    )
    if right not in ctx.permissions:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    if form.approved == api_keys.live_approved(t, form.api):
        return _detail(db, ctx, t)
    if form.approved and not tenants.module_enabled(db, t.id, api_keys.MODULE[form.api]):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            [f"Switch on the {api_keys.NAME[form.api]} module first."],
        )
    at, by = (utcnow(), ctx.user.id) if form.approved else (None, None)
    if form.api == "b2c":
        t.b2c_live_approved_at, t.b2c_live_approved_by = at, by
    else:
        t.live_api_approved_at, t.live_api_approved_by = at, by
    audit.record(
        db,
        action="tenant.live_api_approved" if form.approved else "tenant.live_api_withdrawn",
        meta=meta,
        tenant_id=t.id,
        entity_type="tenant",
        entity_id=str(t.id),
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        after={"api": form.api},
    )
    db.flush()
    if form.approved:
        managers = mail.tenant_recipients(db, t.id, manage)
        mailer.send(t.id, "live_api_approved", managers)
    return _detail(db, ctx, t)
