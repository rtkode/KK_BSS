"""Financial figures from shop orders: costs frozen at the sale, and the reports built on them.

**The cost chain.** A plan sold in a shop passes through every account above the shop:

    supplier rate  ->  platform  ->  partner  ->  sub-partner ...  ->  the selling shop -> customer

Each account buys at the selling price on the active rate card the account above gave it, and
sells at its own price (a rate card for the account below, or the catalogue price in its shop,
less any promotion). So for one order:

- the **platform** receives what the partner straight below it pays (the partner's rate card
  price for the plan) and pays the supplier's rate: its profit is the difference;
- every **partner** in between receives what the account below pays and pays the account above;
- the **selling shop** receives what the customer paid and pays the account above.

A plan's price on a rate card is worked out the same way the catalogue costs it
(app/services/catalogues.py): the per-unit rates averaged over the catalogue's countries, times
the bundle's data, minutes and SMS.

**Frozen at the sale.** These amounts are taken when the order is made (`snapshot`) and kept on
the order (`SaleShare` rows), so later rate card changes never rewrite history. Orders made
before costing existed are costed from the rates in force when first reported, and marked
estimated.

**Reports** (`Scope` and the report functions below) count orders that were paid, by the day they
were paid (UTC). Refunded orders show as refunds and earn nothing. Each account sees the orders
of its own shop and of every account below it, but only its own sale in each: for its shop, what
the customer paid; for an order sold further down, the price it billed the account straight below
it. Its cost is what it paid the account above (the platform: the supplier's rate). Nobody sees
the prices of the accounts below them (what a partner charged its customers or the accounts under
it is that partner's revenue), nor the figures of the accounts above them.
"""

from __future__ import annotations

import csv
import io
import uuid
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    GeoCountry,
    PartnerCatalogue,
    PartnerRateCard,
    SaleShare,
    StoreOrder,
    Supplier,
    Tenant,
    TenantTree,
    TenantType,
)
from app.models.base import utcnow
from app.services import catalogues as cat
from app.services import partner_rates as pr
from app.services import supplier_rates as sr

SIX = Decimal("0.000001")
CENT = Decimal("0.01")
ZERO = Decimal(0)
SOLD = ("paid", "refunded")


# ---------------------------------------------------------------- costing an order


def chain(db: Session, tenant: Tenant) -> list[Tenant]:
    """The selling account and every account above it, up to (not including) the platform."""
    out: list[Tenant] = []
    t: Tenant | None = tenant
    while t is not None and t.type is not TenantType.PLATFORM and len(out) < 50:
        out.append(t)
        t = db.get(Tenant, t.parent_id) if t.parent_id else None
    return out


def platform_id(db: Session) -> uuid.UUID | None:
    return db.scalar(select(Tenant.id).where(Tenant.type == TenantType.PLATFORM))


Row = tuple[str, bool, dict[str, Decimal | None]]


def _table(rows: Iterable[Row]) -> dict[str, cat.CountryRate]:
    """Per country rates from (country, is a network line, rates) rows, the way catalogues read
    a rate card: a whole-country line wins, else the average of the country's networks."""
    grouped: dict[str, dict[str, list[dict[str, Decimal | None]]]] = {}
    for iso, is_net, rates in rows:
        if all(v is None for v in rates.values()):
            continue
        grouped.setdefault(iso, {"whole": [], "nets": []})["nets" if is_net else "whole"].append(
            rates
        )
    out: dict[str, cat.CountryRate] = {}
    for iso, parts in grouped.items():
        if parts["whole"]:
            out[iso] = cat.CountryRate(iso, dict(parts["whole"][0]))
            continue
        nets = parts["nets"]
        out[iso] = cat.CountryRate(
            iso,
            {r: cat._mean([v for s in nets if (v := s[r]) is not None]) for r in cat.RATES},
            networks=len(nets),
        )
    return out


def _cost(table: dict[str, cat.CountryRate], c: PartnerCatalogue, b: CatalogueBundle,
          countries: list[str] | None = None) -> Decimal | None:  # fmt: skip
    """The bundle's cost over `countries` (the country or region sold; default: all the
    catalogue's countries)."""
    countries = list(countries if countries is not None else c.countries or [])
    if not countries or any(iso not in table for iso in countries):
        return None
    avg = cat.averages(table, countries)
    return cat.bundle_cost(avg, b.service, b.data_amount, b.data_unit, b.voice_minutes,
                           b.sms_count)  # fmt: skip


