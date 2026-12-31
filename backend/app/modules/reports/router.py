"""Financial reports (Reports > Financial reports), built from paid shop orders.

Every report takes the same filters: a date range (paid on, UTC, both days included), live or
test payments, a currency (orders in other currencies are counted separately), and optionally
one account's branch. Each one can be downloaded as CSV (`format=csv`).

Figures are the caller's own sales only (see app/services/finance.py): for an order sold in its
own shop, what the customer paid; for an order sold further down, the price it billed the account
straight below it (the platform: what the partner pays at its rate card). Its cost is what it pays
the account above (the platform: the supplier's rate). What a partner charges its customers, or
the accounts under it, is that partner's revenue and shows only in its own reports.

Permission `reports.view` (module Reports and analytics).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.deps import DbDep, SessionContext, require
from app.models import AccountTransaction, Tenant, TenantType
from app.models.base import utcnow
from app.services import account_transactions as txs
from app.services import finance as fin
from app.services import tokens
from app.services.media import media_url

router = APIRouter(prefix="/reports", tags=["reports"])

ViewCtx = Annotated[SessionContext, Depends(require("reports.view"))]
Mode = Literal["live", "test", "all"]
Interval = Literal["day", "week", "month"]
Format = Literal["json", "csv"]
MAX_DAYS = 3 * 366
MAX_ROWS = 1000


# ---------------------------------------------------------------- shapes


class ReportAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    depth: int
    parent_id: uuid.UUID | None
    logo_url: str | None


class ReportsMeta(BaseModel):
    is_platform: bool
    viewer_id: uuid.UUID
    viewer_name: str
    # Who the caller buys from: "suppliers" for the platform, else the account above's name.
    buys_from: str
    accounts: list[ReportAccount]
    today: date


class ReportHead(BaseModel):
    start: date
    end: date
    mode: str
    currency: str | None
    currencies: list[str]
    hidden_test: int  # sold orders left out because they were in the other mode
    interval: str
    is_platform: bool
    buys_from: str
    account_name: str | None


class ReportTotals(BaseModel):
    orders: int
    gross: float | None
    discounts: float | None
    sales: float | None
    refunds: int
    refunded: float | None
    revenue: float | None
    cost: float | None
    profit: float | None
    margin: float | None
    own_orders: int
    own_gross: float | None
    own_discounts: float | None
    own_sales: float | None
    resale: float | None
    avg_order: float | None
    missing: int
    estimated: int
    under_cost: int
    under_cost_loss: float | None
    promo_esims: int = 0  # given to brands (Promo eSIMs): no revenue
    promo_cost: float | None = None  # their part of `cost`


class ReportPeriod(BaseModel):
    period: date
    orders: int
    sales: float | None
    revenue: float | None
    cost: float | None
    profit: float | None
    gross: float | None
    discounts: float | None
    refunded: float | None


class ReportGroupRow(BaseModel):
    key: str
    label: str
    sub: str | None = None
    orders: int
    refunds: int
    sales: float | None
    discounts: float | None
    revenue: float | None
    cost: float | None
    profit: float | None
    margin: float | None
    share: float | None  # of the viewer's profit
    avg_price: float | None


class ReportAccountRow(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    depth: int
    parent_name: str | None
    logo_url: str | None
    orders: int  # sold in its branch
    refunds: int
    revenue: float | None  # what you billed it
    cost: float | None  # what you paid for those
    profit: float | None
    margin: float | None
    share: float | None
    last_sale: datetime | None


class ReportWalletTotals(BaseModel):
    """A shop's subscriber token wallets in the period (Partners > Tokens)."""

    name: str
    symbol: str
    currency: str
    enabled: bool
    top_ups: int  # token purchases paid
    top_up_money: float  # what customers paid for tokens (cash in, owed until spent)
    top_up_tokens: float
    bonus_tokens: float
    purchases: int  # plans paid from wallets (all or part)
    spent_tokens: float
    spent_money: float  # the part of those plans' prices the tokens covered
    refunded_tokens: float
    outstanding_tokens: float  # held by customers now
    outstanding_money: float
    wallets: int  # wallets holding tokens now


class ReportWalletPeriod(BaseModel):
    period: date
    top_ups: int
    top_up_money: float
    spent_money: float


class ReportTopUpRow(BaseModel):
    id: str
    number: str
    status: str
    mode: str
    email: str | None
    customer_id: str
    tokens: float
    bonus: float
    amount: float
    currency: str
    created_at: datetime
    paid_at: datetime | None


class ReportWallet(BaseModel):
    head: ReportHead
    account_name: str
    wallet: ReportWalletTotals | None  # None: this shop never set tokens up
    series: list[ReportWalletPeriod]
    rows: list[ReportTopUpRow]
    total_rows: int


