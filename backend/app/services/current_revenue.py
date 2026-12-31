"""Current revenue: what an account is earning this month on usage, so far.

Read from the rated charges (services/rating.py), which price every CDR line once per level:
level 0 the platform pays the supplier at the supplier's rate card, and each account in the
plan's chain pays its parent at the card the parent gave it. For the signed-in account A:

- revenue: what each account straight below A owes A for the usage (rows with payee A),
- cost: what A owes for the same usage (rows with payer A): the supplier's rate card for the
  platform, the card A's parent gave it for a partner,
- profit = revenue - cost, per account straight below (the partner cards) and in total.

Usage A pays for that no account below is billed for (A's own customers, or for the platform,
CDR lines no plan or SIM holder could be matched to) has a cost but no usage revenue, so it is
reported apart and never mixed into the partner totals. Only usage counts here (source usage and
its corrections); fixed charges such as activations are on the invoices.
"""

from __future__ import annotations

import calendar
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, aliased

from app.models import RatedCharge, StoreOrder, Tenant, TenantType
from app.services import tenancy
from app.services.media import media_url

SOURCES = ("usage", "adjustment")
CENT = Decimal("0.01")
ZERO = Decimal(0)


def this_month(now: datetime | None = None) -> str:
    return (now or datetime.now(UTC)).strftime("%Y-%m")


@dataclass
class Bucket:
    """Money and volume for one account below (or one of the apart buckets)."""

    revenue: Decimal = ZERO
    cost: Decimal = ZERO
    mb: Decimal = ZERO
    minutes: Decimal = ZERO
    sms: Decimal = ZERO
    records: int = 0
    orders: int = 0  # subscribers' paid shop orders (own subscribers only)
    unpriced: int = 0  # usage lines with no rate on one side (revenue or cost not known yet)
    countries: dict[str, list[Decimal]] = field(default_factory=dict)  # iso2: [rev, cost, mb]
    days: dict[str, list[Decimal]] = field(default_factory=dict)  # YYYY-MM-DD: [rev, cost]

    def add(self, *, iso2: str | None, day: str, unit: str, qty: Decimal, rev: Decimal,
            cost: Decimal, n: int, unpriced: int) -> None:  # fmt: skip
        self.revenue += rev
        self.cost += cost
        self.records += n
        self.unpriced += unpriced
        if unit == "MB":
            self.mb += qty
        elif unit == "min":
            self.minutes += qty
        else:
            self.sms += qty
        c = self.countries.setdefault(iso2 or "", [ZERO, ZERO, ZERO])
        c[0] += rev
        c[1] += cost
        if unit == "MB":
            c[2] += qty
        d = self.days.setdefault(day, [ZERO, ZERO])
        d[0] += rev
        d[1] += cost

    def sale(self, *, iso2: str | None, day: str, amount: Decimal, n: int) -> None:
        self.revenue += amount
        self.orders += n
        c = self.countries.setdefault(iso2 or "", [ZERO, ZERO, ZERO])
        c[0] += amount
        self.days.setdefault(day, [ZERO, ZERO])[0] += amount

    def out(self, *, top: int | None = None) -> dict[str, Any]:
        profit = self.revenue - self.cost
        ranked = sorted(self.countries.items(), key=lambda kv: (-kv[1][0], -kv[1][1]))
        countries = [
            {"country_iso2": k or None, "revenue": _m(v[0]), "cost": _m(v[1]),
             "profit": _m(v[0] - v[1]), "data_mb": float(round(v[2], 2))}
            for k, v in ranked
        ]  # fmt: skip
        return {
            "revenue": _m(self.revenue), "cost": _m(self.cost), "profit": _m(profit),
            "margin": float(round(profit / self.revenue * 100, 1)) if self.revenue else None,
            "data_mb": float(round(self.mb, 2)), "minutes": float(round(self.minutes, 2)),
            "sms": int(self.sms), "records": self.records, "orders": self.orders,
            "unpriced": self.unpriced,
            "country_count": len([k for k in self.countries if k]),
            "countries": countries[:top] if top else countries,
        }  # fmt: skip


def _m(v: Decimal) -> float:
    return float(v.quantize(CENT))


def bounds(period: str) -> tuple[date, date]:
    y, m = int(period[:4]), int(period[5:])
    return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])


