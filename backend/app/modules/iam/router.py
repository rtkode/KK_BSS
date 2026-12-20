"""Users, roles and permissions. Nobody can grant more than they hold themselves."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, func, select

from app.core import catalog
from app.core.deps import DbDep, MailerDep, MetaDep, SessionContext, require, tenant_in_scope
from app.core.security import hash_password
from app.models import (
    Permission,
    Role,
    RolePermission,
    Tenant,
    TenantTree,
    TenantType,
    User,
    UserRole,
    UserStatus,
)
from app.models.base import utcnow
from app.services import audit, iam, partner_access, screens, security, sessions
from app.services.tenancy import can_access, limit_clause, limit_for

router = APIRouter(tags=["users and roles"])

UsersView = Annotated[SessionContext, Depends(require("users.view"))]
UsersManage = Annotated[SessionContext, Depends(require("users.manage"))]
RolesManage = Annotated[SessionContext, Depends(require("roles.manage"))]


class RoleRef(BaseModel):
    id: uuid.UUID
    key: str
    name: str


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    tenant_id: uuid.UUID
    tenant_name: str
    status: UserStatus
    mfa_enabled: bool
    mfa_method: Literal["app", "email"] | None
    must_change_password: bool
    password_login: bool
    email_login: bool
    require_two_step: bool
    locked: bool
    last_login_at: datetime | None
    created_at: datetime
    roles: list[RoleRef]
    # Partners below their account this user may work with; None = all of them.
    partner_ids: list[uuid.UUID] | None = None
    partner_names: list[str] = []


class PartnerScopeIn(BaseModel):
    """all=True: every partner below the user's account. Else only partner_ids (and everything
    below each), plus the user's own account."""

    all: bool = True
    partner_ids: list[uuid.UUID] = []


class PartnerChoiceOut(BaseModel):
    id: uuid.UUID
    name: str
    type: TenantType
    parent_id: uuid.UUID | None
    depth: int


class UserCreate(BaseModel):
    tenant_id: uuid.UUID | None = None
    email: EmailStr
    full_name: str = Field(min_length=1, max_length=200)
    role_ids: list[uuid.UUID] = []
    password_login: bool = True
    email_login: bool = False
    require_two_step: bool = False
    partner_scope: PartnerScopeIn | None = None  # left out: all partners


class UserCreated(BaseModel):
    user: UserOut
    temporary_password: str | None  # None: signs in with codes by email only
    emailed: bool = False  # the temporary password was also emailed to the user


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=200)
    status: UserStatus | None = None
    role_ids: list[uuid.UUID] | None = None
    password_login: bool | None = None
    email_login: bool | None = None
    require_two_step: bool | None = None
    partner_scope: PartnerScopeIn | None = None


class UserUpdated(UserOut):
    # Set when password sign-in was just switched on: the new temporary password.
    temporary_password: str | None = None
    emailed: bool = False


class PasswordReset(BaseModel):
    temporary_password: str
    emailed: bool = False


class PermissionOut(BaseModel):
    key: str
    module_key: str
    description: str


class AccessRight(BaseModel):
    key: str
    description: str
    # A read-only right ("Partial" access starts from these).
    view: bool
    # The caller holds it, so it can go into a role they create or change.
    grantable: bool


class AccessScreen(BaseModel):
    # The screen's address, e.g. /master-data/regions.
    route: str
    name: str
    # False: an account above switched it off for the caller, so it can't be given.
    available: bool
    # Only the platform's own people ever open it (its right is platform-only).
    platform_only: bool = False


class AccessSection(BaseModel):
    key: str
    name: str
    rights: list[AccessRight]
    screens: list[AccessScreen] = []


class AccessModule(BaseModel):
    key: str
    name: str
    description: str
    sections: list[AccessSection]


class RoleOut(BaseModel):
    id: uuid.UUID
    key: str
    name: str
    description: str | None
    is_system: bool
    owner_tenant_id: uuid.UUID | None
    permissions: list[str]
    grantable: bool
    editable: bool
    user_count: int
    # Screens this role's users can't open (unless another of their roles opens them).
    hidden_screens: list[str] = []


class RoleForm(BaseModel):
    tenant_id: uuid.UUID | None = None
    name: str = Field(min_length=2, max_length=100)
    description: str | None = Field(default=None, max_length=255)
    permissions: list[str] = Field(min_length=1)
    hidden_screens: list[str] = []