class ReportOverview(BaseModel):
    head: ReportHead
    totals: ReportTotals
    previous: ReportTotals
    previous_start: date
    previous_end: date
    series: list[ReportPeriod]
    top_products: list[ReportGroupRow]
    top_accounts: list[ReportAccountRow]
    # None when transactions don't count here (test payments, or one account's branch).
    booked: ReportBooked | None = None
    # The shop's token wallets (the chosen account's, else yours): None without tokens.
    wallet: ReportWalletTotals | None = None


class ReportSaleRow(BaseModel):
    id: str
    number: str
    paid_at: datetime
    status: str
    mode: str
    own: bool  # sold in your own shop (else: billed to the account below you)
    account_id: uuid.UUID | None  # who you sold to: the account below you (None: your shop)
    account_name: str
    plan_name: str
    data_label: str | None
    validity_days: int | None
    catalogue_name: str | None
    country: str | None
    country_name: str | None
    supplier_name: str | None
    promo_code: str | None
    price: float | None
    discount: float | None
    total: float | None
    revenue: float | None
    cost: float | None
    profit: float | None
    margin: float | None
    shop_loss: bool  # your shop sold it for less than you pay for it
    estimated: bool
    missing: bool
    problem: str | None
    # Your shop's sales only: card, tokens (the customer's token wallet) or split (wallet +
    # card), with the tokens used and the money they covered.
    paid_with: str = "card"
    tokens: float | None = None
    wallet_amount: float | None = None


class ReportSales(BaseModel):
    head: ReportHead
    totals: ReportTotals
    rows: list[ReportSaleRow]
    total_rows: int


class ReportPnlLine(BaseModel):
    key: str
    kind: Literal["money", "count", "pct"]
    values: list[float | None]
    total: float | None
    label: str | None = None  # a category line (Accounts > Transactions): its category's name
    sub: bool = False  # a category line under Other income or Expenses


class ReportBooked(BaseModel):
    """Expenses and extra income booked in Accounts > Transactions, in the report's currency."""

    count: int
    other_income: float | None
    expenses: float | None
    net_profit: float | None  # gross profit + other income - expenses
    net_margin: float | None  # of total revenue and other income
    previous_net_profit: float | None = None


class ReportPnl(BaseModel):
    head: ReportHead
    periods: list[date]
    lines: list[ReportPnlLine]


class ReportSource(BaseModel):
    key: str  # "shop" (your own shop) or the id of an account straight below you
    name: str
    type: str | None
    orders: int
    revenue: float | None
    cost: float | None
    profit: float | None
    margin: float | None
    share: float | None  # of your profit
    revenues: list[float | None]  # per period
    profits: list[float | None]


class ReportConsolidated(BaseModel):
    head: ReportHead
    totals: ReportTotals
    sources: list[ReportSource]
    periods: list[ReportPeriod]


class ReportGroups(BaseModel):
    head: ReportHead
    by: str
    totals: ReportTotals
    rows: list[ReportGroupRow]


class ReportAccounts(BaseModel):
    head: ReportHead
    totals: ReportTotals
    rows: list[ReportAccountRow]


# ---------------------------------------------------------------- filters


def _buys_from(db: Session, viewer: Tenant) -> str:
    if viewer.type is TenantType.PLATFORM:
        return "suppliers"
    parent = db.get(Tenant, viewer.parent_id) if viewer.parent_id else None
    return parent.name if parent is not None else ""


class Filters:
    def __init__(
        self,
        start: Annotated[date | None, Query()] = None,
        end: Annotated[date | None, Query()] = None,
        mode: Annotated[Mode, Query()] = "live",
        currency: Annotated[str | None, Query(max_length=3)] = None,
        account: Annotated[uuid.UUID | None, Query()] = None,
        interval: Annotated[Interval | None, Query()] = None,
        format: Annotated[Format, Query()] = "json",
    ) -> None:
        today = utcnow().date()
        self.end = min(end or today, today + timedelta(days=1))
        self.start = start or self.end - timedelta(days=29)
        if self.start > self.end:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                ["The start date is after the end date."])  # fmt: skip
        if (self.end - self.start).days > MAX_DAYS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                ["Pick a period of three years or less."])  # fmt: skip
        self.mode = mode
        self.currency = currency.upper() if currency else None
        self.account = account
        self.interval = interval
        self.format = format


FiltersDep = Annotated[Filters, Depends()]