def _card_table(card: PartnerRateCard, supplier_id: str, costs: bool = False
                ) -> dict[str, cat.CountryRate]:  # fmt: skip
    pick = pr.costs_of if costs else pr.sells_of
    return _table(
        (ln.country_iso2, bool(ln.network or ln.mccmnc), pick(ln))
        for ln in card.lines
        if (ln.supplier_id or cat.NO_SUPPLIER) == supplier_id
    )


def _supplier_table(db: Session, supplier_id: str, on: date
                    ) -> tuple[dict[str, cat.CountryRate], str | None]:  # fmt: skip
    found = sr.effective(pr.supplier_cards(db, supplier_id), on) if supplier_id else {}
    currencies = {e.card.currency for e in found.values()}
    table = _table(
        (e.line.country_iso2, bool(e.line.network or e.line.mccmnc), sr.rates_of(e.line))
        for e in found.values()
    )
    return table, (next(iter(currencies)) if len(currencies) == 1 else None)


def _q(v: Decimal | None) -> Decimal | None:
    return None if v is None else v.quantize(SIX, rounding=ROUND_HALF_UP)


def plan_cost(table: dict[str, cat.CountryRate], c: PartnerCatalogue, b: CatalogueBundle,
              countries: list[str]) -> Decimal | None:  # fmt: skip
    """What an account pays for a plan at its rates (`card_table`), rounded as it is charged."""
    return _q(_cost(table, c, b, countries))


def card_table(card: PartnerRateCard, supplier_id: str) -> dict[str, cat.CountryRate]:
    return _card_table(card, supplier_id)


def chain_pays(
    db: Session, accounts: list[Tenant], c: PartnerCatalogue | None, b: CatalogueBundle | None,
    currency: str, supplier_id: str, problems: list[str] | None = None,
    countries: list[str] | None = None,
) -> list[Decimal | None]:  # fmt: skip
    """What each account in `accounts` (seller first) pays the account above it for the plan,
    at its active rate card now. None where it can't be priced (the reason goes to `problems`)."""
    problems = problems if problems is not None else []
    pays: list[Decimal | None] = []
    for t in accounts:
        card = pr.active_card(db, t.id)
        if c is None or b is None:
            pays.append(None)
            continue
        if card is None:
            problems.append(f"{t.name} has no active rate card.")
            pays.append(None)
            continue
        if card.currency != currency:
            problems.append(f"{t.name}'s rate card is in {card.currency}, the order in "
                            f"{currency}.")  # fmt: skip
        v = _cost(_card_table(card, supplier_id), c, b, countries)
        if v is None:
            problems.append(f"{t.name}'s rate card doesn't price every country of this plan.")
        pays.append(_q(v))
    return pays


def snapshot(db: Session, order: StoreOrder, *, estimated: bool = False,
             on: date | None = None) -> None:  # fmt: skip
    """Work out and keep how the order's money splits between the accounts it passed through.

    Uses the rate cards active now and the supplier's rates in force on `on` (default today).
    Anything that can't be priced is left empty and explained in `cost_problem`."""
    on = on or utcnow().date()
    order.shares.clear()
    db.flush()
    problems: list[str] = []
    seller = db.get(Tenant, order.tenant_id)
    c = db.get(PartnerCatalogue, order.catalogue_id)
    b = db.get(CatalogueBundle, order.bundle_id)
    accounts = chain(db, seller) if seller is not None else []
    supplier_id = (c.supplier_id if c is not None else None) or cat.NO_SUPPLIER
    order.supplier_id = supplier_id or None

    # What each account in the chain pays the account above for this plan.
    # The country or region the plan was sold for (the whole catalogue for older orders).
    countries = cat.area_countries(c, order.area) if c is not None else None
    pays = chain_pays(db, accounts, c, b, order.currency, supplier_id, problems, countries)
    if c is None or b is None:
        problems.append("The plan was deleted before it could be costed.")

    # What the platform pays the supplier: the supplier's rates in force, else the costs on the
    # top partner's rate card lines (the supplier rates the card was built from).
    supplier_cost: Decimal | None = None
    source: str | None = None
    if accounts and c is not None and b is not None:
        table, cur = _supplier_table(db, supplier_id, on)
        if table and (cur is None or cur == order.currency):
            supplier_cost = _q(_cost(table, c, b, countries))
            source = "supplier" if supplier_cost is not None else None
        if supplier_cost is None:
            top = pr.active_card(db, accounts[-1].id)
            if top is not None:
                supplier_cost = _q(_cost(_card_table(top, supplier_id, costs=True), c, b,
                                         countries))  # fmt: skip
                source = "card" if supplier_cost is not None else None
        if supplier_cost is None:
            problems.append("The supplier's cost for this plan could not be found.")

    pid = platform_id(db)
    if pid is not None and accounts:
        order.shares.append(SaleShare(
            level=0, tenant_id=pid, is_seller=False, currency=order.currency,
            revenue=pays[-1], cost=supplier_cost, cost_source=source,
        ))  # fmt: skip
    n = len(accounts)
    for i, t in enumerate(reversed(accounts)):  # top partner first
        idx = n - 1 - i  # index in `accounts` (0 = seller)
        revenue = Decimal(order.total) if idx == 0 else pays[idx - 1]
        order.shares.append(SaleShare(
            level=i + 1, tenant_id=t.id, is_seller=idx == 0, currency=order.currency,
            revenue=_q(revenue), cost=pays[idx], cost_source="rate_card",
        ))  # fmt: skip
    order.costed_at = utcnow()
    order.cost_estimated = estimated
    order.cost_problem = " ".join(dict.fromkeys(problems))[:300] or None
    db.flush()


