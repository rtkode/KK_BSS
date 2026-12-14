"""The reseller id an account uses at a supplier.

A supplier's API connection carries our reseller id there (connection setting "reseller_id",
e.g. Roamability's reseller account number). A partner may have its own reseller id at that
supplier (rajivt rule 2026-12-14): it is set when the supplier is given to the partner (wizard
or the partner's Suppliers tab), prefilled with the value above, and stored on
tenant_suppliers.reseller_id. The supplier master is never changed.

The value used for an account: its own, else the nearest account above with one, else the
supplier's own (master).
"""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.integrations.suppliers import get_adapter
from app.models import SupplierConnection, Tenant, TenantType
from app.models.partner import TenantSupplier
from app.services.tenancy import ancestor_ids

SETTING = "reseller_id"
MAX_LEN = 64


class ResellerIdError(ValueError):
    pass


def _connections(db: Session, supplier_ids: set[str]) -> list[SupplierConnection]:
    """Active connections, production first, in their order."""
    rows = db.scalars(
        select(SupplierConnection)
        .where(
            SupplierConnection.supplier_id.in_(supplier_ids or {""}),
            SupplierConnection.is_active.is_(True),
        )
        .order_by(SupplierConnection.sort_order)
    )
    return sorted(rows, key=lambda c: c.environment != "production")


def _text(v: object) -> str | None:
    if v is None or isinstance(v, bool):
        return None
    s = str(v).strip()
    return s or None


def masters(db: Session, supplier_ids: set[str]) -> dict[str, str | None]:
    """The supplier's own reseller id (from its API connection settings), per supplier."""
    out: dict[str, str | None] = dict.fromkeys(supplier_ids)
    for c in _connections(db, supplier_ids):
        if out.get(c.supplier_id) is None:
            out[c.supplier_id] = _text((c.settings or {}).get(SETTING))
    return out


def master(db: Session, supplier_id: str) -> str | None:
    return masters(db, {supplier_id})[supplier_id]


def own(db: Session, tenant_id: uuid.UUID) -> dict[str, str | None]:
    """The reseller ids set on this account itself, per supplier it has."""
    return {
        sid: _text(rid)
        for sid, rid in db.execute(
            select(TenantSupplier.supplier_id, TenantSupplier.reseller_id).where(
                TenantSupplier.tenant_id == tenant_id
            )
        )
    }


def inherited(db: Session, tenant: Tenant, supplier_ids: set[str]) -> dict[str, str | None]:
    """What an account gets when it sets none of its own: the nearest account above with one,
    else the supplier's own."""
    out = masters(db, supplier_ids)
    chain = [] if tenant.type is TenantType.PLATFORM else ancestor_ids(db, tenant.id)
    if not chain or not supplier_ids:
        return out
    depth = {tid: i for i, tid in enumerate(chain)}
    best: dict[str, tuple[int, str]] = {}
    for tid, sid, rid in db.execute(
        select(
            TenantSupplier.tenant_id, TenantSupplier.supplier_id, TenantSupplier.reseller_id
        ).where(
            TenantSupplier.tenant_id.in_(chain),
            TenantSupplier.supplier_id.in_(supplier_ids),
            TenantSupplier.reseller_id.is_not(None),
        )
    ):
        v = _text(rid)
        if v and (sid not in best or depth[tid] < best[sid][0]):
            best[sid] = (depth[tid], v)
    out.update({sid: v for sid, (_, v) in best.items()})
    return out


def for_tenant(db: Session, tenant_id: uuid.UUID | None, supplier_id: str) -> str | None:
    """The reseller id to use at this supplier when working for this account."""
    if tenant_id is not None:
        tenant = db.get(Tenant, tenant_id)
        if tenant is not None:
            mine = own(db, tenant.id).get(supplier_id)
            if mine:
                return mine
            return inherited(db, tenant, {supplier_id})[supplier_id]
    return master(db, supplier_id)


def _integer_only(db: Session, supplier_id: str) -> bool:
    """The supplier's integration takes only a number as reseller id (e.g. Roamability)."""
    from app.services.supplier_api import adapter_key

    for c in _connections(db, {supplier_id}):
        cls = get_adapter(adapter_key(c))
        for p in cls.settings_fields if cls else ():
            if p.name == SETTING:
                return p.type == "integer"
    return False


def clean(db: Session, supplier_id: str, value: str | None) -> str | None:
    """Check a reseller id typed for a partner. Empty = none of its own."""
    v = _text(value)
    if v is None:
        return None
    if len(v) > MAX_LEN:
        raise ResellerIdError(f"Reseller id is too long (at most {MAX_LEN} characters).")
    if _integer_only(db, supplier_id) and not v.isdigit():
        raise ResellerIdError(f"Reseller id must be a whole number: {v}")
    return v


def save(
    db: Session, tenant: Tenant, values: dict[str, str | None]
) -> dict[str, tuple[str | None, str | None]]:
    """Set the account's own reseller ids. A value equal to the inherited one is stored as
    none (so it follows the account above). Returns {supplier_id: (before, after)} changes."""
    rows = {
        r.supplier_id: r
        for r in db.scalars(select(TenantSupplier).where(TenantSupplier.tenant_id == tenant.id))
    }
    wanted = {sid: v for sid, v in values.items() if sid in rows}
    above = inherited(db, tenant, set(wanted))
    changed: dict[str, tuple[str | None, str | None]] = {}
    for sid, raw in wanted.items():
        v = clean(db, sid, raw)
        if v is not None and v == above.get(sid):
            v = None
        before = _text(rows[sid].reseller_id)
        if before != v:
            rows[sid].reseller_id = v
            changed[sid] = (before, v)
    db.flush()
    return changed