class Ctx:
    """A report's scope, its lines and its header."""

    def __init__(self, db: Session, ctx: SessionContext, f: Filters) -> None:
        viewer = db.get(Tenant, ctx.user.tenant_id)
        assert viewer is not None
        tenants, depth = fin.scope_tenants(db, viewer.id)
        if f.account is not None and f.account not in tenants:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        fin.cost_missing(db, list(tenants))
        self.db = db
        self.f = f
        self.scope = fin.Scope(viewer=viewer, tenants=tenants, depth=depth, start=f.start,
                               end=f.end, mode=f.mode, currency=f.currency,
                               account=f.account if f.account != viewer.id else None)  # fmt: skip
        self.lines, self.currencies, self.hidden = fin.load(db, self.scope)
        self.interval = fin.interval_for(f.start, f.end, f.interval)
        self.buys_from = _buys_from(db, viewer)
        self.booked_on = self.scope.account is None and f.mode != "test"
        self.booked = self._booked(f.start, f.end) if self.booked_on else []

    def _booked(self, start: date, end: date) -> list[AccountTransaction]:
        """The caller's own transactions (Accounts > Transactions) in the report's currency. Their
        currencies join the currency picker; with no sales at all they choose the currency."""
        s = self.scope
        rows = txs.in_period(self.db, s.viewer.id, start, end)
        found = sorted({r.currency for r in rows},
                       key=lambda c: (-sum(1 for r in rows if r.currency == c), c))  # fmt: skip
        for cur in found:
            if cur not in self.currencies:
                self.currencies.append(cur)
        if self.f.currency and self.f.currency != s.currency and self.f.currency in found:
            s.currency = self.f.currency  # asked for a currency only transactions are in
            self.lines = []
        elif s.currency is None and found:
            s.currency = found[0]
        return [r for r in rows if r.currency == s.currency]

    def head(self) -> ReportHead:
        s = self.scope
        acc = s.tenants.get(s.account) if s.account else None
        return ReportHead(start=s.start, end=s.end, mode=s.mode, currency=s.currency,
                    currencies=self.currencies, hidden_test=self.hidden, interval=self.interval,
                    is_platform=s.is_platform, buys_from=self.buys_from,
                    account_name=acc.name if acc else None)  # fmt: skip

    def csv(self, name: str, header: list[str], rows: list[list[Any]]) -> Response:
        s = self.scope
        fname = f"{name}-{s.start.isoformat()}-to-{s.end.isoformat()}"
        if s.currency:
            fname += f"-{s.currency}"
        return Response(
            fin.to_csv(header, rows),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{fname}.csv"'},
        )


def _ctx(db: Session, ctx: SessionContext, f: Filters) -> Ctx:
    return Ctx(db, ctx, f)


def _totals(t: fin.Totals) -> ReportTotals:
    return ReportTotals(**t.out())


def _period(d: date, t: fin.Totals) -> ReportPeriod:
    o = t.out()
    return ReportPeriod(period=d, orders=t.orders, sales=o["sales"], revenue=o["revenue"],
                     cost=o["cost"], profit=o["profit"], gross=o["gross"],
                     discounts=o["discounts"], refunded=o["refunded"])  # fmt: skip


def _m(v: Decimal | None) -> float | None:
    return fin.money(v)


# ---------------------------------------------------------------- groups (products)

GroupBy = Literal["plan", "catalogue", "country", "supplier", "account"]


def _groups(c: Ctx, by: str) -> tuple[list[ReportGroupRow], fin.Totals]:
    db = c.db
    lines = c.lines
    total = fin.totals(lines)
    cats = fin.catalogue_names(db, {ln.order.catalogue_id for ln in lines})

    def key(ln: fin.Line) -> str:
        o = ln.order
        if by == "plan":
            return f"{o.catalogue_id}:{o.bundle_id}"
        if by == "catalogue":
            return o.catalogue_id
        if by == "country":
            return o.country_iso2 or ""
        if by == "supplier":
            return o.supplier_id or ""
        return str(ln.source) if ln.source else "shop"

    grouped = fin.group(lines, key)
    sample: dict[str, fin.Line] = {}
    for ln in lines:
        sample.setdefault(key(ln), ln)
    countries = fin.country_names(db, set(grouped)) if by == "country" else {}
    sups = fin.supplier_names(db, set(grouped)) if by == "supplier" else {}
    rows: list[ReportGroupRow] = []
    for k, t in grouped.items():
        ln = sample[k]
        o = ln.order
        sub: str | None = None
        if by == "plan":
            label = o.plan_name
            bits = [cats.get(o.catalogue_id), o.data_label,
                    f"{o.validity_days} d" if o.validity_days else None]  # fmt: skip
            sub = " · ".join(b for b in bits if b) or None
        elif by == "catalogue":
            label = cats.get(k) or "(deleted catalogue)"
        elif by == "country":
            label = countries.get(k) or k or "(not given)"
            sub = k or None
        elif by == "supplier":
            label = sups.get(k) or k or "(none)"
        elif ln.source is None:
            label = "Your shop"
        else:
            acc = c.scope.tenants.get(ln.source)
            label = acc.name if acc else str(ln.source)
            sub = acc.type.value if acc else None
        out = t.out()
        rows.append(ReportGroupRow(
            key=k, label=label, sub=sub, orders=t.orders, refunds=t.refunds, sales=out["sales"],
            discounts=out["discounts"], revenue=out["revenue"], cost=out["cost"],
            profit=out["profit"], margin=out["margin"], share=fin.pct(t.profit, total.profit),
            avg_price=out["avg_order"],
        ))  # fmt: skip
    rows.sort(key=lambda r: (-(r.profit or 0), -(r.sales or 0), r.label))
    return rows, total