class RoleUpdate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    description: str | None = Field(default=None, max_length=255)
    permissions: list[str] = Field(min_length=1)
    hidden_screens: list[str] = []


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)])


def _user_out(db: DbDep, u: User) -> UserOut:
    roles = db.scalars(
        select(Role).join(UserRole, UserRole.role_id == Role.id).where(UserRole.user_id == u.id)
    )
    return UserOut(
        id=u.id,
        email=u.email,
        full_name=u.full_name,
        tenant_id=u.tenant_id,
        tenant_name=u.tenant.name,
        status=u.status,
        mfa_enabled=u.has_mfa,
        mfa_method=u.mfa_method,
        must_change_password=u.must_change_password,
        password_login=u.password_login,
        email_login=u.email_login,
        require_two_step=u.require_two_step,
        locked=(u.locked_until is not None and u.locked_until > utcnow())
        or u.self_locked_at is not None,
        last_login_at=u.last_login_at,
        created_at=u.created_at,
        roles=[RoleRef(id=r.id, key=r.key, name=r.name) for r in roles],
        partner_ids=(picked := partner_access.chosen(u)),
        partner_names=[t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(picked)))]
        if picked
        else [],
    )


def _scope_in(
    db: DbDep, ctx: SessionContext, tenant_id: uuid.UUID, form: PartnerScopeIn | None
) -> list[str] | None:
    """The partner choice checked and as stored (422 when it isn't allowed)."""
    picked = None if form is None or form.all else form.partner_ids
    try:
        return partner_access.clean(db, tenant_id, picked, limit_for(db, ctx.user.tenant_id))
    except partner_access.PartnerAccessError as exc:
        raise _bad(exc) from None


def _user_in_scope(db: DbDep, ctx: SessionContext, user_id: uuid.UUID) -> User:
    user = db.get(User, user_id)
    if user is None or not can_access(db, ctx.user.tenant_id, user.tenant_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return user


def _guard_peer(db: DbDep, ctx: SessionContext, user: User) -> None:
    """You may manage a user only if you hold every permission they hold."""
    if sessions.user_permissions(db, user) - ctx.grantable:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "user_outranks_you")
    # Nor someone who reaches partners you can't.
    if not partner_access.within(db, user, limit_for(db, ctx.user.tenant_id)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "user_outranks_you")


# ---------------------------------------------------------------- users


@router.get("/users", response_model=list[UserOut])
def list_users(
    db: DbDep,
    ctx: UsersView,
    tenant_id: Annotated[uuid.UUID | None, Query()] = None,
    include_below: Annotated[bool, Query()] = False,
) -> list[UserOut]:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    stmt = select(User)
    if include_below:
        stmt = stmt.join(TenantTree, TenantTree.descendant_id == User.tenant_id).where(
            TenantTree.ancestor_id == tenant.id
        )
        stmt = stmt.where(limit_clause(db, tenant.id, User.tenant_id))
    else:
        stmt = stmt.where(User.tenant_id == tenant.id)
    return [_user_out(db, u) for u in db.scalars(stmt.order_by(User.email).limit(500))]


@router.post("/users", response_model=UserCreated, status_code=status.HTTP_201_CREATED)
def create_user(
    form: UserCreate, db: DbDep, meta: MetaDep, ctx: UsersManage, mailer: MailerDep
) -> UserCreated:
    tenant = tenant_in_scope(db, ctx, form.tenant_id)
    scope = _scope_in(db, ctx, tenant.id, form.partner_scope)
    try:
        user, password = iam.create_user(
            db,
            tenant=tenant,
            email=str(form.email),
            full_name=form.full_name,
            role_ids=form.role_ids,
            granter_permissions=ctx.grantable,
            password_login=form.password_login,
            email_login=form.email_login,
            require_two_step=form.require_two_step,
        )
    except iam.IamRuleError as exc:
        raise _bad(exc) from None
    user.partner_scope = scope
    db.flush()
    out = _user_out(db, user)
    audit.record(
        db,
        action="user.created",
        meta=meta,
        tenant_id=tenant.id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="user",
        entity_id=str(user.id),
        after={
            "email": user.email,
            "roles": [r.key for r in out.roles],
            "login": _login_summary(user),
            "partners": out.partner_names if out.partner_ids is not None else "all",
        },
    )
    if password is None:
        emailed = mailer.send(
            tenant.id,
            "welcome_user_code",
            [(user.email, user.full_name)],
            {"invited_by": ctx.user.email},
        )
    else:
        emailed = mailer.send(
            tenant.id,
            "welcome_user",
            [(user.email, user.full_name)],
            {"temporary_password": password, "invited_by": ctx.user.email},
        )
    return UserCreated(user=out, temporary_password=password, emailed=emailed)


