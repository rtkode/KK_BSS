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
from app.models import PartnerInvoice, RatedCharge, Supplier, Tenant, TenantType, UsageRecord
from app.services import audit, ledger, rating
from app.services import current_revenue as cr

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


# ---------------------------------------------------------------- receivables and payables


def _names(db: DbDep, ids: set[str]) -> dict[str, str]:
    tids, sids = set(), set()
    for i in ids:
        try:
            tids.add(uuid.UUID(i))
        except ValueError:
            sids.add(i)
    out = {str(t.id): t.name for t in db.scalars(select(Tenant).where(
        Tenant.id.in_(tids or {uuid.uuid4()})))}  # fmt: skip
    out.update({s.id: s.name for s in db.scalars(select(Supplier).where(
        Supplier.id.in_(sids or {""})))})  # fmt: skip
    return out


class AgeingRow(BaseModel):
    party_id: str
    party_name: str
    party_kind: Literal["account", "supplier"]
    currency: str
    invoices: int
    current: float
    d1_30: float
    d31_60: float
    d61_90: float
    d90_plus: float
    total: float
    ledger_balance: float  # the whole running balance with them (credit notes, retail, ...)


class BalancesOut(BaseModel):
    as_of: date
    receivables: list[AgeingRow]  # what accounts below owe the caller
    payables: list[AgeingRow]  # what the caller owes above (and suppliers, for the platform)


@router.get("/balances", response_model=BalancesOut)
def balances(db: DbDep, ctx: ViewCtx) -> BalancesOut:
    """Open invoice balances by how long past due, both ways, with the ledger balance."""
    me = _me(db, ctx)
    today = date.today()
    pi = PartnerInvoice
    sent = db.scalars(select(pi).where(pi.tenant_id == me.id, pi.issuer_supplier_id.is_(None)))
    got = list(db.scalars(select(pi).where(pi.partner_id == me.id,
                                           pi.issuer_supplier_id.is_(None))))  # fmt: skip
    if me.type is TenantType.PLATFORM:
        got += list(db.scalars(select(pi).where(pi.tenant_id == me.id,
                                                pi.issuer_supplier_id.is_not(None))))  # fmt: skip
    rec = ledger.ageing(sent, lambda i: (str(i.partner_id), "account"), today)
    pay = ledger.ageing(got, lambda i: (i.issuer_supplier_id, "supplier") if i.issuer_supplier_id
                        else (str(i.tenant_id), "account"), today)  # fmt: skip
    books = ledger.party_balances(db, me.id)
    names = _names(db, {a.party for a in rec + pay})

    def row(a: ledger.Ageing, sign: int) -> AgeingRow:
        return AgeingRow(
            party_id=a.party, party_name=names.get(a.party, ""),
            party_kind="supplier" if a.party_kind == "supplier" else "account",
            currency=a.currency, invoices=a.invoices,
            **{k: float(v) for k, v in a.buckets.items()}, total=float(a.total),
            ledger_balance=float(sign * books.get((a.party, a.currency), Decimal(0))),
        )  # fmt: skip

    return BalancesOut(as_of=today, receivables=[row(a, 1) for a in rec],
                       payables=[row(a, -1) for a in pay])  # fmt: skip


# ---------------------------------------------------------------- ledger


class LedgerRow(BaseModel):
    id: str
    entry_on: date
    kind: str
    party_id: str
    party_name: str
    invoice_id: str | None
    memo: str | None
    debit: float
    credit: float
    currency: str
    balance: float  # running, per currency


class LedgerOut(BaseModel):
    opening: float
    rows: list[LedgerRow]


@router.get("/ledger", response_model=LedgerOut)
def ledger_view(db: DbDep, ctx: ViewCtx, start: date | None = None, end: date | None = None,
                party: str | None = None) -> LedgerOut:  # fmt: skip
    """The caller's own books (with one counterparty when party is given)."""
    me = _me(db, ctx)
    rows = ledger.entries(db, me.id, start=start, end=end, counterparty=party)
    opening = ledger.opening(db, me.id, start, party) if start else Decimal(0)
    names = _names(db, {str(r.counterparty_id) if r.counterparty_id else
                        r.counterparty_supplier_id or "" for r in rows})  # fmt: skip
    run: dict[str, Decimal] = {}
    out = []
    for r in rows:
        pid = str(r.counterparty_id) if r.counterparty_id else r.counterparty_supplier_id or ""
        run[r.currency] = run.get(r.currency, opening) + r.debit - r.credit
        out.append(LedgerRow(id=r.id, entry_on=r.entry_on, kind=r.kind, party_id=pid,
                             party_name=names.get(pid, ""), invoice_id=r.invoice_id, memo=r.memo,
                             debit=float(r.debit), credit=float(r.credit), currency=r.currency,
                             balance=float(run[r.currency])))  # fmt: skip
    return LedgerOut(opening=float(opening), rows=out)