GROUP_CSV = ["Name", "Detail", "Orders", "Refunds", "Your sales", "Shop discounts",
             "Your revenue", "Your cost", "Your profit", "Margin %", "Share of profit %",
             "Average price"]  # fmt: skip


def _group_csv(rows: list[ReportGroupRow]) -> list[list[Any]]:
    return [[r.label, r.sub, r.orders, r.refunds, r.sales, r.discounts, r.revenue, r.cost,
             r.profit, r.margin, r.share, r.avg_price] for r in rows]  # fmt: skip


# ---------------------------------------------------------------- accounts (partners)


def _accounts(c: Ctx) -> tuple[list[ReportAccountRow], fin.Totals]:
    """The accounts straight below the viewer: what it billed each one (for every order sold in
    its branch), what that cost the viewer and its profit. Never what they charged further down."""
    s = c.scope
    per: dict[uuid.UUID, fin.Totals] = {}
    last: dict[uuid.UUID, datetime] = {}
    for ln in c.lines:
        if ln.source is None:
            continue
        per.setdefault(ln.source, fin.Totals()).add(ln)
        paid = ln.order.paid_at
        if paid and (ln.source not in last or paid > last[ln.source]):
            last[ln.source] = paid
    total = fin.totals(c.lines)
    rows: list[ReportAccountRow] = []
    for tid, t in s.tenants.items():
        if s.depth.get(tid) != 1 or t.type is TenantType.PLATFORM:
            continue
        if s.account is not None and tid not in per:
            continue
        b = per.get(tid, fin.Totals())
        rows.append(ReportAccountRow(
            id=tid, name=t.name, type=t.type.value, depth=1, parent_name=None,
            logo_url=media_url(t.logo_file), orders=b.orders, refunds=b.refunds,
            revenue=_m(b.revenue), cost=_m(b.cost), profit=_m(b.profit),
            margin=fin.pct(b.profit, b.revenue), share=fin.pct(b.profit, total.profit),
            last_sale=last.get(tid),
        ))  # fmt: skip
    rows.sort(key=lambda r: (-(r.revenue or 0), r.name.lower()))
    return rows, total


# ---------------------------------------------------------------- endpoints


@router.get("/meta", response_model=ReportsMeta)
def meta(db: DbDep, ctx: ViewCtx) -> ReportsMeta:
    viewer = db.get(Tenant, ctx.user.tenant_id)
    assert viewer is not None
    tenants, depth = fin.scope_tenants(db, viewer.id)
    accounts = [
        ReportAccount(id=t.id, name=t.name, type=t.type.value, depth=depth.get(t.id, 0),
                      parent_id=t.parent_id, logo_url=media_url(t.logo_file))
        for t in tenants.values() if t.id != viewer.id and t.type is not TenantType.PLATFORM
    ]  # fmt: skip
    # Tree order: each account followed by the ones below it.
    kids: dict[uuid.UUID | None, list[ReportAccount]] = {}
    shown = {a.id for a in accounts}
    for a in accounts:
        # A user limited to a partner further down sees it straight under their own account.
        kids.setdefault(a.parent_id if a.parent_id in shown else viewer.id, []).append(a)
    ordered: list[ReportAccount] = []

    def walk(pid: uuid.UUID | None) -> None:
        for a in sorted(kids.get(pid, []), key=lambda x: x.name.lower()):
            ordered.append(a)
            walk(a.id)

    walk(viewer.id)
    return ReportsMeta(is_platform=viewer.type is TenantType.PLATFORM, viewer_id=viewer.id,
                       viewer_name=viewer.name, buys_from=_buys_from(db, viewer),
                       accounts=ordered, today=utcnow().date())  # fmt: skip


