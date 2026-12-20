"""Which partners below their account a user may work with (users.partner_scope).

None (the default) = every partner below, as before. A list of tenant ids = only those partners,
everything below each of them, and the user's own account. The limit is applied to the request's
database session (tenancy.set_limit), so every "my account and below" question asked about the
user's own account answers with the allowed accounts only.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Tenant, TenantTree, TenantType, User
from app.services import tenancy


class PartnerAccessError(ValueError):
    pass


def _ids(raw: list[str] | None) -> list[uuid.UUID] | None:
    if raw is None:
        return None
    out: list[uuid.UUID] = []
    for v in raw:
        try:
            out.append(uuid.UUID(str(v)))
        except ValueError:
            continue
    return out


def chosen(user: User) -> list[uuid.UUID] | None:
    """The partners picked for this user; None = all."""
    return _ids(user.partner_scope)


def _below(db: Session, tenant_id: uuid.UUID) -> dict[uuid.UUID, int]:
    """Every account below `tenant_id` with its depth (no limit applied)."""
    rows = db.execute(
        select(TenantTree.descendant_id, TenantTree.depth).where(
            TenantTree.ancestor_id == tenant_id, TenantTree.depth > 0
        )
    ).tuples()
    return dict(rows.all())


def reach(db: Session, tenant_id: uuid.UUID, picked: list[uuid.UUID] | None) -> set[uuid.UUID]:
    """The accounts a user of `tenant_id` limited to `picked` may reach (None = all below)."""
    below = _below(db, tenant_id)
    if picked is None:
        return {tenant_id, *below}
    out = {tenant_id}
    for pid in picked:
        if pid in below:
            out.update(d for d in db.scalars(
                select(TenantTree.descendant_id).where(TenantTree.ancestor_id == pid)))  # fmt: skip
    return out


def allowed_ids(db: Session, user: User) -> set[uuid.UUID] | None:
    picked = chosen(user)
    if picked is None:
        return None
    return reach(db, user.tenant_id, picked)


def apply(db: Session, user: User) -> None:
    """Limit this request's session to what the signed-in user may reach."""
    tenancy.set_limit(db, user.tenant_id, allowed_ids(db, user))


def clean(
    db: Session,
    tenant_id: uuid.UUID,
    picked: list[uuid.UUID] | None,
    granter_allowed: frozenset[uuid.UUID] | set[uuid.UUID] | None,
) -> list[str] | None:
    """Check a choice for a user of `tenant_id` made by someone who may reach `granter_allowed`
    (None = no limit), and return it as stored."""
    if picked is None:
        result = None
    else:
        below = _below(db, tenant_id)
        unknown = [p for p in picked if p not in below]
        if unknown:
            raise PartnerAccessError("Pick partners below this user's account.")
        # Keep the top-most picks only: a partner below another picked one adds nothing.
        keep = [p for p in dict.fromkeys(picked) if not _under_any(db, p, set(picked) - {p})]
        result = [str(p) for p in keep]
    if granter_allowed is not None:
        wanted = reach(db, tenant_id, None if result is None else [uuid.UUID(r) for r in result])
        if not wanted <= granter_allowed:
            raise PartnerAccessError("You can only give access to partners you can reach.")
    return result


def _under_any(db: Session, tenant_id: uuid.UUID, others: set[uuid.UUID]) -> bool:
    if not others:
        return False
    return (
        db.scalar(
            select(TenantTree.ancestor_id)
            .where(
                TenantTree.descendant_id == tenant_id,
                TenantTree.depth > 0,
                TenantTree.ancestor_id.in_(list(others)),
            )
            .limit(1)
        )
        is not None
    )


def within(db: Session, user: User, granter_allowed: frozenset[uuid.UUID] | None) -> bool:
    """True if everything `user` may reach is also reachable by the granter."""
    if granter_allowed is None:
        return True
    return reach(db, user.tenant_id, chosen(user)) <= granter_allowed


def after_create(db: Session, creator: User, tenant: Tenant) -> None:
    """A limited user who adds a partner straight under their own account gets access to it."""
    picked = chosen(creator)
    if picked is None or tenant.parent_id != creator.tenant_id:
        return
    if tenant.id not in picked:
        creator.partner_scope = [*(str(p) for p in picked), str(tenant.id)]
        apply(db, creator)


@dataclass
class Choice:
    id: uuid.UUID
    name: str
    type: TenantType
    parent_id: uuid.UUID | None
    depth: int


def choices(db: Session, tenant_id: uuid.UUID) -> list[Choice]:
    """Accounts below `tenant_id` that may be picked, limited to what the caller reaches."""
    below = _below(db, tenant_id)
    if not below:
        return []
    # Below the caller's own account only what they reach; an account further down is reachable
    # with everything under it already.
    ids = tenancy.limited(db, tenant_id, below)
    rows = db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
    out = [Choice(t.id, t.name, t.type, t.parent_id, below[t.id]) for t in rows]
    return sorted(out, key=lambda c: (c.depth, c.name.lower()))


def granter_limit(db: Session, user: User) -> frozenset[uuid.UUID] | None:
    """What the signed-in user (the granter) may reach; None = no limit."""
    return tenancy.limit_for(db, user.tenant_id)