def summary(db: Session, me: Tenant, period: str, *, mode: str | None = None,
            now: datetime | None = None) -> dict[str, Any]:  # fmt: skip
    """The month's revenue, cost and profit for `me`, in total, per account below and for its
    own subscribers. mode: live or test shop payments (None: live if any this month)."""
    cost_row = aliased(RatedCharge, name="mine")
    rev_row = aliased(RatedCharge, name="theirs")
    day = func.date(cost_row.occurred_at)
    q = (
        select(
            rev_row.payer_id, cost_row.seller_id.is_(None), cost_row.country_iso2, day,
            cost_row.unit, cost_row.currency,
            func.sum(cost_row.quantity), func.sum(func.coalesce(rev_row.amount, 0)),
            func.sum(func.coalesce(cost_row.amount, 0)), func.count(),
            func.sum(case((cost_row.amount.is_(None), 1), else_=0)),
            func.sum(case((rev_row.id.is_not(None) & rev_row.amount.is_(None), 1), else_=0)),
        )
        .select_from(cost_row)
        .outerjoin(rev_row, (rev_row.usage_id == cost_row.usage_id)
                   & (rev_row.payee_id == me.id) & (rev_row.source == cost_row.source)
                   & (rev_row.level == cost_row.level + 1) & (rev_row.status != "void"))
        .where(cost_row.period == period, cost_row.payer_id == me.id,
               cost_row.source.in_(SOURCES), cost_row.status != "void")
        .group_by(rev_row.payer_id, cost_row.seller_id.is_(None), cost_row.country_iso2, day,
                  cost_row.unit, cost_row.currency)
    )  # fmt: skip
    rows = db.execute(q).all()

    # Subscribers' payments to the account itself: its shop's paid orders this month (cash
    # collected, so plans paid with tokens or bought through the B2B API are left out, and of a
    # plan paid with wallet + card only the card part counts; token top-ups are not plan
    # sales: see `wallet` below).
    start, end = bounds(period)
    lo = datetime(start.year, start.month, start.day)
    hi = datetime(end.year, end.month, end.day) + timedelta(days=1)
    orders = db.execute(
        select(StoreOrder.mode, StoreOrder.currency, func.date(StoreOrder.paid_at),
               StoreOrder.country_iso2, func.count(),
               func.sum(StoreOrder.total - case(
                   (StoreOrder.token_hold == "captured",
                    func.coalesce(StoreOrder.wallet_amount, 0)), else_=0)))
        .where(StoreOrder.tenant_id == me.id, StoreOrder.status == "paid",
               StoreOrder.provider.not_in(("tokens", "wallet", "partner", "promo")),
               StoreOrder.paid_at >= lo, StoreOrder.paid_at < hi)
        .group_by(StoreOrder.mode, StoreOrder.currency, func.date(StoreOrder.paid_at),
                  StoreOrder.country_iso2)
    ).all()  # fmt: skip
    modes = {"live": 0, "test": 0}
    for m, *_r, n, _t in orders:
        modes[m] = modes.get(m, 0) + int(n or 0)
    # Asked for, else live once there is a live payment this month, else test.
    used = mode if mode in ("live", "test") else ("live" if modes["live"] or not modes["test"]
                                                  else "test")  # fmt: skip
    orders = [o for o in orders if o[0] == used]

    # One currency is reported (the one most of the usage and sales are in); others are counted.
    by_cur: dict[str, int] = defaultdict(int)
    for r in rows:
        by_cur[r[5]] += int(r[9] or 0)
    for o in orders:
        by_cur[o[1]] += int(o[4] or 0)
    currency = max(by_cur, key=lambda c: by_cur[c]) if by_cur else "USD"

    kinds = {t.id: t.type for t in db.scalars(select(Tenant).where(Tenant.parent_id == me.id))}
    # A user limited to some partners sees only those partners' figures.
    allowed = tenancy.limit_for(db, me.id)
    if allowed is not None:
        rows = [r for r in rows if r[0] is None or r[0] in allowed]
    children: dict[uuid.UUID, Bucket] = {}
    own, unmatched, total = Bucket(), Bucket(), Bucket()
    for child, no_seller, iso2, d, unit, cur, qty, rev, cost, n, miss_cost, miss_rev in rows:
        if cur != currency:
            continue
        unpriced = int(miss_cost or 0)
        # Resellers only sell the account's own stock on commission (no rate card): their
        # customers are the account's subscribers.
        if child is not None and kinds.get(child) is not TenantType.RESELLER:
            targets = [children.setdefault(child, Bucket()), total]
            unpriced += int(miss_rev or 0)
        elif child is not None or not no_seller:
            targets, rev = [own, total], 0
        else:
            targets = [unmatched]
        for b in targets:
            b.add(iso2=iso2, day=str(d), unit=unit, qty=Decimal(qty or 0),
                  rev=Decimal(rev or 0), cost=Decimal(cost or 0), n=int(n or 0),
                  unpriced=unpriced)  # fmt: skip
    for _mode, cur, d, iso2, n, amount in orders:
        if cur != currency:
            continue
        for b in (own, total):
            b.sale(iso2=iso2, day=str(d), amount=Decimal(amount or 0), n=int(n or 0))

    # Every account straight below is shown, also those with no usage yet this month.
    below = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.parent_id == me.id, Tenant.type != TenantType.RESELLER,
        tenancy.limit_clause(db, me.id, Tenant.id)))}  # fmt: skip
    for cid in children:
        if cid not in below and (t := db.get(Tenant, cid)) is not None:
            below[cid] = t
    accounts = []
    for tid, t in below.items():
        b = children.get(tid, Bucket())
        accounts.append({
            "tenant_id": str(tid), "name": t.name, "type": t.type.value,
            "status": t.status.value, "logo_url": media_url(t.logo_file),
            **b.out(),
            "share": float(round(b.revenue / total.revenue * 100, 1)) if total.revenue else 0.0,
        })  # fmt: skip
    accounts.sort(key=lambda a: (-a["revenue"], -a["records"], a["name"].lower()))

    today = (now or datetime.now(UTC)).date()
    days_in = end.day
    elapsed = days_in if today > end else (0 if today < start else today.day)
    series = []
    for i in range(1, days_in + 1):
        k = date(start.year, start.month, i).isoformat()
        v = total.days.get(k, [ZERO, ZERO])
        series.append({"day": k, "revenue": _m(v[0]), "cost": _m(v[1]),
                       "profit": _m(v[0] - v[1]), "future": i > elapsed})  # fmt: skip
    profit = total.revenue - total.cost
    run_rate = (lambda v: _m(v / elapsed * days_in)) if 0 < elapsed < days_in else None
    return {
        "period": period, "currency": currency,
        "other_currencies": sorted(c for c in by_cur if c != currency),
        "is_platform": me.type is TenantType.PLATFORM,
        "days_in_month": days_in, "days_elapsed": elapsed,
        "total": {
            **total.out(top=8),
            "projected_revenue": run_rate(total.revenue) if run_rate else None,
            "projected_profit": run_rate(profit) if run_rate else None,
        },
        "series": series,
        "accounts": accounts,
        "own": {**own.out(top=5),
                "share": float(round(own.revenue / total.revenue * 100, 1))
                if total.revenue else 0.0},
        "sales_mode": used,
        "sales_modes": modes,
        "wallet": wallet_block(db, me.id, lo, hi, used),
        "unmatched": unmatched.out(top=5),
    }  # fmt: skip


def wallet_block(db: Session, tenant_id: uuid.UUID, lo: datetime, hi: datetime, mode: str
                 ) -> dict[str, Any] | None:  # fmt: skip
    """The account's subscriber token wallets this month: money taken for top-ups (cash in,
    owed to customers until spent), plans paid from wallets (at the plans' prices) and what is
    still unspent. None when the account never set tokens up."""
    from app.services import tokens  # tokens imports payments, which imports finance

    ts = tokens.settings_of(db, tenant_id)
    if ts is None:
        return None
    s = tokens.summary(db, tenant_id, lo, hi, mode=mode)
    return {
        "enabled": bool(ts.enabled), "name": ts.name, "symbol": ts.symbol,
        "currency": ts.currency, "top_ups": s.top_ups, "top_up_money": _m(s.top_up_money),
        "top_up_tokens": float(s.topped_up_tokens), "bonus_tokens": float(s.bonus_tokens),
        "purchases": s.purchases, "spent_tokens": float(s.spent_tokens),
        "spent_money": _m(s.spent_money), "outstanding_tokens": float(s.outstanding),
        "outstanding_money": _m(tokens.to_money(ts, s.outstanding)), "wallets": s.with_balance,
    }  # fmt: skip