@router.get("/overview", response_model=ReportOverview)
def overview(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportOverview:
    """Headline figures against the period before, a trend, and the top plans and accounts."""
    c = _ctx(db, ctx, f)
    days = (f.end - f.start).days + 1
    p_start, p_end = f.start - timedelta(days=days), f.start - timedelta(days=1)
    prev = fin.Scope(viewer=c.scope.viewer, tenants=c.scope.tenants, depth=c.scope.depth,
                     start=p_start, end=p_end, mode=f.mode, currency=c.scope.currency,
                     account=c.scope.account)  # fmt: skip
    prev_lines, _, _ = fin.load(db, prev)
    if prev.currency != c.scope.currency:
        prev_lines = []
    products, _ = _groups(c, "plan")
    accounts, _ = _accounts(c)
    top = [a for a in accounts if a.orders]
    booked: ReportBooked | None = None
    if c.booked_on:
        now_t = fin.totals(c.lines)
        b = txs.booked(c.booked)
        prev_b = txs.booked([r for r in txs.in_period(db, c.scope.viewer.id, p_start, p_end)
                             if r.currency == c.scope.currency])  # fmt: skip
        net = now_t.profit + b.net
        booked = ReportBooked(
            count=b.count, other_income=_m(b.income), expenses=_m(b.expenses), net_profit=_m(net),
            net_margin=fin.pct(net, now_t.revenue + b.income),
            previous_net_profit=_m(fin.totals(prev_lines).profit + prev_b.net),
        )  # fmt: skip
    return ReportOverview(
        head=c.head(), totals=_totals(fin.totals(c.lines)),
        previous=_totals(fin.totals(prev_lines)),
        previous_start=p_start, previous_end=p_end,
        series=[_period(d, t) for d, t in fin.by_period(c.lines, c.scope, c.interval)],
        top_products=products[:5],
        top_accounts=sorted(top, key=lambda a: -(a.profit or 0))[:5],
        booked=booked, wallet=_wallet_totals(c),
    )  # fmt: skip


SALES_CSV = ["Paid at (UTC)", "Order", "Status", "Mode", "Sold to", "Plan", "Data", "Days",
             "Catalogue", "Country", "Supplier", "Promo code", "List price", "Discount",
             "Your sale", "Your cost", "Your profit", "Margin %", "Estimated",
             "Note", "Paid with", "Tokens used", "Paid from wallet"]  # fmt: skip
PAID_WITH = {"card": "Card", "tokens": "Wallet", "split": "Wallet + card",
             "wallet": "Prepaid wallet", "partner": "Paid to the partner",
             "promo": "Promotion (no revenue)"}  # fmt: skip


def _paid_with(o: Any, own: bool) -> dict[str, Any]:
    if not own:
        return {}
    how = tokens.paid_with(o)
    if how == "card":
        return {}
    return {"paid_with": how, "tokens": float(o.tokens) if o.tokens is not None else None,
            "wallet_amount": _m(o.total if how == "tokens" else o.wallet_amount)}  # fmt: skip


@router.get("/sales", response_model=ReportSales)
def sales(
    db: DbDep, ctx: ViewCtx, f: FiltersDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> ReportSales | Response:  # fmt: skip
    """Every paid (and refunded) order in the period, newest first."""
    c = _ctx(db, ctx, f)
    lines = list(reversed(c.lines))
    if q:
        needle = q.strip().lower()
        lines = [ln for ln in lines if needle in ln.order.number.lower()
                 or needle in ln.order.plan_name.lower()
                 or (ln.viewer_is_seller and (needle in ln.order.email.lower()
                     or needle in (ln.order.promo_code or "").lower()))]  # fmt: skip
    cats = fin.catalogue_names(db, {ln.order.catalogue_id for ln in lines})
    countries = fin.country_names(db, {ln.order.country_iso2 or "" for ln in lines})
    sups = fin.supplier_names(db, {ln.order.supplier_id or "" for ln in lines})
    rows: list[ReportSaleRow] = []
    for ln in lines if f.format == "csv" else lines[:MAX_ROWS]:
        o = ln.order
        acc = c.scope.tenants.get(ln.source) if ln.source else None
        own = ln.viewer_is_seller
        assert o.paid_at is not None
        rows.append(ReportSaleRow(
            id=o.id, number=o.number, paid_at=o.paid_at, status=o.status, mode=o.mode, own=own,
            account_id=ln.source, account_name=acc.name if acc else "Your shop",
            plan_name=o.plan_name,
            data_label=o.data_label, validity_days=o.validity_days,
            catalogue_name=cats.get(o.catalogue_id), country=o.country_iso2,
            country_name=countries.get(o.country_iso2 or ""),
            supplier_name=sups.get(o.supplier_id or ""), promo_code=o.promo_code if own else None,
            price=_m(ln.price), discount=_m(ln.discount), total=_m(ln.total),
            revenue=_m(ln.revenue), cost=_m(ln.cost), profit=_m(ln.profit),
            margin=fin.pct(ln.profit, ln.revenue),
            shop_loss=own and not ln.promo and ln.profit is not None and ln.profit < 0,
            estimated=ln.estimated, missing=ln.missing, problem=o.cost_problem,
            **_paid_with(o, own),
        ))  # fmt: skip
    if f.format == "csv":
        return c.csv("sales", SALES_CSV, [[
            r.paid_at.strftime("%Y-%m-%d %H:%M"), r.number, r.status, r.mode, r.account_name,
            r.plan_name, r.data_label, r.validity_days, r.catalogue_name,
            r.country_name or r.country, r.supplier_name, r.promo_code, r.price, r.discount,
            r.total, r.cost, r.profit, r.margin, "yes" if r.estimated else "", r.problem,
            PAID_WITH[r.paid_with], r.tokens, r.wallet_amount,
        ] for r in rows])  # fmt: skip
    return ReportSales(head=c.head(), totals=_totals(fin.totals(lines)), rows=rows,
                    total_rows=len(lines))  # fmt: skip


# P&L lines, in order. "own_*" only for accounts with a shop; "resale" only with accounts below.
PNL_KEYS: tuple[tuple[str, str, str], ...] = (
    ("own_gross", "money", "Shop sales at list price"),
    ("own_discounts", "money", "Less promotion discounts"),
    ("own_sales", "money", "Net shop sales"),
    ("resale", "money", "Sales to partners below you"),
    ("revenue", "money", "Total revenue"),
    ("cost", "money", "Cost of sales"),
    ("promo_cost", "money", "Of which promotional eSIMs (no revenue)"),
    ("profit", "money", "Gross profit"),
    ("margin", "pct", "Gross margin %"),
    ("orders", "count", "Orders"),
    ("promo_esims", "count", "Promotional eSIMs activated"),
    ("refunds", "count", "Refunded orders"),
    ("refunded", "money", "Refunded sales"),
)


# Below the gross profit: what was booked in Accounts > Transactions, and the net profit.
BOOKED_KEYS: tuple[tuple[str, str, str], ...] = (
    ("other_income", "money", "Other income"),
    ("expenses", "money", "Expenses"),
    ("net_profit", "money", "Net profit"),
    ("net_margin", "pct", "Net margin %"),
)


def _booked_lines(c: Ctx, periods: list[tuple[date, fin.Totals]], interval: str
                  ) -> list[ReportPnlLine]:  # fmt: skip
    """Other income and expenses per period (with a line per category under each), then the net
    profit: gross profit + other income - expenses."""
    index = {d: i for i, (d, _) in enumerate(periods)}
    per = [txs.Booked() for _ in periods]
    for r in c.booked:
        i = index.get(fin.bucket(r.booked_on, interval))
        if i is not None:
            per[i].add(r)
    whole = txs.booked(c.booked)
    gross = [t.profit for _, t in periods]
    revenue = [t.revenue for _, t in periods]
    all_t = fin.totals(c.lines)

    def line(key: str, kind: str, values: list[float | None], total: float | None,
             label: str | None = None) -> ReportPnlLine:  # fmt: skip
        return ReportPnlLine(key=key, kind=kind, values=values, total=total,
                             label=label, sub=label is not None)  # fmt: skip

    def subs(kind: str, attr: str) -> list[ReportPnlLine]:
        names = sorted(getattr(whole, attr), key=lambda n: -getattr(whole, attr)[n])
        return [line(f"{kind}:{n}", "money", [_m(getattr(p, attr).get(n, fin.ZERO)) for p in per],
                     _m(getattr(whole, attr)[n]), label=n) for n in names]  # fmt: skip

    nets = [g + p.net for g, p in zip(gross, per, strict=True)]
    return [
        line("other_income", "money", [_m(p.income) for p in per], _m(whole.income)),
        *subs("income", "income_by"),
        line("expenses", "money", [_m(p.expenses) for p in per], _m(whole.expenses)),
        *subs("expense", "expenses_by"),
        line("net_profit", "money", [_m(n) for n in nets], _m(all_t.profit + whole.net)),
        line("net_margin", "pct",
             [fin.pct(n, r + p.income) for n, r, p in zip(nets, revenue, per, strict=True)],
             fin.pct(all_t.profit + whole.net, all_t.revenue + whole.income)),
    ]  # fmt: skip


@router.get("/pnl", response_model=ReportPnl)
def pnl(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportPnl | Response:
    """Profit and loss statement per period: revenue, cost of sales and gross profit."""
    c = _ctx(db, ctx, f)
    interval = fin.interval_for(f.start, f.end, f.interval or "month")
    c.interval = interval
    periods = fin.by_period(c.lines, c.scope, interval)
    total = fin.totals(c.lines).out()
    outs = [t.out() for _, t in periods]
    has_shop = any(ln.viewer_is_seller for ln in c.lines) or not c.scope.is_platform
    has_below = len(c.scope.tenants) > 1
    lines: list[ReportPnlLine] = []
    for key, kind, _ in PNL_KEYS:
        if key.startswith("own_") and not has_shop:
            continue
        if key == "resale" and not has_below:
            continue
        if key.startswith("promo_") and not total["promo_esims"]:
            continue
        lines.append(ReportPnlLine(key=key, kind=kind,
                             values=[o[key] for o in outs], total=total[key]))  # fmt: skip
        if key == "margin" and c.booked_on:
            lines += _booked_lines(c, periods, interval)
    if f.format == "csv":
        label = dict((k, lbl) for k, _, lbl in PNL_KEYS + BOOKED_KEYS)
        cost_label = "Cost of sales (supplier rates)" if c.scope.is_platform else \
            f"Cost of sales (paid to {c.buys_from})"  # fmt: skip

        def name(ln: ReportPnlLine) -> str:
            if ln.sub:
                return f"  {ln.label}"
            return cost_label if ln.key == "cost" else label[ln.key]

        return c.csv("profit-and-loss", ["Line", *[d.isoformat() for d, _ in periods], "Total"], [
            [name(ln), *ln.values, ln.total] for ln in lines
        ])  # fmt: skip
    return ReportPnl(head=c.head(), periods=[d for d, _ in periods], lines=lines)


@router.get("/consolidated", response_model=ReportConsolidated)
def consolidated(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportConsolidated | Response:
    """Your sales, costs and profit put together by where they came from (your own shop and each
    account straight below you), per period."""
    c = _ctx(db, ctx, f)
    s = c.scope
    t = fin.totals(c.lines)
    periods = fin.by_period(c.lines, s, c.interval)
    index = {d: i for i, (d, _) in enumerate(periods)}
    by: dict[str, list[fin.Line]] = {}
    for ln in c.lines:
        by.setdefault(str(ln.source) if ln.source else "shop", []).append(ln)
    sources: list[ReportSource] = []
    for key, lines in by.items():
        st = fin.totals(lines)
        per = [fin.Totals() for _ in periods]
        for ln in lines:
            assert ln.order.paid_at is not None
            i = index.get(fin.bucket(ln.order.paid_at.date(), c.interval))
            if i is not None:
                per[i].add(ln)
        acc = s.tenants.get(uuid.UUID(key)) if key != "shop" else None
        sources.append(ReportSource(
            key=key, name=acc.name if acc else "Your shop", type=acc.type.value if acc else None,
            orders=st.orders, revenue=_m(st.revenue), cost=_m(st.cost), profit=_m(st.profit),
            margin=fin.pct(st.profit, st.revenue), share=fin.pct(st.profit, t.profit),
            revenues=[_m(p.revenue) for p in per], profits=[_m(p.profit) for p in per],
        ))  # fmt: skip
    sources.sort(key=lambda r: (r.key != "shop", -(r.revenue or 0), r.name.lower()))
    out = [_period(d, x) for d, x in periods]
    if f.format == "csv":
        cost_label = "Supplier costs" if s.is_platform else f"Paid to {c.buys_from}"
        rows: list[list[Any]] = []
        for src in sources:
            rows += [[src.name, "Sales", *src.revenues, src.revenue],
                     [src.name, "Profit", *src.profits, src.profit]]  # fmt: skip
        rows += [["Total", "Sales", *[p.revenue for p in out], _m(t.revenue)],
                 ["Total", cost_label, *[p.cost for p in out], _m(t.cost)],
                 ["Total", "Profit", *[p.profit for p in out], _m(t.profit)]]  # fmt: skip
        return c.csv("consolidated", ["Source", "Line", *[p.period.isoformat() for p in out],
                                      "Total"], rows)  # fmt: skip
    return ReportConsolidated(head=c.head(), totals=_totals(t), sources=sources, periods=out)


@router.get("/products", response_model=ReportGroups)
def products(db: DbDep, ctx: ViewCtx, f: FiltersDep,
             by: Annotated[GroupBy, Query()] = "plan") -> ReportGroups | Response:  # fmt: skip
    """How each plan (or catalogue, country, supplier, selling account) sells and earns."""
    c = _ctx(db, ctx, f)
    rows, total = _groups(c, by)
    if f.format == "csv":
        return c.csv(f"products-by-{by}", GROUP_CSV, _group_csv(rows))
    return ReportGroups(head=c.head(), by=by, totals=_totals(total), rows=rows)


ACCOUNT_CSV = ["Account", "Type", "Orders", "Refunds", "You billed", "Your cost", "Your profit",
               "Your margin %", "Share of your profit %", "Last sale (UTC)"]  # fmt: skip


@router.get("/partners", response_model=ReportAccounts)
def partners(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportAccounts | Response:
    """The accounts straight below the caller: what it billed each one, its cost and profit."""
    c = _ctx(db, ctx, f)
    rows, total = _accounts(c)
    if f.format == "csv":
        return c.csv("partners", ACCOUNT_CSV, [[
            r.name, r.type, r.orders, r.refunds, r.revenue, r.cost, r.profit, r.margin, r.share,
            r.last_sale.strftime("%Y-%m-%d %H:%M") if r.last_sale else None,
        ] for r in rows])  # fmt: skip
    return ReportAccounts(head=c.head(), totals=_totals(total), rows=rows)


# ---------------------------------------------------------------- token wallets

TOP_UP_CSV = ["Created (UTC)", "Paid at (UTC)", "Top-up", "Status", "Mode", "Customer",
              "Tokens", "Bonus tokens", "Paid", "Currency"]  # fmt: skip


def _wallet_tenant(c: Ctx) -> Tenant:
    """Whose shop the token figures are for: the chosen account's, else the viewer's."""
    s = c.scope
    t = s.tenants.get(s.account) if s.account else None
    return t or s.viewer


def _wallet_totals(c: Ctx) -> ReportWalletTotals | None:
    t = _wallet_tenant(c)
    ts = tokens.settings_of(c.db, t.id)
    if ts is None:
        return None
    lo, hi = c.scope.window()
    mode = None if c.scope.mode == "all" else c.scope.mode
    s = tokens.summary(c.db, t.id, lo, hi, mode=mode)
    return ReportWalletTotals(
        name=ts.name, symbol=ts.symbol, currency=ts.currency, enabled=bool(ts.enabled),
        top_ups=s.top_ups, top_up_money=float(s.top_up_money),
        top_up_tokens=float(s.topped_up_tokens), bonus_tokens=float(s.bonus_tokens),
        purchases=s.purchases, spent_tokens=float(s.spent_tokens),
        spent_money=float(s.spent_money), refunded_tokens=float(s.refunded_tokens),
        outstanding_tokens=float(s.outstanding),
        outstanding_money=float(tokens.to_money(ts, s.outstanding)), wallets=s.with_balance,
    )  # fmt: skip


@router.get("/wallet", response_model=ReportWallet)
def wallet(
    db: DbDep, ctx: ViewCtx, f: FiltersDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> ReportWallet | Response:  # fmt: skip
    """Token purchases (top-ups) in the shop's subscriber wallets: totals for the period, money
    in and tokens spent per period, and every top-up paid or refunded, newest first."""
    c = _ctx(db, ctx, f)
    t = _wallet_tenant(c)
    lo, hi = c.scope.window()
    mode = None if f.mode == "all" else f.mode
    items = tokens.top_ups_in(db, t.id, lo, hi, mode=mode, q=q)
    if f.format == "csv":
        return c.csv("token-top-ups", TOP_UP_CSV, [[
            tu.created_at.strftime("%Y-%m-%d %H:%M"),
            tu.paid_at.strftime("%Y-%m-%d %H:%M") if tu.paid_at else None, tu.number,
            tu.status, tu.mode, email, tu.tokens, tu.bonus, tu.amount, tu.currency,
        ] for tu, email in items])  # fmt: skip
    per = {d: ReportWalletPeriod(period=d, top_ups=0, top_up_money=0, spent_money=0)
           for d in fin.buckets(f.start, f.end, c.interval)}  # fmt: skip
    for kind, at, n, amount in tokens.money_moves(db, t.id, lo, hi, mode=mode):
        p = per.get(fin.bucket(at.date(), c.interval))
        if p is None:
            continue
        if kind == "top_up":
            p.top_ups += n
            p.top_up_money = round(p.top_up_money + float(amount), 2)
        else:
            p.spent_money = round(p.spent_money + float(amount), 2)
    rows = [ReportTopUpRow(
        id=tu.id, number=tu.number, status=tu.status, mode=tu.mode, email=email,
        customer_id=tu.customer_id, tokens=float(tu.tokens), bonus=float(tu.bonus),
        amount=float(tu.amount), currency=tu.currency, created_at=tu.created_at,
        paid_at=tu.paid_at,
    ) for tu, email in items[:MAX_ROWS]]  # fmt: skip
    return ReportWallet(head=c.head(), account_name=t.name, wallet=_wallet_totals(c),
                        series=list(per.values()), rows=rows, total_rows=len(items))  # fmt: skip