def cost_missing(db: Session, tenant_ids: list[uuid.UUID]) -> int:
    """Cost the sold orders that have no costs yet (made before costing existed). Returns how
    many were costed."""
    if not tenant_ids:
        return 0
    todo = list(db.scalars(select(StoreOrder).where(
        StoreOrder.tenant_id.in_(tenant_ids), StoreOrder.status.in_(SOLD),
        StoreOrder.costed_at.is_(None),
    ).limit(2000)))  # fmt: skip
    for o in todo:
        snapshot(db, o, estimated=True, on=(o.paid_at or o.created_at).date())
    return len(todo)


# ---------------------------------------------------------------- what a viewer may see


@dataclass
class Scope:
    """Which orders a report covers and from whose side."""

    viewer: Tenant
    tenants: dict[uuid.UUID, Tenant]  # the viewer's account and every account below it
    depth: dict[uuid.UUID, int]  # below the viewer (viewer: 0)
    start: date
    end: date  # inclusive
    mode: str = "live"  # live, test, all
    currency: str | None = None
    account: uuid.UUID | None = None  # only orders sold in this account's branch

    @property
    def is_platform(self) -> bool:
        return self.viewer.type is TenantType.PLATFORM

    def window(self) -> tuple[datetime, datetime]:
        return (datetime.combine(self.start, time.min),
                datetime.combine(self.end + timedelta(days=1), time.min))  # fmt: skip


def scope_tenants(db: Session, viewer_id: uuid.UUID) -> tuple[dict[uuid.UUID, Tenant],
                                                              dict[uuid.UUID, int]]:  # fmt: skip
    rows = db.execute(select(TenantTree.descendant_id, TenantTree.depth)
                      .where(TenantTree.ancestor_id == viewer_id)).tuples().all()  # fmt: skip
    from app.services.tenancy import limit_for

    depth = dict(rows)
    allowed = limit_for(db, viewer_id)
    if allowed is not None:
        depth = {k: v for k, v in depth.items() if k in allowed}
    tenants = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_(list(depth) or [uuid.uuid4()])))}  # fmt: skip
    return tenants, depth


def branch(db: Session, tenant_id: uuid.UUID) -> set[uuid.UUID]:
    from app.services.tenancy import limited

    return set(limited(db, tenant_id, db.scalars(select(TenantTree.descendant_id)
                       .where(TenantTree.ancestor_id == tenant_id))))  # fmt: skip


@dataclass
class Line:
    """One sold order, from the viewer's side."""

    order: StoreOrder
    refunded: bool
    price: Decimal  # list price before the promotion
    discount: Decimal
    total: Decimal  # what the customer paid
    revenue: Decimal | None  # what the viewer received
    cost: Decimal | None  # what the viewer paid (the platform: the supplier)
    seller_profit: Decimal | None
    viewer_is_seller: bool
    estimated: bool
    missing: bool  # a cost or revenue couldn't be worked out
    source: uuid.UUID | None = None  # the account straight below the viewer it came through
    promo: bool = False  # the viewer gave the eSIM away (services/promo_esims.py): cost only

    @property
    def profit(self) -> Decimal | None:
        if self.revenue is None or self.cost is None:
            return None
        return self.revenue - self.cost


