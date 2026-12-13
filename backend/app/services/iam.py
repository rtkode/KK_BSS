"""Users and roles, with one rule above all: nobody can grant more than they hold.

- A user can be managed only by someone whose tenant is the same as, or above, the user's.
- A role can be assigned only if all of its permissions are held by the person assigning it.
- System roles are tied to tenant types (Super Admin only on the platform tenant).
- Custom roles belong to a tenant and can be used there and in every tenant below it.
"""

from __future__ import annotations

import secrets
import string
import uuid

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from app.core import catalog
from app.models import Permission, Role, RolePermission, Tenant, TenantType, User, UserRole
from app.services.tenancy import ancestor_ids

_ROLE_DEFS = {r.key: r for r in catalog.ROLES}


class IamRuleError(ValueError):
    pass


def role_permissions(db: Session, role_id: uuid.UUID) -> set[str]:
    return set(
        db.scalars(select(RolePermission.permission_key).where(RolePermission.role_id == role_id))
    )


def assignable_roles(db: Session, tenant: Tenant) -> list[Role]:
    """Roles that users of this tenant may hold (before the assigner's own limits)."""
    owners = [tenant.id, *ancestor_ids(db, tenant.id)]
    rows = db.scalars(
        select(Role)
        .where(or_(Role.tenant_id.is_(None), Role.tenant_id.in_(owners)))
        .order_by(Role.is_system.desc(), Role.name)
    )
    out: list[Role] = []
    platform = tenant.type is TenantType.PLATFORM
    for role in rows:
        if role.is_system:
            spec = _ROLE_DEFS.get(role.key)
            if spec is None or tenant.type.value not in spec.tenant_types:
                continue
        elif not platform and role_permissions(db, role.id) & catalog.PLATFORM_ONLY_PERMISSIONS:
            # A platform role with platform-only rights can't be given to a partner's user.
            continue
        out.append(role)
    return out


def check_can_grant(db: Session, role: Role, granter_permissions: set[str]) -> None:
    missing = role_permissions(db, role.id) - granter_permissions
    if missing:
        raise IamRuleError(f"You cannot grant a role with permissions you don't hold: {role.name}.")


def set_user_roles(
    db: Session,
    user: User,
    tenant: Tenant,
    role_ids: list[uuid.UUID],
    granter_permissions: set[str],
) -> list[str]:
    allowed = {r.id: r for r in assignable_roles(db, tenant)}
    roles: list[Role] = []
    for rid in dict.fromkeys(role_ids):
        role = allowed.get(rid)
        if role is None:
            raise IamRuleError("That role can't be given to users of this account.")
        check_can_grant(db, role, granter_permissions)
        roles.append(role)
    # Removing a role the granter couldn't grant is also refused (no silent downgrade of admins).
    for current in db.scalars(
        select(Role).join(UserRole, UserRole.role_id == Role.id).where(UserRole.user_id == user.id)
    ):
        if current.id not in {r.id for r in roles}:
            check_can_grant(db, current, granter_permissions)
    db.execute(delete(UserRole).where(UserRole.user_id == user.id))
    db.add_all(UserRole(user_id=user.id, role_id=r.id, scope_tenant_id=tenant.id) for r in roles)
    db.flush()
    return [r.key for r in roles]


def validate_permissions(
    keys: list[str], granter_permissions: set[str], db: Session, owner: Tenant | None = None
) -> list[str]:
    """The permissions for a custom role owned by `owner` (checked against what the granter
    holds, and against what an account of that type can ever use)."""
    known = set(db.scalars(select(Permission.key)))
    wanted = list(dict.fromkeys(keys))
    if unknown := [k for k in wanted if k not in known]:
        raise IamRuleError(f"Unknown permissions: {', '.join(unknown)}")
    if over := [k for k in wanted if k not in granter_permissions]:
        raise IamRuleError(f"You can't give permissions you don't hold: {', '.join(over)}")
    if "platform.settings.manage" in wanted or "platform.settings.view" in wanted:
        raise IamRuleError("Platform settings permissions are reserved for the Super Admin role.")
    only = sorted(k for k in wanted if k in catalog.PLATFORM_ONLY_PERMISSIONS)
    if only and owner is not None and owner.type is not TenantType.PLATFORM:
        raise IamRuleError(
            f"Only the platform's own users can hold these permissions: {', '.join(only)}"
        )
    return wanted


