"""Financial reports (Reports > Financial reports), built from paid shop orders.

Every report takes the same filters: a date range (paid on, UTC, both days included), live or
test payments, a currency (orders in other currencies are counted separately), and optionally
one account's branch. Each one can be downloaded as CSV (`format=csv`).

Figures are from the caller's own side (see app/services/finance.py): the platform sees its
revenue from partners, its supplier costs and its profit, plus everything below; a partner sees
what its shop and the accounts below it sold, with what it pays the account above as its cost.
Nobody sees the figures of the accounts above them.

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
from app.models import Tenant, TenantType
from app.models.base import utcnow
from app.services import finance as fin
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
    below: float | None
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


class ReportPeriod(BaseModel):
    period: date
    orders: int
    sales: float | None
    revenue: float | None
    cost: float | None
    profit: float | None
    below: float | None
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
    own_orders: int
    own_sales: float | None
    branch_orders: int
    branch_sales: float | None
    its_profit: float | None
    your_revenue: float | None
    your_profit: float | None
    margin: float | None
    share: float | None
    last_sale: datetime | None


class ReportOverview(BaseModel):
    head: ReportHead
    totals: ReportTotals
    previous: ReportTotals
    previous_start: date
    previous_end: date
    series: list[ReportPeriod]
    top_products: list[ReportGroupRow]
    top_accounts: list[ReportAccountRow]


class ReportSaleRow(BaseModel):
    id: str
    number: str
    paid_at: datetime
    status: str
    mode: str
    account_id: uuid.UUID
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
    below: float | None
    shop_profit: float | None  # the selling shop's own margin (negative: sold under cost)
    estimated: bool
    missing: bool
    problem: str | None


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


class ReportPnl(BaseModel):
    head: ReportHead
    periods: list[date]
    lines: list[ReportPnlLine]


class ReportSplitPart(BaseModel):
    key: str  # suppliers, parent, you, direct, deeper, resellers
    amount: float | None
    share: float | None  # of what customers paid
    accounts: int


class ReportConsolidated(BaseModel):
    head: ReportHead
    totals: ReportTotals
    split: list[ReportSplitPart]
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
                     cost=o["cost"], profit=o["profit"], below=o["below"], gross=o["gross"],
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
        return str(o.tenant_id)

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
        else:
            acc = c.scope.tenants.get(o.tenant_id)
            label = acc.name if acc else str(o.tenant_id)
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


GROUP_CSV = ["Name", "Detail", "Orders", "Refunds", "Customer sales", "Discounts",
             "Your revenue", "Your cost", "Your profit", "Margin %", "Share of profit %",
             "Average price"]  # fmt: skip


def _group_csv(rows: list[ReportGroupRow]) -> list[list[Any]]:
    return [[r.label, r.sub, r.orders, r.refunds, r.sales, r.discounts, r.revenue, r.cost,
             r.profit, r.margin, r.share, r.avg_price] for r in rows]  # fmt: skip


# ---------------------------------------------------------------- accounts (partners)


def _accounts(c: Ctx) -> tuple[list[ReportAccountRow], fin.Totals]:
    s = c.scope
    viewer = s.viewer.id
    # Each account's ancestors within the scope (below the viewer), itself first.
    up: dict[uuid.UUID, list[uuid.UUID]] = {}
    for tid, t in s.tenants.items():
        path: list[uuid.UUID] = []
        cur: Tenant | None = t
        while cur is not None and cur.id != viewer and len(path) < 50:
            path.append(cur.id)
            cur = s.tenants.get(cur.parent_id) if cur.parent_id else None
        up[tid] = path
    own: dict[uuid.UUID, fin.Totals] = {}
    br: dict[uuid.UUID, fin.Totals] = {}
    its: dict[uuid.UUID, Decimal] = {}
    last: dict[uuid.UUID, datetime] = {}
    for ln in c.lines:
        o = ln.order
        own.setdefault(o.tenant_id, fin.Totals()).add(ln)
        for a in up.get(o.tenant_id, []):
            br.setdefault(a, fin.Totals()).add(ln)
            if not ln.refunded:
                its[a] = its.get(a, Decimal(0)) + (ln.branch_of.get(a) or Decimal(0))
            if o.paid_at and (a not in last or o.paid_at > last[a]):
                last[a] = o.paid_at
    total = fin.totals(c.lines)
    rows: list[ReportAccountRow] = []
    for tid, t in s.tenants.items():
        if tid == viewer or t.type is TenantType.PLATFORM:
            continue
        if s.account is not None and s.account not in up.get(tid, []):
            continue
        b = br.get(tid, fin.Totals())
        mine = own.get(tid, fin.Totals())
        parent = s.tenants.get(t.parent_id) if t.parent_id else None
        rows.append(ReportAccountRow(
            id=tid, name=t.name, type=t.type.value, depth=s.depth.get(tid, 0),
            parent_name=parent.name if parent is not None and parent.id != viewer
            and parent.type is not TenantType.PLATFORM else None,
            logo_url=media_url(t.logo_file), own_orders=mine.orders, own_sales=_m(mine.sales),
            branch_orders=b.orders, branch_sales=_m(b.sales), its_profit=_m(its.get(tid)),
            your_revenue=_m(b.revenue), your_profit=_m(b.profit),
            margin=fin.pct(b.profit, b.revenue), share=fin.pct(b.profit, total.profit)
            if s.depth.get(tid) == 1 or s.account is not None else None,
            last_sale=last.get(tid),
        ))  # fmt: skip
    rows.sort(key=lambda r: (-(r.branch_sales or 0), r.depth, r.name.lower()))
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
    for a in accounts:
        kids.setdefault(a.parent_id, []).append(a)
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
    top = [a for a in accounts if a.branch_orders and (a.depth == 1 or c.scope.account)]
    return ReportOverview(
        head=c.head(), totals=_totals(fin.totals(c.lines)),
        previous=_totals(fin.totals(prev_lines)),
        previous_start=p_start, previous_end=p_end,
        series=[_period(d, t) for d, t in fin.by_period(c.lines, c.scope, c.interval)],
        top_products=products[:5],
        top_accounts=sorted(top, key=lambda a: -(a.your_profit or 0))[:5],
    )  # fmt: skip


SALES_CSV = ["Paid at (UTC)", "Order", "Status", "Mode", "Account", "Plan", "Data", "Days",
             "Catalogue", "Country", "Supplier", "Promo code", "List price", "Discount",
             "Customer paid", "Your revenue", "Your cost", "Your profit", "Margin %",
             "Margins below you", "Shop margin", "Estimated", "Note"]  # fmt: skip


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
                 or needle in ln.order.plan_name.lower() or needle in ln.order.email.lower()
                 or needle in (ln.order.promo_code or "").lower()]  # fmt: skip
    cats = fin.catalogue_names(db, {ln.order.catalogue_id for ln in lines})
    countries = fin.country_names(db, {ln.order.country_iso2 or "" for ln in lines})
    sups = fin.supplier_names(db, {ln.order.supplier_id or "" for ln in lines})
    rows: list[ReportSaleRow] = []
    for ln in lines if f.format == "csv" else lines[:MAX_ROWS]:
        o = ln.order
        acc = c.scope.tenants.get(o.tenant_id)
        assert o.paid_at is not None
        rows.append(ReportSaleRow(
            id=o.id, number=o.number, paid_at=o.paid_at, status=o.status, mode=o.mode,
            account_id=o.tenant_id, account_name=acc.name if acc else "", plan_name=o.plan_name,
            data_label=o.data_label, validity_days=o.validity_days,
            catalogue_name=cats.get(o.catalogue_id), country=o.country_iso2,
            country_name=countries.get(o.country_iso2 or ""),
            supplier_name=sups.get(o.supplier_id or ""), promo_code=o.promo_code,
            price=_m(ln.price), discount=_m(ln.discount), total=_m(ln.total),
            revenue=_m(ln.revenue), cost=_m(ln.cost), profit=_m(ln.profit),
            margin=fin.pct(ln.profit, ln.revenue), below=_m(ln.below),
            shop_profit=_m(ln.seller_profit),
            estimated=ln.estimated, missing=ln.missing, problem=o.cost_problem,
        ))  # fmt: skip
    if f.format == "csv":
        return c.csv("sales", SALES_CSV, [[
            r.paid_at.strftime("%Y-%m-%d %H:%M"), r.number, r.status, r.mode, r.account_name,
            r.plan_name, r.data_label, r.validity_days, r.catalogue_name,
            r.country_name or r.country, r.supplier_name, r.promo_code, r.price, r.discount,
            r.total, r.revenue, r.cost, r.profit, r.margin, r.below, r.shop_profit,
            "yes" if r.estimated else "", r.problem,
        ] for r in rows])  # fmt: skip
    return ReportSales(head=c.head(), totals=_totals(fin.totals(lines)), rows=rows,
                    total_rows=len(lines))  # fmt: skip


# P&L lines, in order. "own_*" only for accounts with a shop; "resale" only with accounts below.
PNL_KEYS: tuple[tuple[str, str, str], ...] = (
    ("own_gross", "money", "Shop sales at list price"),
    ("own_discounts", "money", "Less promotion discounts"),
    ("own_sales", "money", "Net shop sales"),
    ("resale", "money", "Sales to accounts below"),
    ("revenue", "money", "Total revenue"),
    ("cost", "money", "Cost of sales"),
    ("profit", "money", "Gross profit"),
    ("margin", "pct", "Gross margin %"),
    ("orders", "count", "Orders"),
    ("refunds", "count", "Refunded orders"),
    ("refunded", "money", "Refunded to customers"),
    ("sales", "money", "Customer sales in your network"),
    ("below", "money", "Margins kept below you"),
)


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
        if key in ("resale", "below") and not has_below:
            continue
        lines.append(ReportPnlLine(key=key, kind=kind,
                             values=[o[key] for o in outs], total=total[key]))  # fmt: skip
    if f.format == "csv":
        label = dict((k, lbl) for k, _, lbl in PNL_KEYS)
        cost_label = "Cost of sales (supplier rates)" if c.scope.is_platform else \
            f"Cost of sales (paid to {c.buys_from})"  # fmt: skip
        return c.csv("profit-and-loss", ["Line", *[d.isoformat() for d, _ in periods], "Total"], [
            [cost_label if ln.key == "cost" else label[ln.key], *ln.values, ln.total]
            for ln in lines
        ])  # fmt: skip
    return ReportPnl(head=c.head(), periods=[d for d, _ in periods], lines=lines)


@router.get("/consolidated", response_model=ReportConsolidated)
def consolidated(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportConsolidated | Response:
    """Where the customers' money went across the whole network: costs, your margin and the
    margins of the accounts below, per period."""
    c = _ctx(db, ctx, f)
    s = c.scope
    t = fin.totals(c.lines)
    parts: dict[str, Decimal] = {"cost": Decimal(0), "you": Decimal(0), "direct": Decimal(0),
                                 "deeper": Decimal(0), "resellers": Decimal(0)}  # fmt: skip
    who: dict[str, set[uuid.UUID]] = {k: set() for k in parts}
    for ln in c.lines:
        if ln.refunded:
            continue
        parts["cost"] += ln.cost or 0
        parts["you"] += ln.profit or 0
        for tid, p in ln.branch_of.items():
            if tid == s.viewer.id:
                continue
            acc = s.tenants[tid]
            k = "resellers" if acc.type is TenantType.RESELLER else \
                "direct" if s.depth.get(tid) == 1 else "deeper"  # fmt: skip
            parts[k] += p or 0
            who[k].add(tid)
    split = [ReportSplitPart(key="suppliers" if s.is_platform and k == "cost" else
                       "parent" if k == "cost" else k, amount=_m(v), share=fin.pct(v, t.sales),
                       accounts=len(who[k])) for k, v in parts.items()]  # fmt: skip
    periods = [_period(d, x) for d, x in fin.by_period(c.lines, s, c.interval)]
    if f.format == "csv":
        cost_label = "Supplier costs" if s.is_platform else f"Paid to {c.buys_from}"
        return c.csv("consolidated", ["Period", "Orders", "List price", "Discounts",
                                      "Customer sales", cost_label, "Your margin",
                                      "Margins below you", "Refunded"], [
            [p.period.isoformat(), p.orders, p.gross, p.discounts, p.sales, p.cost, p.profit,
             p.below, p.refunded] for p in periods
        ] + [["Total", t.orders, _m(t.gross), _m(t.discounts), _m(t.sales), _m(t.cost),
              _m(t.profit), _m(t.below), _m(t.refunded)]])  # fmt: skip
    return ReportConsolidated(head=c.head(), totals=_totals(t), split=split, periods=periods)


@router.get("/products", response_model=ReportGroups)
def products(db: DbDep, ctx: ViewCtx, f: FiltersDep,
             by: Annotated[GroupBy, Query()] = "plan") -> ReportGroups | Response:  # fmt: skip
    """How each plan (or catalogue, country, supplier, selling account) sells and earns."""
    c = _ctx(db, ctx, f)
    rows, total = _groups(c, by)
    if f.format == "csv":
        return c.csv(f"products-by-{by}", GROUP_CSV, _group_csv(rows))
    return ReportGroups(head=c.head(), by=by, totals=_totals(total), rows=rows)


ACCOUNT_CSV = ["Account", "Type", "Under", "Shop orders", "Shop sales", "Branch orders",
               "Branch sales", "Its profit", "Your revenue from branch", "Your profit from branch",
               "Your margin %", "Share of your profit %", "Last sale (UTC)"]  # fmt: skip


@router.get("/partners", response_model=ReportAccounts)
def partners(db: DbDep, ctx: ViewCtx, f: FiltersDep) -> ReportAccounts | Response:
    """Every account below the caller: what its shop and its branch sold, what it earned and
    what the caller earned from it."""
    c = _ctx(db, ctx, f)
    rows, total = _accounts(c)
    if f.format == "csv":
        return c.csv("partners", ACCOUNT_CSV, [[
            r.name, r.type, r.parent_name, r.own_orders, r.own_sales, r.branch_orders,
            r.branch_sales, r.its_profit, r.your_revenue, r.your_profit, r.margin, r.share,
            r.last_sale.strftime("%Y-%m-%d %H:%M") if r.last_sale else None,
        ] for r in rows])  # fmt: skip
    return ReportAccounts(head=c.head(), totals=_totals(total), rows=rows)
