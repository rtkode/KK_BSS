"""Usage from supplier CDRs for the account and the customer it belongs to.

A customer's usage: the records of the SIMs the customer holds plans on. An account's usage: the
records of SIMs held by it and the accounts below it. Supplier costs are never shown here; what
an account pays the one above is billing's work.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import ColumnElement, select

from app.core.deps import DbDep, SessionContext, require, tenant_in_scope
from app.models import Customer, CustomerService, Tenant, UsageRecord
from app.models.base import utcnow
from app.modules.usage.schemas import UsageOut
from app.services import usage_view
from app.services.tenancy import visible_tenant_ids

router = APIRouter(prefix="/usage", tags=["usage"])

CustomersCtx = Annotated[SessionContext, Depends(require("customers.view"))]
AccountsCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
MAX_DAYS = 366


class UsageLine(BaseModel):
    id: str
    started_at: datetime
    usage_type: str
    iccid: str | None
    country_iso2: str | None
    network: str | None
    bytes_total: int
    seconds: int
    events: int
    customer_service_id: str | None
    plan_name: str | None = None


class AccountUsage(BaseModel):
    tenant_id: uuid.UUID
    name: str
    usage: UsageOut


class UsageView(BaseModel):
    day_from: date
    day_to: date
    usage: UsageOut
    lines: list[UsageLine] = []
    accounts: list[AccountUsage] = []


def _period(
    day_from: date | None, day_to: date | None
) -> tuple[date, date, list[ColumnElement[bool]]]:
    to = day_to or utcnow().date()
    frm = day_from or (to - timedelta(days=29))
    if frm > to or (to - frm).days > MAX_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Choose up to a year.")
    conds: list[ColumnElement[bool]] = [
        UsageRecord.started_at >= datetime.combine(frm, datetime.min.time()),
        UsageRecord.started_at < datetime.combine(to + timedelta(days=1), datetime.min.time()),
    ]
    return frm, to, conds


@router.get("/customers/{customer_id}", response_model=UsageView)
def customer_usage(
    customer_id: str,
    db: DbDep,
    ctx: CustomersCtx,
    day_from: date | None = None,
    day_to: date | None = None,
) -> UsageView:
    """The usage on the customer's SIMs in the period (default the last 30 days), with the
    latest 100 records."""
    c = db.get(Customer, customer_id[:36])
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, c.tenant_id)
    frm, to, period = _period(day_from, day_to)
    held = select(CustomerService.sim_id).where(
        CustomerService.customer_id == c.id, CustomerService.sim_id.is_not(None)
    )
    sims = [s for s in db.scalars(held).all() if s]
    if not sims:
        return UsageView(day_from=frm, day_to=to, usage=UsageOut(**usage_view.Totals().out(
            cost=False)))  # fmt: skip
    conds = [UsageRecord.sim_id.in_(sorted(set(sims))), *period]
    t = usage_view.one(db, conds, countries=True)
    rows = db.scalars(
        select(UsageRecord).where(UsageRecord.superseded_by.is_(None), *conds)
        .order_by(UsageRecord.started_at.desc()).limit(100)
    ).all()  # fmt: skip
    plans = dict(db.execute(select(CustomerService.id, CustomerService.plan_name).where(
        CustomerService.customer_id == c.id)).tuples().all())  # fmt: skip
    lines = [UsageLine.model_validate(r, from_attributes=True).model_copy(
        update={"plan_name": plans.get(r.customer_service_id or "")}) for r in rows]  # fmt: skip
    return UsageView(day_from=frm, day_to=to, usage=UsageOut(**t.out(cost=False, countries=True)),
                     lines=lines)  # fmt: skip


@router.get("/accounts/{tenant_id}", response_model=UsageView)
def account_usage(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: AccountsCtx,
    day_from: date | None = None,
    day_to: date | None = None,
    below: bool = Query(True, description="Include the accounts below it"),
) -> UsageView:
    """The usage on SIMs the account holds (and, by default, the accounts below it hold), in the
    period (default the last 30 days), with a line per account."""
    t = tenant_in_scope(db, ctx, tenant_id)
    frm, to, period = _period(day_from, day_to)
    ids = visible_tenant_ids(db, t.id) if below else [t.id]
    conds = [UsageRecord.tenant_id.in_(ids), *period]
    per = usage_view.usage(db, conds, by=UsageRecord.tenant_id, countries=True)
    total = usage_view.Totals()
    for x in per.values():
        total.records += x.records
        total.unmatched += x.unmatched
        total.bytes_total += x.bytes_total
        total.seconds += x.seconds
        total.sms += x.sms
        for k, v in x.countries.items():
            c = total.countries.setdefault(k, {"records": 0, "bytes_total": 0, "seconds": 0,
                                               "sms": 0})  # fmt: skip
            for f in c:
                c[f] += v[f]
    names = dict(db.execute(select(Tenant.id, Tenant.name).where(
        Tenant.id.in_(list(per)))).tuples().all()) if per else {}  # fmt: skip
    accounts = sorted(
        (AccountUsage(tenant_id=k, name=names.get(k, "—"), usage=UsageOut(**v.out(cost=False)))
         for k, v in per.items() if k is not None),
        key=lambda a: (a.tenant_id != t.id, -a.usage.bytes_total, a.name),
    )  # fmt: skip
    return UsageView(day_from=frm, day_to=to,
                     usage=UsageOut(**total.out(cost=False, countries=True)),
                     accounts=accounts)  # fmt: skip