def _sum(vals: Iterable[Decimal | None]) -> Decimal:
    return sum((v for v in vals if v is not None), ZERO)


def source_of(s: Scope, tenant_id: uuid.UUID) -> uuid.UUID | None:
    """The account straight below the viewer whose branch sold it (None: the viewer's shop)."""
    t = s.tenants.get(tenant_id)
    while t is not None and t.parent_id is not None and t.parent_id != s.viewer.id:
        t = s.tenants.get(t.parent_id)
    return None if t is None or t.id == s.viewer.id else t.id


def load(db: Session, s: Scope) -> tuple[list[Line], list[str], int]:
    """The sold orders in the scope, the currencies found, and test orders left out by `mode`."""
    lo, hi = s.window()
    ids = list(s.tenants)
    if s.account is not None:
        ids = [i for i in branch(db, s.account) if i in s.tenants]
    base = select(StoreOrder).where(
        StoreOrder.tenant_id.in_(ids or [uuid.uuid4()]), StoreOrder.status.in_(SOLD),
        StoreOrder.paid_at >= lo, StoreOrder.paid_at < hi,
    )  # fmt: skip
    orders = list(db.scalars(base.order_by(StoreOrder.paid_at)))
    hidden = 0
    if s.mode != "all":
        hidden = sum(1 for o in orders if o.mode != s.mode)
        orders = [o for o in orders if o.mode == s.mode]
    currencies = sorted({o.currency for o in orders}, key=lambda c: (
        -sum(1 for o in orders if o.currency == c), c))  # fmt: skip
    cur = s.currency if s.currency in currencies else (currencies[0] if currencies else None)
    s.currency = cur
    out: list[Line] = []
    for o in orders:
        if o.currency != cur:
            continue
        mine = next((sh for sh in o.shares if sh.tenant_id == s.viewer.id), None)
        revenue = mine.revenue if mine is not None else None
        cost = mine.cost if mine is not None else None
        own = bool(mine and mine.is_seller)
        # Each account sees its own sale only: the customer's price for its own shop, the
        # price it billed the account below otherwise. Never the prices further down.
        if own:
            price, discount, total = Decimal(o.price), Decimal(o.discount), Decimal(o.total)
        else:
            price = total = revenue or ZERO
            discount = ZERO
        profit = None if revenue is None or cost is None else revenue - cost
        out.append(Line(
            order=o, refunded=o.status == "refunded", price=price, discount=discount,
            total=total, revenue=revenue, cost=cost,
            seller_profit=profit if own else None, viewer_is_seller=own,
            estimated=o.cost_estimated, missing=revenue is None or cost is None,
            source=source_of(s, o.tenant_id), promo=own and o.channel == "promo",
        ))  # fmt: skip
    return out, currencies, hidden


# ---------------------------------------------------------------- figures


def money(v: Decimal | None) -> float | None:
    return None if v is None else float(v.quantize(CENT, rounding=ROUND_HALF_UP))