@router.get("/partner-access/choices", response_model=list[PartnerChoiceOut])
def partner_choices(
    db: DbDep, ctx: UsersView, tenant_id: Annotated[uuid.UUID | None, Query()] = None
) -> list[PartnerChoiceOut]:
    """Partners below an account that its users can be limited to (what the caller reaches)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    return [
        PartnerChoiceOut(id=c.id, name=c.name, type=c.type, parent_id=c.parent_id, depth=c.depth)
        for c in partner_access.choices(db, tenant.id)
    ]


@router.get("/users/{user_id}", response_model=UserOut)
def get_user(user_id: uuid.UUID, db: DbDep, ctx: UsersView) -> UserOut:
    return _user_out(db, _user_in_scope(db, ctx, user_id))


def _login_summary(u: User) -> list[str]:
    return [
        name
        for name, on in (
            ("password", u.password_login),
            ("email_code", u.email_login),
            ("two_step", u.require_two_step),
        )
        if on
    ]


@router.patch("/users/{user_id}", response_model=UserUpdated)
def update_user(
    user_id: uuid.UUID,
    form: UserUpdate,
    db: DbDep,
    meta: MetaDep,
    ctx: UsersManage,
    mailer: MailerDep,
) -> UserUpdated:
    user = _user_in_scope(db, ctx, user_id)
    is_self = user.id == ctx.user.id
    if is_self and (
        form.status is not None or form.role_ids is not None or form.partner_scope is not None
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "cannot_change_own_access")
    if not is_self:
        _guard_peer(db, ctx, user)
    before = _user_out(db, user)
    if form.full_name is not None:
        user.full_name = form.full_name.strip()
    if form.partner_scope is not None:
        user.partner_scope = _scope_in(db, ctx, user.tenant_id, form.partner_scope)
    if form.status is not None and form.status is not user.status:
        user.status = form.status
        if form.status is not UserStatus.ACTIVE:
            sessions.end_other_sessions(db, user.id, None)
    if form.role_ids is not None:
        try:
            iam.set_user_roles(db, user, user.tenant, form.role_ids, ctx.grantable)
        except iam.IamRuleError as exc:
            raise _bad(exc) from None
    new_password: str | None = None
    password_on = user.password_login if form.password_login is None else form.password_login
    email_on = user.email_login if form.email_login is None else form.email_login
    if not (password_on or email_on):
        raise _bad(ValueError("Choose at least one way to sign in."))
    if password_on and not user.password_login:
        # Switching passwords on: issue a temporary one, as for a new user.
        new_password = iam.temporary_password()
        user.password_hash = hash_password(new_password)
        user.must_change_password = True
    elif not password_on and user.password_login:
        user.password_hash = hash_password(iam.temporary_password() + iam.temporary_password())
        user.must_change_password = False
    login_changed = (password_on, email_on) != (user.password_login, user.email_login) or (
        form.require_two_step is not None and form.require_two_step != user.require_two_step
    )
    user.password_login = password_on
    user.email_login = email_on
    if form.require_two_step is not None:
        user.require_two_step = form.require_two_step
    if login_changed and not is_self:
        sessions.end_other_sessions(db, user.id, None)  # sign in again the new way
    db.flush()
    after = _user_out(db, user)
    old, new = audit.diff(
        {
            "full_name": before.full_name,
            "status": before.status.value,
            "roles": sorted(r.key for r in before.roles),
            "partners": before.partner_names if before.partner_ids is not None else "all",
            "login": [
                n
                for n, on in (
                    ("password", before.password_login),
                    ("email_code", before.email_login),
                    ("two_step", before.require_two_step),
                )
                if on
            ],
        },
        {
            "full_name": after.full_name,
            "status": after.status.value,
            "roles": sorted(r.key for r in after.roles),
            "partners": after.partner_names if after.partner_ids is not None else "all",
            "login": _login_summary(user),
        },
    )
    if new:
        audit.record(
            db,
            action="user.updated",
            meta=meta,
            tenant_id=user.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="user",
            entity_id=str(user.id),
            before=old,
            after=new,
        )
    emailed = False
    if new_password is not None:
        emailed = mailer.send(
            user.tenant_id,
            "password_reset",
            [(user.email, user.full_name)],
            {"temporary_password": new_password},
        )
    return UserUpdated(**after.model_dump(), temporary_password=new_password, emailed=emailed)


@router.post("/users/{user_id}/reset-password", response_model=PasswordReset)
def reset_password(
    user_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: UsersManage, mailer: MailerDep
) -> PasswordReset:
    """Issue a new temporary password, unlock the account and sign the user out everywhere."""
    user = _user_in_scope(db, ctx, user_id)
    if user.id == ctx.user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "use_change_password")
    _guard_peer(db, ctx, user)
    if not user.password_login:
        raise HTTPException(status.HTTP_409_CONFLICT, "password_login_off")
    password = iam.temporary_password()
    user.password_hash = hash_password(password)
    user.must_change_password = True
    user.failed_login_count = 0
    user.locked_until = None
    user.self_locked_at = None  # locked from a sign-in email: the new password unlocks
    sessions.end_other_sessions(db, user.id, None)
    audit.record(
        db,
        action="user.password_reset",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="user",
        entity_id=str(user.id),
    )
    emailed = mailer.send(
        user.tenant_id,
        "password_reset",
        [(user.email, user.full_name)],
        {"temporary_password": password},
    )
    return PasswordReset(temporary_password=password, emailed=emailed)


@router.post("/users/{user_id}/reset-mfa", response_model=UserOut)
def reset_mfa(
    user_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: UsersManage, mailer: MailerDep
) -> UserOut:
    """Remove two-factor authentication (e.g. lost phone). The user sets it up again."""
    user = _user_in_scope(db, ctx, user_id)
    if user.id == ctx.user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "cannot_change_own_access")
    _guard_peer(db, ctx, user)
    security.clear_mfa(user)
    sessions.end_other_sessions(db, user.id, None)
    audit.record(
        db,
        action="user.mfa_reset",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="user",
        entity_id=str(user.id),
    )
    mailer.send(user.tenant_id, "mfa_reset", [(user.email, user.full_name)])
    return _user_out(db, user)


# ---------------------------------------------------------------- roles and permissions


@router.get("/permissions", response_model=list[PermissionOut])
def list_permissions(db: DbDep, ctx: UsersView) -> list[PermissionOut]:
    """Permissions the caller holds (and so can put into custom roles)."""
    rows = db.scalars(select(Permission).order_by(Permission.module_key, Permission.key))
    return [
        PermissionOut(key=p.key, module_key=p.module_key, description=p.description)
        for p in rows
        if p.key in ctx.permissions
    ]


@router.get("/access-map", response_model=list[AccessModule])
def access_map(db: DbDep, ctx: UsersView) -> list[AccessModule]:
    """Every module, its sub-modules, their rights and their screens, for the role editor's
    access grid. Screens anyone can open (My appearance, Language, ...) come under General."""
    descriptions = {p.key: p.description for p in catalog.PERMISSIONS}
    closed = screens.hidden_for_account(db, ctx.user.tenant_id)
    by_section: dict[str, list[AccessScreen]] = {}
    for sc in screens.all_screens(db):
        by_section.setdefault(sc.section_key, []).append(
            AccessScreen(
                route=sc.route,
                name=sc.label,
                available=sc.route not in closed,
                platform_only=sc.permission in catalog.PLATFORM_ONLY_PERMISSIONS,
            )
        )
    out: list[AccessModule] = []
    for m in sorted(catalog.MODULES, key=lambda m: m.sort_order):
        sections = [
            AccessSection(
                key=s.key,
                name=s.name,
                rights=[
                    AccessRight(
                        key=k,
                        description=descriptions[k],
                        view=k.endswith(".view"),
                        grantable=k in ctx.grantable,
                    )
                    for k in s.permissions
                ],
                screens=by_section.get(s.key, []),
            )
            for s in catalog.ACCESS_SECTIONS
            if s.module_key == m.key
        ]
        if sections:
            out.append(
                AccessModule(key=m.key, name=m.name, description=m.description, sections=sections)
            )
    general = by_section.get(screens.GENERAL_SECTION, [])
    if general:
        out.append(
            AccessModule(
                key="general",
                name="General",
                description="Screens everyone can open: your own settings and the settings home",
                sections=[
                    AccessSection(
                        key=screens.GENERAL_SECTION, name="Screens", rights=[], screens=general
                    )
                ],
            )
        )
    return out


def _role_out(db: DbDep, ctx: SessionContext, role: Role) -> RoleOut:
    perms = sorted(iam.role_permissions(db, role.id))
    editable = (
        not role.is_system
        and role.tenant_id is not None
        and can_access(db, ctx.user.tenant_id, role.tenant_id)
        and "roles.manage" in ctx.permissions
    )
    return RoleOut(
        id=role.id,
        key=role.key,
        name=role.name,
        description=role.description,
        is_system=role.is_system,
        owner_tenant_id=role.tenant_id,
        permissions=perms,
        grantable=set(perms) <= ctx.grantable,
        editable=editable,
        user_count=db.scalar(select(func.count()).where(UserRole.role_id == role.id)) or 0,
        hidden_screens=role.hidden_screens or [],
    )


@router.get("/roles", response_model=list[RoleOut])
def list_roles(
    db: DbDep, ctx: UsersView, tenant_id: Annotated[uuid.UUID | None, Query()] = None
) -> list[RoleOut]:
    """Roles that users of the given account can hold."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    return [_role_out(db, ctx, r) for r in iam.assignable_roles(db, tenant)]


