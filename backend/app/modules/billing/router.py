"""Usage billing: run rating, see what is owed on usage, and what needs looking at.

Every account sees only the rated charges where it is the payer or the payee (services/rating):
what it owes the account above, and what each account straight below owes it. Only the platform
sees what it owes suppliers (level 0), so no partner ever sees procurement costs.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import case, func, or_, select

from app.core.deps import DbDep, MetaDep, SessionContext, require
from app.models import RatedCharge, Supplier, Tenant, TenantType, UsageRecord
from app.services import audit, rating

router = APIRouter(prefix="/billing", tags=["billing"])

ViewCtx = Annotated[SessionContext, Depends(require("accounts.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("accounts.manage"))]
PERIOD = r"^\d{4}-(0[1-9]|1[0-2])$"


def _me(db: DbDep, ctx: SessionContext) -> Tenant:
    t = db.get(Tenant, ctx.user.tenant_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _bounds(period: str) -> tuple[date, date]:
    y, m = int(period[:4]), int(period[5:])
    nxt = date(y + m // 12, m % 12 + 1, 1)
    return date(y, m, 1), date.fromordinal(nxt.toordinal() - 1)


# ---------------------------------------------------------------- rating


class RateIn(BaseModel):
    period: str = Field(pattern=PERIOD)


class RateOut(BaseModel):
    usage_rated: int
    rows: int
    missing: int
    unattributed: int
    voided: int
    adjustments: int
    fixed_rows: int


@router.post("/rate", response_model=RateOut)
def rate(form: RateIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> RateOut:
    """Rate a month's usage and fixed charges now (it also runs after every CDR import)."""
    if _me(db, ctx).type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "platform_only")
    start, end = _bounds(form.period)
    res = rating.rate_period(db, start, end)
    audit.record(db, action="billing.rated", meta=meta, tenant_id=ctx.user.tenant_id,
                 actor_user_id=ctx.user.id, actor_email=ctx.user.email,
                 entity_type="billing", entity_id=form.period,
                 after={"rows": res.rows, "fixed": res.fixed_rows})  # fmt: skip
    db.commit()
    return RateOut(usage_rated=res.usage_rated, rows=res.rows, missing=res.missing,
                   unattributed=res.unattributed, voided=res.voided,
                   adjustments=res.adjustments, fixed_rows=res.fixed_rows)  # fmt: skip


# ---------------------------------------------------------------- what is owed


class Line(BaseModel):
    kind: str
    unit: str
    quantity: float
    amount: float
    missing: int


class Counterparty(BaseModel):
    direction: Literal["payable", "receivable"]
    party_id: str  # account id, or supplier id for the platform's payables
    party_name: str
    party_kind: Literal["account", "supplier"]
    currency: str
    amount: float
    missing: int
    lines: list[Line]


class SummaryOut(BaseModel):
    period: str
    counterparties: list[Counterparty]


@router.get("/summary", response_model=SummaryOut)
def summary(db: DbDep, ctx: ViewCtx, period: str = Query(pattern=PERIOD)) -> SummaryOut:
    """What the caller's account owes on usage and fixed charges for a month (to the account
    above, or to suppliers for the platform), and what each account below owes it."""
    me = _me(db, ctx)
    rows = db.execute(
        select(RatedCharge.payer_id, RatedCharge.payee_id, RatedCharge.payee_supplier_id,
               RatedCharge.currency, RatedCharge.kind, RatedCharge.unit,
               func.sum(RatedCharge.quantity), func.sum(RatedCharge.amount),
               func.sum(case((RatedCharge.status == "missing_rate", 1), else_=0)))
        .where(RatedCharge.period == period, RatedCharge.status != "void",
               or_(RatedCharge.payer_id == me.id, RatedCharge.payee_id == me.id))
        .group_by(RatedCharge.payer_id, RatedCharge.payee_id, RatedCharge.payee_supplier_id,
                  RatedCharge.currency, RatedCharge.kind, RatedCharge.unit)
    ).all()  # fmt: skip
    groups: dict[tuple[str, str, str, str], Counterparty] = {}
    tenants: set[uuid.UUID] = set()
    sups: set[str] = set()
    for payer, payee, sup, cur, kind, unit, qty, amount, missing in rows:
        if payer == me.id:
            direction, kind_, pid = "payable", ("supplier" if sup else "account"), \
                (sup or str(payee))  # fmt: skip
        else:
            direction, kind_, pid = "receivable", "account", str(payer)
        (sups.add(pid) if kind_ == "supplier" else tenants.add(uuid.UUID(pid)))
        g = groups.setdefault((direction, kind_, pid, cur), Counterparty(
            direction=direction, party_id=pid, party_name="", party_kind=kind_,
            currency=cur, amount=0, missing=0, lines=[]))  # fmt: skip
        g.lines.append(Line(kind=kind, unit=unit, quantity=float(qty or 0),
                            amount=float(amount or 0), missing=int(missing or 0)))  # fmt: skip
        g.amount = float(Decimal(str(g.amount)) + (amount or 0))
        g.missing += int(missing or 0)
    names = {t.id: t.name for t in db.scalars(select(Tenant).where(
        Tenant.id.in_(tenants or {uuid.uuid4()})))}  # fmt: skip
    snames = {s.id: s.name for s in db.scalars(select(Supplier).where(
        Supplier.id.in_(sups or {""})))}  # fmt: skip
    out = []
    for g in groups.values():
        g.party_name = snames.get(g.party_id, "") if g.party_kind == "supplier" \
            else names.get(uuid.UUID(g.party_id), "")  # fmt: skip
        g.lines.sort(key=lambda x: x.kind)
        out.append(g)
    out.sort(key=lambda g: (g.direction, g.party_name.lower()))
    return SummaryOut(period=period, counterparties=out)