def pct(part: Decimal | None, whole: Decimal | None) -> float | None:
    if part is None or not whole:
        return None
    return float((part / whole * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


@dataclass
class Totals:
    orders: int = 0
    gross: Decimal = ZERO  # list prices of paid orders
    discounts: Decimal = ZERO
    sales: Decimal = ZERO  # the viewer's own sales: its shop's takings, and what it billed below
    refunds: int = 0
    refunded: Decimal = ZERO
    revenue: Decimal = ZERO
    cost: Decimal = ZERO
    own_gross: Decimal = ZERO  # the viewer's own shop
    own_discounts: Decimal = ZERO
    own_sales: Decimal = ZERO
    own_orders: int = 0
    resale: Decimal = ZERO  # revenue from accounts below
    missing: int = 0
    under_cost: int = 0  # sold by the shop for less than it pays at its rate card
    under_cost_loss: Decimal = ZERO
    estimated: int = 0
    # eSIMs the viewer gave to brands: no order and no revenue, their cost is in `cost` too.
    promo_esims: int = 0
    promo_cost: Decimal = ZERO

    def add(self, ln: Line) -> None:
        if ln.refunded:
            self.refunds += 1
            self.refunded += ln.total
            return
        if ln.promo:
            self.promo_esims += 1
            self.promo_cost += ln.cost or ZERO
            self.cost += ln.cost or ZERO
            self.missing += ln.missing
            self.estimated += ln.estimated
            return
        self.orders += 1
        self.gross += ln.price
        self.discounts += ln.discount
        self.sales += ln.total
        self.revenue += ln.revenue or ZERO
        self.cost += ln.cost or ZERO
        if ln.viewer_is_seller:
            self.own_orders += 1
            self.own_gross += ln.price
            self.own_discounts += ln.discount
            self.own_sales += ln.total
        else:
            self.resale += ln.revenue or ZERO
        self.missing += ln.missing
        if ln.seller_profit is not None and ln.seller_profit < 0:
            self.under_cost += 1
            self.under_cost_loss += ln.seller_profit
        self.estimated += ln.estimated

    @property
    def profit(self) -> Decimal:
        return self.revenue - self.cost

    def out(self) -> dict[str, Any]:
        return {
            "orders": self.orders, "gross": money(self.gross), "discounts": money(self.discounts),
            "sales": money(self.sales), "refunds": self.refunds, "refunded": money(self.refunded),
            "revenue": money(self.revenue), "cost": money(self.cost),
            "profit": money(self.profit), "margin": pct(self.profit, self.revenue),
            "own_orders": self.own_orders,
            "own_gross": money(self.own_gross), "own_discounts": money(self.own_discounts),
            "own_sales": money(self.own_sales), "resale": money(self.resale),
            "avg_order": money(self.sales / self.orders) if self.orders else None,
            "missing": self.missing, "estimated": self.estimated,
            "under_cost": self.under_cost, "under_cost_loss": money(self.under_cost_loss),
            "promo_esims": self.promo_esims, "promo_cost": money(self.promo_cost),
        }  # fmt: skip


def totals(lines: Iterable[Line]) -> Totals:
    t = Totals()
    for ln in lines:
        t.add(ln)
    return t


def interval_for(start: date, end: date, asked: str | None) -> str:
    if asked in ("day", "week", "month"):
        return asked
    days = (end - start).days + 1
    return "day" if days <= 45 else "week" if days <= 190 else "month"


def bucket(d: date, interval: str) -> date:
    if interval == "week":
        return d - timedelta(days=d.weekday())
    if interval == "month":
        return d.replace(day=1)
    return d


def buckets(start: date, end: date, interval: str) -> list[date]:
    out: list[date] = []
    d = bucket(start, interval)
    while d <= end and len(out) < 1000:
        out.append(d)
        if interval == "day":
            d += timedelta(days=1)
        elif interval == "week":
            d += timedelta(days=7)
        else:
            d = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
    return out


def by_period(lines: list[Line], s: Scope, interval: str) -> list[tuple[date, Totals]]:
    groups: dict[date, Totals] = {d: Totals() for d in buckets(s.start, s.end, interval)}
    for ln in lines:
        assert ln.order.paid_at is not None
        groups.setdefault(bucket(ln.order.paid_at.date(), interval), Totals()).add(ln)
    return sorted(groups.items())


def names(db: Session, model: Any, ids: set[Any], label: Callable[[Any], str]) -> dict[Any, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {x.id: label(x) for x in db.scalars(select(model).where(model.id.in_(ids)))}


def country_names(db: Session, iso: set[str]) -> dict[str, str]:
    iso = {i for i in iso if i}
    if not iso:
        return {}
    return dict(db.execute(select(GeoCountry.iso2, GeoCountry.name)
                           .where(GeoCountry.iso2.in_(iso))).tuples().all())  # fmt: skip


def supplier_names(db: Session, ids: set[str]) -> dict[str, str]:
    return names(db, Supplier, ids, lambda x: x.name)


def catalogue_names(db: Session, ids: set[str]) -> dict[str, str]:
    return names(db, PartnerCatalogue, ids, lambda x: x.name)


def to_csv(header: list[str], rows: Iterable[list[Any]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    for r in rows:
        w.writerow(["" if v is None else v for v in r])
    return buf.getvalue()


def group(lines: list[Line], key: Callable[[Line], Any]) -> dict[Any, Totals]:
    out: dict[Any, Totals] = defaultdict(Totals)
    for ln in lines:
        out[key(ln)].add(ln)
    return out
