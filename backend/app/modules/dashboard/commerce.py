"""The dashboard's sales and payments cards, for every account (GET /dashboard/commerce).

Sales (permission `reports.view`): the caller's own sales over the last 30 days against the 30
before, from the same frozen figures as the financial reports, and with the same rule: only the
caller's own sale on each order (its shop's takings, or what it billed the account below it).

Payments (permission `payments.view`): how the shops in the caller's network take payment, which
gateways are on (live or test), shops that are open without one, and checkout outcomes. Order
counts only, no amounts, so nothing of another account's prices shows.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import func, select

from app.core.deps import CurrentDep, DbDep
from app.models import Storefront, StoreOrder, Tenant, TenantPaymentGateway
from app.models.base import utcnow
from app.models.platform import TenantType
from app.services import finance as fin

router = APIRouter(prefix="/dashboard", tags=["dashboard"])

DAYS = 30


class CommerceDay(BaseModel):
    day: date
    revenue: float | None
    profit: float | None
    orders: int


class CommerceSource(BaseModel):
    key: str  # "shop" or the id of an account straight below the caller
    name: str
    type: str | None
    revenue: float | None
    profit: float | None
    orders: int


class CommerceSale(BaseModel):
    number: str
    paid_at: datetime
    status: str
    plan_name: str
    country: str | None
    own: bool
    sold_to: str  # "" for the caller's own shop
    amount: float | None
    profit: float | None


class CommerceSales(BaseModel):
    currency: str | None
    currencies: list[str]
    is_platform: bool
    buys_from: str
    revenue: float | None
    cost: float | None
    profit: float | None
    margin: float | None
    orders: int
    refunds: int
    prev_revenue: float | None
    prev_profit: float | None
    prev_orders: int
    today_revenue: float | None
    today_orders: int
    under_cost: int
    hidden_test: int
    series: list[CommerceDay]
    sources: list[CommerceSource]
    recent: list[CommerceSale]


class CommerceGateway(BaseModel):
    account: str
    own: bool
    gateway: str
    provider: str
    mode: str


class CommercePayments(BaseModel):
    shops_open: int
    shops_live: int  # open, with a gateway on in live mode
    shops_test: int  # open, with a gateway on in test mode only
    shops_without: int  # open, with no gateway on: customers can't pay
    without: list[str]  # their names (up to 5)
    gateways: list[CommerceGateway]  # gateways on, in the caller's network (up to 6)
    attention: int  # gateways whose last check failed
    checkouts: dict[str, int]  # orders started in the last 30 days, by status
    conversion: float | None  # paid (incl. later refunded) / finished checkouts, %
    own_shop: bool  # the caller has an open shop
    own_gateway: str | None
    own_mode: str | None


class CommerceOut(BaseModel):
    days: int
    start: date
    end: date
    sales: CommerceSales | None
    payments: CommercePayments | None


def _buys_from(db: DbDep, viewer: Tenant) -> str:
    if viewer.type is TenantType.PLATFORM:
        return "suppliers"
    parent = db.get(Tenant, viewer.parent_id) if viewer.parent_id else None
    return parent.name if parent is not None else ""


def _sales(db: DbDep, viewer: Tenant, tenants: dict[uuid.UUID, Tenant],
           depth: dict[uuid.UUID, int], start: date, end: date) -> CommerceSales:  # fmt: skip
    fin.cost_missing(db, list(tenants))
    s = fin.Scope(viewer=viewer, tenants=tenants, depth=depth, start=start, end=end)
    lines, currencies, hidden = fin.load(db, s)
    days = (end - start).days + 1
    prev = fin.Scope(viewer=viewer, tenants=tenants, depth=depth,
                     start=start - timedelta(days=days), end=start - timedelta(days=1),
                     currency=s.currency)  # fmt: skip
    prev_lines, _, _ = fin.load(db, prev)
    if prev.currency != s.currency:
        prev_lines = []
    t, p = fin.totals(lines), fin.totals(prev_lines)
    today = fin.totals(ln for ln in lines if ln.order.paid_at and ln.order.paid_at.date() == end)
    by: dict[str, list[fin.Line]] = {}
    for ln in lines:
        by.setdefault(str(ln.source) if ln.source else "shop", []).append(ln)
    sources: list[CommerceSource] = []
    for key, ls in by.items():
        st = fin.totals(ls)
        acc = tenants.get(uuid.UUID(key)) if key != "shop" else None
        sources.append(CommerceSource(key=key, name=acc.name if acc else "",
                                      type=acc.type.value if acc else None,
                                      revenue=fin.money(st.revenue), profit=fin.money(st.profit),
                                      orders=st.orders))  # fmt: skip
    sources.sort(key=lambda x: -(x.revenue or 0))
    recent: list[CommerceSale] = []
    for ln in reversed(lines[-5:]):
        o = ln.order
        assert o.paid_at is not None
        acc = tenants.get(ln.source) if ln.source else None
        refunded = o.status == "refunded"
        recent.append(CommerceSale(
            number=o.number, paid_at=o.paid_at, status=o.status, plan_name=o.plan_name,
            country=o.country_iso2, own=ln.viewer_is_seller, sold_to=acc.name if acc else "",
            amount=fin.money(ln.revenue), profit=None if refunded else fin.money(ln.profit),
        ))  # fmt: skip
    return CommerceSales(
        currency=s.currency, currencies=currencies, is_platform=s.is_platform,
        buys_from=_buys_from(db, viewer), revenue=fin.money(t.revenue), cost=fin.money(t.cost),
        profit=fin.money(t.profit), margin=fin.pct(t.profit, t.revenue), orders=t.orders,
        refunds=t.refunds, prev_revenue=fin.money(p.revenue), prev_profit=fin.money(p.profit),
        prev_orders=p.orders, today_revenue=fin.money(today.revenue), today_orders=today.orders,
        under_cost=t.under_cost, hidden_test=hidden,
        series=[CommerceDay(day=d, revenue=fin.money(x.revenue), profit=fin.money(x.profit),
                            orders=x.orders) for d, x in fin.by_period(lines, s, "day")],
        sources=sources[:5], recent=recent,
    )  # fmt: skip


def _payments(db: DbDep, viewer: Tenant, tenants: dict[uuid.UUID, Tenant],
              since: datetime) -> CommercePayments:  # fmt: skip
    ids = [tid for tid, t in tenants.items() if t.type is not TenantType.PLATFORM] or [
        uuid.uuid4()]  # fmt: skip
    open_shops = set(db.scalars(select(Storefront.tenant_id).where(
        Storefront.tenant_id.in_(ids), Storefront.enabled.is_(True))))  # fmt: skip
    tpg = TenantPaymentGateway
    on = list(db.scalars(select(tpg).where(tpg.tenant_id.in_(ids), tpg.status == "active")))
    mode = {tg.tenant_id: tg.mode for tg in on}
    without = sorted((tenants[t].name for t in open_shops if t not in mode), key=str.lower)
    attention = int(db.scalar(select(func.count()).select_from(TenantPaymentGateway).where(
        TenantPaymentGateway.tenant_id.in_(ids),
        TenantPaymentGateway.last_check_ok.is_(False))) or 0)  # fmt: skip
    counts = {str(k): int(n) for k, n in db.execute(
        select(StoreOrder.status, func.count()).where(
            StoreOrder.tenant_id.in_(ids), StoreOrder.created_at >= since,
            StoreOrder.channel != "promo")
        .group_by(StoreOrder.status)).tuples()}  # fmt: skip
    sold = counts.get("paid", 0) + counts.get("refunded", 0)
    finished = sold + counts.get("failed", 0) + counts.get("expired", 0)
    gateways = sorted(
        (CommerceGateway(account=tenants[tg.tenant_id].name, own=tg.tenant_id == viewer.id,
                         gateway=tg.gateway.name, provider=tg.gateway.provider, mode=tg.mode)
         for tg in on),
        key=lambda g: (not g.own, g.mode != "live", g.account.lower()),
    )  # fmt: skip
    own = next((tg for tg in on if tg.tenant_id == viewer.id), None)
    return CommercePayments(
        shops_open=len(open_shops),
        shops_live=sum(1 for t in open_shops if mode.get(t) == "live"),
        shops_test=sum(1 for t in open_shops if mode.get(t) == "test"),
        shops_without=len(without), without=without[:5], gateways=gateways[:6],
        attention=attention, checkouts=counts,
        conversion=round(100 * sold / finished, 1) if finished else None,
        own_shop=viewer.id in open_shops, own_gateway=own.gateway.name if own else None,
        own_mode=own.mode if own else None,
    )  # fmt: skip


@router.get("/commerce", response_model=CommerceOut)
def commerce(db: DbDep, ctx: CurrentDep, window: Literal["30d", "month"] = "30d") -> CommerceOut:
    """Sales and payments at a glance; each part only with its permission. window "month":
    this calendar month so far (compared with as many days before it), else the last 30 days."""
    viewer = db.get(Tenant, ctx.user.tenant_id)
    assert viewer is not None
    end = utcnow().date()
    start = end.replace(day=1) if window == "month" else end - timedelta(days=DAYS - 1)
    since = datetime.combine(start, datetime.min.time(), tzinfo=UTC)
    want_sales = "reports.view" in ctx.permissions
    want_pay = "payments.view" in ctx.permissions
    tenants, depth = fin.scope_tenants(db, viewer.id) if want_sales or want_pay else ({}, {})
    return CommerceOut(
        days=(end - start).days + 1, start=start, end=end,
        sales=_sales(db, viewer, tenants, depth, start, end) if want_sales else None,
        payments=_payments(db, viewer, tenants, since)
        if want_pay else None,
    )  # fmt: skip
