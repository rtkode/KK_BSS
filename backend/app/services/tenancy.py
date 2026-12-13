"""Tenant tree operations and tenant scoping.

Every query for tenant-owned data must be limited to the caller's visible tenants: their own
tenant and everything below it. visible_tenant_ids() is the one place that rule is defined.
"""

from __future__ import annotations

import re
import uuid

from sqlalchemy import insert, literal, select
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


def visible_tenant_ids(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    """The tenant itself and all of its descendants, at any depth."""
    return list(
        db.scalars(select(TenantTree.descendant_id).where(TenantTree.ancestor_id == tenant_id))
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