def _custom_role(db: DbDep, ctx: SessionContext, role_id: uuid.UUID) -> Role:
    role = db.get(Role, role_id)
    if (
        role is None
        or role.tenant_id is None
        or not can_access(db, ctx.user.tenant_id, role.tenant_id)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if role.is_system:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "system_role")
    return role


@router.post("/roles", response_model=RoleOut, status_code=status.HTTP_201_CREATED)
def create_role(form: RoleForm, db: DbDep, meta: MetaDep, ctx: RolesManage) -> RoleOut:
    tenant: Tenant = tenant_in_scope(db, ctx, form.tenant_id)
    try:
        perms = iam.validate_permissions(form.permissions, ctx.grantable, db, tenant)
    except iam.IamRuleError as exc:
        raise _bad(exc) from None
    role = Role(
        tenant_id=tenant.id,
        key=iam.slugify_role_key(form.name),
        name=form.name.strip(),
        description=(form.description or "").strip() or None,
        is_system=False,
        hidden_screens=screens.clean(db, form.hidden_screens),
    )
    db.add(role)
    db.flush()
    db.add_all(RolePermission(role_id=role.id, permission_key=k) for k in perms)
    db.flush()
    audit.record(
        db,
        action="role.created",
        meta=meta,
        tenant_id=tenant.id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="role",
        entity_id=str(role.id),
        after={"name": role.name, "permissions": perms, "hidden_screens": role.hidden_screens},
    )
    return _role_out(db, ctx, role)