# ---------------------------------------------------------------- exceptions


class MissingRate(BaseModel):
    level: int
    payer_id: str
    payer_name: str
    kind: str
    country_iso2: str | None
    records: int
    note: str | None


class Unmatched(BaseModel):
    supplier_id: str
    supplier_name: str
    records: int
    mb: float


class ExceptionsOut(BaseModel):
    period: str
    missing_rates: list[MissingRate]
    unmatched: list[Unmatched]  # platform only: usage on SIMs no one could be matched to
    unrated: int  # platform only: usage records not rated yet


@router.get("/exceptions", response_model=ExceptionsOut)
def exceptions(db: DbDep, ctx: ViewCtx, period: str = Query(pattern=PERIOD)) -> ExceptionsOut:
    """What stops a month's invoices: usage with no rate, and (platform) unmatched usage."""
    me = _me(db, ctx)
    platform = me.type is TenantType.PLATFORM
    cond = [RatedCharge.period == period, RatedCharge.status == "missing_rate"]
    if not platform:
        cond.append(or_(RatedCharge.payer_id == me.id, RatedCharge.payee_id == me.id))
    rows = db.execute(
        select(RatedCharge.level, RatedCharge.payer_id, RatedCharge.kind,
               RatedCharge.country_iso2, func.count(), func.min(RatedCharge.note))
        .where(*cond)
        .group_by(RatedCharge.level, RatedCharge.payer_id, RatedCharge.kind,
                  RatedCharge.country_iso2)
    ).all()  # fmt: skip
    if not platform:  # a partner never sees the platform's supplier level
        rows = [r for r in rows if r[0] > 0]
    names = {t.id: t.name for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({r[1] for r in rows} or {uuid.uuid4()})))}  # fmt: skip
    missing = [MissingRate(level=lv, payer_id=str(p), payer_name=names.get(p, ""), kind=k,
                           country_iso2=c, records=n, note=note)
               for lv, p, k, c, n, note in rows]  # fmt: skip
    unmatched: list[Unmatched] = []
    unrated = 0
    if platform:
        start, end = _bounds(period)
        lo, hi = rating.day_bounds(start, end)
        got = db.execute(
            select(UsageRecord.supplier_id, func.count(), func.sum(UsageRecord.bytes_total))
            .where(UsageRecord.started_at >= lo, UsageRecord.started_at < hi,
                   UsageRecord.superseded_by.is_(None), UsageRecord.match_status == "unmatched")
            .group_by(UsageRecord.supplier_id)
        ).all()  # fmt: skip
        snames = {s.id: s.name for s in db.scalars(select(Supplier).where(
            Supplier.id.in_({g[0] for g in got} or {""})))}  # fmt: skip
        unmatched = [
            Unmatched(supplier_id=s, supplier_name=snames.get(s, ""), records=n,
                      mb=round(float(b or 0) / rating.MB, 3))
            for s, n, b in got
        ]  # fmt: skip
        unrated = rating.unrated_count(db, lo, hi)
    return ExceptionsOut(period=period, missing_rates=missing, unmatched=unmatched,
                         unrated=unrated)  # fmt: skip