# ---------------------------------------------------------------- settlement (prepaid)


class SettlementOut(BaseModel):
    period: str
    party_id: str
    party_name: str
    currency: str
    retail_collected_by_you: float  # money your gateway took for their sales
    retail_collected_by_them: float  # money their gateway took for your sales
    invoiced_to_them: float  # issued invoices for the month, you -> them
    invoiced_to_you: float  # them -> you
    paid_by_them: float
    paid_by_you: float
    net: float  # > 0: they owe you; < 0: you owe them


@router.get("/settlement", response_model=SettlementOut)
def settlement(db: DbDep, ctx: ViewCtx, party: uuid.UUID,
               period: str = Query(pattern=PERIOD)) -> SettlementOut:  # fmt: skip
    """A month's statement with the account above or one straight below: retail money one
    collected for the other (prepaid), invoices and payments, netted off."""
    me = _me(db, ctx)
    other = db.get(Tenant, party)
    if other is None or not (other.parent_id == me.id or me.parent_id == other.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    start, end = _bounds(period)
    z = Decimal(0)
    rb_you = rb_them = inv_them = inv_you = paid_them = paid_you = z
    cur = None
    for r in ledger.entries(db, me.id, start=start, end=end, counterparty=str(party)):
        if r.kind == "retail_collected":
            cur = cur or r.currency
            rb_you += r.credit
            rb_them += r.debit
    pi = PartnerInvoice
    for inv in db.scalars(select(pi).where(
        pi.period_start == start, pi.issuer_supplier_id.is_(None), pi.issued_at.is_not(None),
        pi.status != "cancelled",
        or_((pi.tenant_id == me.id) & (pi.partner_id == party),
            (pi.tenant_id == party) & (pi.partner_id == me.id)),
    )):  # fmt: skip
        cur = cur or inv.currency
        if inv.tenant_id == me.id:
            inv_them += inv.total
            paid_them += inv.paid_total
        else:
            inv_you += inv.total
            paid_you += inv.paid_total
    net = (inv_them - paid_them) - (inv_you - paid_you) + rb_them - rb_you
    return SettlementOut(
        period=period, party_id=str(party), party_name=other.name, currency=cur or "USD",
        retail_collected_by_you=float(rb_you), retail_collected_by_them=float(rb_them),
        invoiced_to_them=float(inv_them), invoiced_to_you=float(inv_you),
        paid_by_them=float(paid_them), paid_by_you=float(paid_you), net=float(net),
    )  # fmt: skip


# ---------------------------------------------------------------- margin per level


class MarginLine(BaseModel):
    kind: str
    revenue: float  # billed to the accounts below (rated usage + fixed charges)
    cost: float  # billed to you by the account above (or suppliers, for the platform)
    margin: float


class LevelRow(BaseModel):
    level: int  # 0 = platform -> supplier, 1 = partners under the platform -> platform, ...
    billed: float
    relationships: int


class MarginOut(BaseModel):
    period: str
    currency: str
    revenue: float
    cost: float
    margin: float
    lines: list[MarginLine]
    by_account: list[MarginLine]  # revenue per account straight below (kind = account name)
    levels: list[LevelRow]  # platform only: what is billed at every level of the network


@router.get("/margin", response_model=MarginOut)
def margin(db: DbDep, ctx: ViewCtx, period: str = Query(pattern=PERIOD)) -> MarginOut:
    """The caller's margin on rated usage and fixed charges for a month: what it billed the
    accounts below less what it was billed above (sales estimates are in Reports)."""
    me = _me(db, ctx)
    base = [RatedCharge.period == period, RatedCharge.status != "void"]
    kinds: dict[str, list[Decimal]] = {}
    accounts: dict[str, Decimal] = {}
    cur = "USD"
    for payer, payee, kind, c, amount in db.execute(
        select(RatedCharge.payer_id, RatedCharge.payee_id, RatedCharge.kind, RatedCharge.currency,
               func.sum(RatedCharge.amount))
        .where(*base, or_(RatedCharge.payer_id == me.id, RatedCharge.payee_id == me.id))
        .group_by(RatedCharge.payer_id, RatedCharge.payee_id, RatedCharge.kind,
                  RatedCharge.currency)
    ).all():  # fmt: skip
        cur = c
        v = Decimal(amount or 0)
        k = kinds.setdefault(kind, [Decimal(0), Decimal(0)])
        if payee == me.id:
            k[0] += v
            accounts[str(payer)] = accounts.get(str(payer), Decimal(0)) + v
        else:
            k[1] += v
    names = _names(db, set(accounts))
    lines = [MarginLine(kind=k, revenue=float(r), cost=float(c), margin=float(r - c))
             for k, (r, c) in sorted(kinds.items())]  # fmt: skip
    rev = sum((v[0] for v in kinds.values()), Decimal(0))
    cost = sum((v[1] for v in kinds.values()), Decimal(0))
    levels: list[LevelRow] = []
    if me.type is TenantType.PLATFORM:
        levels = [LevelRow(level=lv, billed=float(a or 0), relationships=int(n or 0))
                  for lv, a, n in db.execute(
                      select(RatedCharge.level, func.sum(RatedCharge.amount),
                             func.count(func.distinct(RatedCharge.payer_id)))
                      .where(*base).group_by(RatedCharge.level).order_by(RatedCharge.level)
                  ).all()]  # fmt: skip
    return MarginOut(
        period=period, currency=cur, revenue=float(rev), cost=float(cost),
        margin=float(rev - cost), lines=lines,
        by_account=sorted([MarginLine(kind=names.get(a, a), revenue=float(v), cost=0,
                                      margin=float(v)) for a, v in accounts.items()],
                          key=lambda m: -m.revenue),
        levels=levels,
    )  # fmt: skip


# ---------------------------------------------------------------- current revenue


class RevCountry(BaseModel):
    country_iso2: str | None
    revenue: float
    cost: float
    profit: float
    data_mb: float


class RevFigures(BaseModel):
    revenue: float
    cost: float
    profit: float
    margin: float | None  # profit as % of revenue
    data_mb: float
    minutes: float
    sms: int
    records: int
    orders: int  # subscribers' paid shop orders (own subscribers only)
    unpriced: int  # usage lines a rate is still missing for (revenue or cost unknown)
    country_count: int
    countries: list[RevCountry]


class RevTotal(RevFigures):
    projected_revenue: float | None  # at this month's pace, by month end (current month only)
    projected_profit: float | None


class RevAccount(RevFigures):
    tenant_id: str
    name: str
    type: str
    status: str
    logo_url: str | None
    share: float  # % of the total revenue


class RevOwn(RevFigures):
    share: float  # % of the total revenue


class SalesModes(BaseModel):
    live: int
    test: int


class RevDay(BaseModel):
    day: date
    revenue: float
    cost: float
    profit: float
    future: bool


class RevWallet(BaseModel):
    """Subscriber token wallets this month (Partners > Tokens)."""

    enabled: bool
    name: str
    symbol: str
    currency: str
    top_ups: int
    top_up_money: float
    top_up_tokens: float
    bonus_tokens: float
    purchases: int
    spent_tokens: float
    spent_money: float
    outstanding_tokens: float
    outstanding_money: float
    wallets: int  # wallets holding tokens now


class CurrentRevenueOut(BaseModel):
    period: str
    currency: str
    other_currencies: list[str]
    is_platform: bool
    days_in_month: int
    days_elapsed: int
    total: RevTotal
    series: list[RevDay]
    accounts: list[RevAccount]
    # The caller's own subscribers (its shop, and SIMs its resellers sell): revenue = their shop
    # payments this month, cost = their usage at the rates from above.
    own: RevOwn
    sales_mode: Literal["live", "test"]  # which shop payments are counted
    sales_modes: SalesModes  # paid orders this month per mode
    unmatched: RevFigures  # platform only: CDR lines no plan or SIM holder matched
    # Top-ups bought by the caller's subscribers, plans paid from their wallets, unspent tokens.
    wallet: RevWallet | None = None


@router.get("/current-revenue", response_model=CurrentRevenueOut)
def current_revenue(
    db: DbDep,
    ctx: ViewCtx,
    period: str | None = Query(None, pattern=PERIOD),
    mode: Literal["live", "test"] | None = None,
) -> CurrentRevenueOut:
    """Financials > Current revenue: this month's revenue, cost and profit so far
    (services/current_revenue.py). Each account straight below: its usage (CDR) at the rates the
    caller gave it, cost at the rates from above (supplier rate cards for the platform). The
    caller's own subscribers: their shop payments (live or test), cost = their usage."""
    out = cr.summary(db, _me(db, ctx), period or cr.this_month(), mode=mode)
    return CurrentRevenueOut.model_validate(out)
