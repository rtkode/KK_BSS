"""Tenant tree operations and tenant scoping.

Every query for tenant-owned data must be limited to the caller's visible tenants: their own
tenant and everything below it. visible_tenant_ids() is the one place that rule is defined.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import insert, literal, select, true
from sqlalchemy.orm import Session

from app.models import Tenant, TenantStatus, TenantTree, TenantType
from app.models.base import UUIDBin

_SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$")

# Which tenant types may sit directly under which parent type.
ALLOWED_CHILDREN: dict[TenantType, set[TenantType]] = {
    TenantType.PLATFORM: {TenantType.PARTNER, TenantType.RESELLER},
    TenantType.PARTNER: {TenantType.PARTNER, TenantType.RESELLER},  # partner -> sub-partner
    TenantType.RESELLER: {TenantType.RESELLER},  # resellers only ever have resellers below
}


class TenantRuleError(ValueError):
    pass


def create_tenant(
    db: Session,
    *,
    name: str,
    slug: str,
    type: TenantType,
    parent: Tenant | None,
) -> Tenant:
    if not _SLUG_RE.match(slug):
        raise TenantRuleError("Slug must be lower-case letters, digits and hyphens.")
    if parent is None:
        if type is not TenantType.PLATFORM:
            raise TenantRuleError("Only the platform tenant can have no parent.")
        if db.scalar(select(Tenant.id).where(Tenant.type == TenantType.PLATFORM)) is not None:
            raise TenantRuleError("The platform tenant already exists.")
    elif type not in ALLOWED_CHILDREN[parent.type]:
        raise TenantRuleError(f"A {type.value} cannot be created under a {parent.type.value}.")

    tenant = Tenant(
        id=uuid.uuid4(), name=name, slug=slug, type=type, parent_id=parent.id if parent else None
    )
    db.add(tenant)
    db.flush()

    # Closure rows: self at depth 0, plus every ancestor of the parent at depth + 1.
    db.add(TenantTree(ancestor_id=tenant.id, descendant_id=tenant.id, depth=0))
    if parent is not None:
        db.execute(
            insert(TenantTree).from_select(
                ["ancestor_id", "descendant_id", "depth"],
                select(
                    TenantTree.ancestor_id,
                    literal(tenant.id, type_=UUIDBin()),
                    TenantTree.depth + 1,
                ).where(TenantTree.descendant_id == parent.id),
            )
        )
    db.flush()

    from app.services import knowledge_library

    knowledge_library.seed(db, tenant.id)  # the standard eSIM help articles
    return tenant


# ---------------------------------------------------------------- partner access limit
#
# A user may be limited to some partners below their account (users.partner_scope, see
# services/partner_access). For the request's database session the limit is kept in db.info:
# (the user's tenant id, the tenant ids they may reach). Every "my account and below" helper
# (visible_tenant_ids, can_access, partners.descendants, finance.scope_tenants) asked about that
# tenant returns only the allowed ones. Questions about any other tenant are not touched.

_LIMIT_KEY = "kk_partner_limit"


def set_limit(db: Session, viewer_id: uuid.UUID, allowed: Iterable[uuid.UUID] | None) -> None:
    if allowed is None:
        db.info.pop(_LIMIT_KEY, None)
    else:
        db.info[_LIMIT_KEY] = (viewer_id, frozenset(allowed))


def limit_for(db: Session, tenant_id: uuid.UUID) -> frozenset[uuid.UUID] | None:
    """The tenants the signed-in user may reach when `tenant_id` is their own account and they
    are limited to some partners; None means no limit."""
    held = db.info.get(_LIMIT_KEY)
    if held is None or held[0] != tenant_id:
        return None
    return held[1]  # type: ignore[no-any-return]


@contextmanager
def unlimited(db: Session) -> Iterator[None]:
    """Run account-wide bookkeeping (not what the user is shown) without the user's limit."""
    held = db.info.pop(_LIMIT_KEY, None)
    try:
        yield
    finally:
        if held is not None:
            db.info[_LIMIT_KEY] = held


def limited(db: Session, tenant_id: uuid.UUID, ids: Iterable[uuid.UUID]) -> list[uuid.UUID]:
    allowed = limit_for(db, tenant_id)
    return list(ids) if allowed is None else [i for i in ids if i in allowed]


def limit_clause(db: Session, tenant_id: uuid.UUID, column: Any) -> Any:
    """A WHERE condition keeping rows whose tenant column the user may reach."""
    allowed = limit_for(db, tenant_id)
    return true() if allowed is None else column.in_(list(allowed) or [uuid.uuid4()])


def visible_tenant_ids(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    """The tenant itself and all of its descendants, at any depth."""
    return limited(
        db,
        tenant_id,
        db.scalars(select(TenantTree.descendant_id).where(TenantTree.ancestor_id == tenant_id)),
    )


def ancestor_ids(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    """Ancestors from nearest to the root (excluding the tenant itself)."""
    rows = db.execute(
        select(TenantTree.ancestor_id)
        .where(TenantTree.descendant_id == tenant_id, TenantTree.depth > 0)
        .order_by(TenantTree.depth)
    )
    return [r[0] for r in rows]


def can_access(db: Session, viewer_tenant_id: uuid.UUID, target_tenant_id: uuid.UUID) -> bool:
    allowed = limit_for(db, viewer_tenant_id)
    if allowed is not None:
        return target_tenant_id in allowed
    return (
        db.scalar(
            select(TenantTree.depth).where(
                TenantTree.ancestor_id == viewer_tenant_id,
                TenantTree.descendant_id == target_tenant_id,
            )
        )
        is not None
    )


def platform_tenant(db: Session) -> Tenant | None:
    return db.scalar(select(Tenant).where(Tenant.type == TenantType.PLATFORM))


def is_active_chain(db: Session, tenant_id: uuid.UUID) -> bool:
    """False if the tenant or any tenant above it is suspended or still being onboarded."""
    suspended = db.scalar(
        select(Tenant.id)
        .join(TenantTree, TenantTree.ancestor_id == Tenant.id)
        .where(TenantTree.descendant_id == tenant_id, Tenant.status != TenantStatus.ACTIVE)
        .limit(1)
    )
    if suspended is not None:
        return False
    from app.services import licensing

    return not (licensing.enforced(db) and licensing.chain_unlicensed(db, tenant_id))
