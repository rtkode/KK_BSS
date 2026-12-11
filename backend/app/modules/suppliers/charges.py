"""Suppliers > (a supplier) > Rate card > Fixed charges: the supplier's pricing policy on top of
its usage rates (see app/services/charges.py).

A policy is per supplier type and applies from a day on. Saving makes a new policy from its day
(today or later; saving again for the same day replaces it), so past invoices keep the charges
of their day. A policy not in force yet can be removed.

Viewing needs suppliers.view; saving needs suppliers.rates (platform only).
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.deps import DbDep, MetaDep
from app.models import SupplierChargePolicy
from app.models.supplier_rate import CHARGES
from app.modules.suppliers.rates import RatesCtx, _supplier, _supply
from app.modules.suppliers.router import ViewCtx
from app.services import audit
from app.services import charges as chg
from app.services import suppliers as supplier_svc

router = APIRouter(prefix="/suppliers", tags=["supplier charges"])
CURRENCY = re.compile(r"^[A-Z]{3}$")


class PolicyOut(BaseModel):
    id: str
    supply_type: str
    effective_from: date
    currency: str
    charges: dict[str, float]
    notes: str | None
    created_by: str | None
    created_at: datetime
    state: str  # current, scheduled, past


class ChargesOut(BaseModel):
    supply_type: str
    supply_types: list[str]
    charges: list[str]  # every charge there is, in order
    current: PolicyOut | None
    policies: list[PolicyOut]  # newest first
    currency: str | None  # the supplier's own


class PolicyIn(BaseModel):
    supply_type: str | None = None
    effective_from: date | None = None
    currency: str | None = Field(default=None, max_length=3)
    charges: dict[str, float | None] = Field(default_factory=dict)
    notes: str | None = Field(default=None, max_length=2000)


def _today() -> date:
    return datetime.now(UTC).date()


def _out(p: SupplierChargePolicy, current_id: str | None, today: date) -> PolicyOut:
    state = "current" if p.id == current_id else ("scheduled" if p.effective_from > today
                                                  else "past")  # fmt: skip
    return PolicyOut(
        id=p.id, supply_type=p.supply_type, effective_from=p.effective_from, currency=p.currency,
        charges={k: float(v) for k, v in (p.charges or {}).items()}, notes=p.notes,
        created_by=p.created_by, created_at=p.created_at, state=state,
    )  # fmt: skip


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


@router.get("/{supplier_id}/charges", response_model=ChargesOut)
def get_charges(
    supplier_id: str, db: DbDep, ctx: ViewCtx,
    type: Annotated[str | None, Query(max_length=10)] = None,
) -> ChargesOut:  # fmt: skip
    """The supplier's fixed charges for one type: the policy in force today and every one."""
    s = _supplier(db, supplier_id)
    types = supplier_svc.supply_types(s)
    typ = type if type in types else types[0]
    today = _today()
    cur = chg.policy_on(db, s.id, typ, today)
    rows = chg.policies(db, s.id, typ)
    return ChargesOut(
        supply_type=typ, supply_types=types, charges=list(CHARGES),
        current=_out(cur, cur.id, today) if cur else None,
        policies=[_out(p, cur.id if cur else None, today) for p in rows],
        currency=s.currency,
    )  # fmt: skip


@router.post("/{supplier_id}/charges", response_model=ChargesOut,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def save_charges(
    supplier_id: str, form: PolicyIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> ChargesOut:
    """Set the supplier's fixed charges from a day on (today by default)."""
    s = _supplier(db, supplier_id)
    typ = _supply(s, form.supply_type)
    on = form.effective_from or _today()
    if on < _today():
        raise _bad("Charges start today or later: past invoices keep the charges of their day.")
    currency = (form.currency or s.currency or "USD").upper()
    if not CURRENCY.match(currency):
        raise _bad("Currency is a 3-letter code such as USD.")
    try:
        amounts = chg.clean_amounts(dict(form.charges))
    except chg.ChargesError as exc:
        raise _bad(str(exc)) from None
    row = db.scalar(select(SupplierChargePolicy).where(
        SupplierChargePolicy.supplier_id == s.id, SupplierChargePolicy.supply_type == typ,
        SupplierChargePolicy.effective_from == on))  # fmt: skip
    before = {"charges": dict(row.charges), "currency": row.currency} if row else None
    if row is None:
        row = SupplierChargePolicy(supplier_id=s.id, supply_type=typ, effective_from=on)
        db.add(row)
    row.currency, row.charges = currency, amounts
    row.notes = (form.notes or "").strip() or None
    row.created_by = ctx.user.email
    db.flush()
    audit.record(
        db, action="supplier.charges.saved", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="supplier",
        entity_id=s.id, before=before,
        after={"supply_type": typ, "from": on.isoformat(), "currency": currency,
               "charges": amounts},
    )  # fmt: skip
    return get_charges(s.id, db, ctx, typ)


@router.delete("/{supplier_id}/charges/{policy_id}", response_model=ChargesOut)
def delete_charges(
    supplier_id: str, policy_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> ChargesOut:
    """Remove charges not in force yet."""
    s = _supplier(db, supplier_id)
    row = db.get(SupplierChargePolicy, policy_id)
    if row is None or row.supplier_id != s.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if row.effective_from <= _today():
        raise HTTPException(
            status.HTTP_409_CONFLICT, ["Charges in force are kept: set new ones from a later day."]
        )
    typ = row.supply_type
    db.delete(row)
    db.flush()
    audit.record(
        db, action="supplier.charges.removed", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="supplier",
        entity_id=s.id, before={"supply_type": typ, "from": row.effective_from.isoformat()},
    )  # fmt: skip
    return get_charges(s.id, db, ctx, typ)