@router.put("/roles/{role_id}", response_model=RoleOut)
def update_role(
    role_id: uuid.UUID, form: RoleUpdate, db: DbDep, meta: MetaDep, ctx: RolesManage
) -> RoleOut:
    role = _custom_role(db, ctx, role_id)
    current = iam.role_permissions(db, role.id)
    if current - ctx.grantable:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "role_outranks_you")
    try:
        perms = iam.validate_permissions(
            form.permissions, ctx.grantable, db, db.get(Tenant, role.tenant_id)
        )
    except iam.IamRuleError as exc:
        raise _bad(exc) from None
    before = {
        "name": role.name,
        "description": role.description,
        "permissions": sorted(current),
        "hidden_screens": role.hidden_screens or [],
    }
    role.name = form.name.strip()
    role.description = (form.description or "").strip() or None
    role.hidden_screens = screens.clean(db, form.hidden_screens)
    db.execute(delete(RolePermission).where(RolePermission.role_id == role.id))
    db.add_all(RolePermission(role_id=role.id, permission_key=k) for k in perms)
    db.flush()
    old, new = audit.diff(
        before,
        {
            "name": role.name,
            "description": role.description,
            "permissions": sorted(perms),
            "hidden_screens": role.hidden_screens or [],
        },
    )
    if new:
        audit.record(
            db,
            action="role.updated",
            meta=meta,
            tenant_id=role.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="role",
            entity_id=str(role.id),
            before=old,
            after=new,
        )
    return _role_out(db, ctx, role)


@router.delete("/roles/{role_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_role(role_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: RolesManage) -> None:
    role = _custom_role(db, ctx, role_id)
    if db.scalar(select(func.count()).where(UserRole.role_id == role.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, ["Remove this role from its users first."])
    if iam.role_permissions(db, role.id) - ctx.grantable:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "role_outranks_you")
    audit.record(
        db,
        action="role.deleted",
        meta=meta,
        tenant_id=role.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="role",
        entity_id=str(role.id),
        before={"name": role.name},
    )
    db.delete(role)
    db.flush()