def slugify_role_key(name: str) -> str:
    key = "".join(c.lower() if c.isalnum() else "_" for c in name).strip("_")
    return f"custom_{key[:80]}_{secrets.token_hex(3)}"


def temporary_password() -> str:
    """A random password that passes the policy; the user must change it at first sign-in."""
    alphabet = string.ascii_letters + string.digits
    core = "".join(secrets.choice(alphabet) for _ in range(14))
    return f"{core[:7]}-{secrets.choice(string.digits)}{core[7:]}!"


def create_user(
    db: Session,
    *,
    tenant: Tenant,
    email: str,
    full_name: str,
    role_ids: list[uuid.UUID],
    granter_permissions: set[str],
    password_login: bool = True,
    email_login: bool = False,
    require_two_step: bool = False,
) -> tuple[User, str | None]:
    """Create a user. One who signs in with a password gets a one-time temporary password
    (changed at first sign-in); one who signs in only with codes by email gets none."""
    from sqlalchemy import func

    from app.core.security import hash_password

    email = email.strip().lower()
    if db.scalar(select(User.id).where(func.lower(User.email) == email)) is not None:
        raise IamRuleError("A user with this email already exists.")
    if not (password_login or email_login):
        raise IamRuleError("Choose at least one way to sign in.")
    from app.services import licensing

    try:
        licensing.check_user_room(db, tenant)
    except licensing.LicenseError as exc:
        raise IamRuleError(str(exc)) from None
    password = temporary_password() if password_login else None
    user = User(
        tenant_id=tenant.id,
        email=email,
        full_name=full_name.strip(),
        # A code-only user still gets a random, never-shown password hash.
        password_hash=hash_password(password or temporary_password() + temporary_password()),
        must_change_password=password_login,
        password_login=password_login,
        email_login=email_login,
        require_two_step=require_two_step,
    )
    db.add(user)
    db.flush()
    set_user_roles(db, user, tenant, role_ids, granter_permissions)
    return user, password


def main_login(db: Session, email: str) -> User | None:
    """The user someone signs in as with this email (not a linked row)."""
    from sqlalchemy import func

    return db.scalar(
        select(User).where(
            func.lower(User.email) == email.strip().lower(), User.login_user_id.is_(None)
        )
    )


def link_user(
    db: Session,
    *,
    tenant: Tenant,
    main: User,
    role_ids: list[uuid.UUID],
    granter_permissions: set[str],
) -> User:
    """Give the person behind `main` an account in `tenant` too, under the same sign-in: a
    linked row (no password of its own; they sign in as `main` and switch to it)."""
    from app.core.security import hash_password
    from app.services import licensing

    if main.tenant_id == tenant.id or db.scalar(
        select(User.id).where(User.tenant_id == tenant.id, User.email == main.email)
    ):
        raise IamRuleError("This person already has access to this account.")
    try:
        licensing.check_user_room(db, tenant)
    except licensing.LicenseError as exc:
        raise IamRuleError(str(exc)) from None
    user = User(
        tenant_id=tenant.id,
        email=main.email,
        full_name=main.full_name,
        login_user_id=main.id,
        password_hash=hash_password(temporary_password() + temporary_password()),
        must_change_password=False,
        password_login=False,
        email_login=False,
        require_two_step=False,
        language=main.language,
    )
    db.add(user)
    db.flush()
    set_user_roles(db, user, tenant, role_ids, granter_permissions)
    return user


def logins_of(db: Session, user: User) -> list[User]:
    """Every account row of the person behind `user`: the main one first, then linked ones."""
    main_id = user.login_user_id or user.id
    main = db.get(User, main_id)
    rows = list(
        db.scalars(select(User).where(User.login_user_id == main_id).order_by(User.created_at))
    )
    return ([main] if main else []) + rows


def default_admin_role(db: Session, tenant: Tenant) -> Role | None:
    key = {"partner": "partner_admin", "reseller": "reseller_admin"}.get(tenant.type.value)
    if key is None:
        return None
    return db.scalar(select(Role).where(Role.tenant_id.is_(None), Role.key == key))
