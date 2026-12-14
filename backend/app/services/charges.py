"""Fixed charges: a supplier's pricing policy on top of its usage rates, passed down the network
on rate cards (supplier -> partner -> sub-partner) and billed on partner invoices.

The charges (models/supplier_rate.CHARGES):
  esim_activation       once per eSIM, when it is first issued with a plan
  psim_activation       once per physical SIM, when it is first issued with a plan
  psim_delivery         once per physical SIM sent out
  plan_charge           every plan sold: the first one and every recharge
  monthly_recharge      once per SIM per calendar month in which it has a plan in force, however
                        many plans; a plan that runs over two months is charged in both
  network_fee_esim      network fee with every eSIM bought
  network_fee_recharge  network fee with every recharge (a plan added to a SIM it already has)

A supplier keeps one policy per type (travel, local, IoT), from a day on; a change is a new
policy from its own day, so past invoices can always be worked out again.

On a partner rate card the charges sit per supplier and type ("<supplier_id>/<type>"), each with
its cost (the supplier's policy, or the selling price on the parent's card further down) and its
price. Charges pass down at cost unless a margin is set: a fixed charge is usually a pass-through
in telecom wholesale, so that is the default.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CustomerService,
    PartnerRateCard,
    SimCard,
    SupplierChargePolicy,
    Tenant,
    TenantType,
)
from app.models.supplier import DEFAULT_SUPPLY_TYPE
from app.models.supplier_rate import CHARGES
from app.services import partner_rates as pr
from app.services import partners

MAX_CHARGE = Decimal("100000")
FOUR = Decimal("0.0001")

LABELS = {
    "esim_activation": "eSIM activation",
    "psim_activation": "pSIM activation",
    "psim_delivery": "pSIM delivery",
    "plan_charge": "Plan charge",
    "monthly_recharge": "Monthly recharge charge",
    "network_fee_esim": "Network fee (eSIM purchase)",
    "network_fee_recharge": "Network fee (recharge)",
    "plan_data": "Plan data",
    "plan_voice": "Plan voice",
    "plan_sms": "Plan SMS",
}


class ChargesError(ValueError):
    pass


def skey(supplier_id: str, supply_type: str | None) -> str:
    return f"{supplier_id}/{supply_type or DEFAULT_SUPPLY_TYPE}"


def clean_amounts(raw: dict[str, Any]) -> dict[str, str]:
    """{charge: "0.5"} as stored: known charges only, empty ones left out, 0 kept (free)."""
    out: dict[str, str] = {}
    for k, v in (raw or {}).items():
        if k not in CHARGES:
            raise ChargesError(f"Unknown charge {k}.")
        if v is None or v == "":
            continue
        try:
            d = Decimal(str(v))
        except (InvalidOperation, ValueError):
            raise ChargesError("Charges are amounts from 0 up to 100000.") from None
        if not d.is_finite() or d < 0 or d > MAX_CHARGE:
            raise ChargesError("Charges are amounts from 0 up to 100000.")
        out[k] = f"{d.quantize(pr.SIX).normalize():f}"
    return out


# ---------------------------------------------------------------- supplier policies


def policies(db: Session, supplier_id: str, supply_type: str | None = None
             ) -> list[SupplierChargePolicy]:  # fmt: skip
    """A supplier's policies, newest first (one type when given)."""
    q = select(SupplierChargePolicy).where(SupplierChargePolicy.supplier_id == supplier_id)
    if supply_type:
        q = q.where(SupplierChargePolicy.supply_type == supply_type)
    return list(db.scalars(q.order_by(SupplierChargePolicy.effective_from.desc())))


def policy_on(db: Session, supplier_id: str, supply_type: str, on: date
              ) -> SupplierChargePolicy | None:  # fmt: skip
    return db.scalar(
        select(SupplierChargePolicy)
        .where(SupplierChargePolicy.supplier_id == supplier_id,
               SupplierChargePolicy.supply_type == supply_type,
               SupplierChargePolicy.effective_from <= on)
        .order_by(SupplierChargePolicy.effective_from.desc()).limit(1)
    )  # fmt: skip


# ---------------------------------------------------------------- on partner rate cards


@dataclass
class Costs:
    currency: str
    amounts: dict[str, Decimal]


def costs(db: Session, tenant: Tenant, supplier_ids: list[str] | None, on: date
          ) -> dict[str, Costs]:  # fmt: skip
    """What each supplier type's fixed charges cost this account on a day: the suppliers'
    policies straight under the platform, the parent's card prices further down."""
    assigned = partners.assigned_supplier_ids(db, tenant.id)
    chosen = [s for s in (supplier_ids or sorted(assigned)) if s in assigned]
    out: dict[str, Costs] = {}
    if pr.source_kind(db, tenant) == "suppliers":
        for sid in chosen:
            for p in db.scalars(select(SupplierChargePolicy.supply_type).where(
                    SupplierChargePolicy.supplier_id == sid).distinct()):  # fmt: skip
                pol = policy_on(db, sid, p, on)
                if pol is not None and pol.charges:
                    out[skey(sid, p)] = Costs(
                        pol.currency,
                        {k: Decimal(v) for k, v in pol.charges.items() if k in CHARGES},
                    )
        return out
    assert tenant.parent_id is not None
    parent = pr.active_card(db, tenant.parent_id)
    wanted = set(chosen)
    if parent is None:
        return out
    for key, group in (parent.charges or {}).items():
        if key.split("/")[0] not in wanted:
            continue
        sells = {k: Decimal(v["price"]) for k, v in (group.get("items") or {}).items()
                 if k in CHARGES and v.get("price") is not None}  # fmt: skip
        if sells:
            out[key] = Costs(group.get("currency") or parent.currency, sells)
    return out


def build(table: dict[str, Costs], rule: dict[str, Any] | None,
          old: dict[str, Any] | None = None) -> dict[str, Any] | None:  # fmt: skip
    """Charges for a card from today's costs. A charge already on the card keeps its margin
    (or its typed price); a new one is priced with `rule` (None: passed on at cost)."""
    out: dict[str, Any] = {}
    for key, c in table.items():
        before = ((old or {}).get(key) or {}).get("items") or {}
        items: dict[str, Any] = {}
        for k, cost in c.amounts.items():
            prev = before.get(k)
            if prev is not None:
                r = prev.get("rule")
                sell = (
                    pr.price(cost, r)
                    if r
                    else (Decimal(prev["price"]) if prev.get("price") is not None else None)
                )
            else:
                r = rule
                sell = pr.price(cost, r) if r else cost
            items[k] = {"cost": _s(cost), "price": _s(sell), "rule": r}
        out[key] = {"currency": c.currency, "items": items}
    return out or None


def drift(db: Session, tenant: Tenant, card: PartnerRateCard, on: date) -> list[str]:
    """Charges whose cost moved since the card was built ("<key>:<charge>")."""
    if card.status == "inactive":
        return []
    try:
        now = costs(db, tenant, card.supplier_ids or None, on)
    except pr.PartnerRatesError:
        return []
    moved: list[str] = []
    have = card.charges or {}
    for key in sorted(set(now) | set(have)):
        was = {k: v.get("cost") for k, v in ((have.get(key) or {}).get("items") or {}).items()}
        cur = {k: _s(v) for k, v in (now[key].amounts if key in now else {}).items()}
        for k in sorted(set(was) | set(cur)):
            if _eq(was.get(k), cur.get(k)) is False:
                moved.append(f"{key}:{k}")
    return moved


def _eq(a: str | None, b: str | None) -> bool:
    if a is None or b is None:
        return a is b
    return Decimal(a) == Decimal(b)


def _s(v: Decimal | None) -> str | None:
    return None if v is None else f"{v.quantize(pr.SIX).normalize():f}"


def set_prices(card: PartnerRateCard, given: dict[str, dict[str, Any]]) -> None:
    """Prices for a draft's charges: {key: {charge: {"price": x | None, "rule": {...} | None}}}.
    A rule works the price out from the cost; a price alone is kept as typed. Charges the card
    doesn't carry are ignored (costs never come from the browser)."""
    out = dict(card.charges or {})
    for key, items in given.items():
        group = out.get(key)
        if group is None:
            continue
        cur = dict(group.get("items") or {})
        for k, v in items.items():
            if k not in cur:
                continue
            rule = pr.clean_rule(v.get("rule")) if v.get("rule") else None
            cost = Decimal(cur[k]["cost"]) if cur[k].get("cost") is not None else None
            if rule is not None:
                sell = pr.price(cost, rule)
            else:
                p = v.get("price")
                sell = None if p is None or p == "" else Decimal(clean_amounts({k: p})[k])
            cur[k] = {"cost": cur[k].get("cost"), "price": _s(sell), "rule": rule}
        out[key] = {**group, "items": cur}
    card.charges = out or None


def below_cost(card: PartnerRateCard) -> int:
    n = 0
    for group in (card.charges or {}).values():
        for v in (group.get("items") or {}).values():
            if v.get("price") is not None and v.get("cost") is not None \
                    and Decimal(v["price"]) < Decimal(v["cost"]):  # fmt: skip
                n += 1
    return n


# ---------------------------------------------------------------- invoices


@dataclass
class Item:
    kind: str
    at: datetime
    supplier_id: str | None
    supply_type: str
    amount: Decimal
    cost: Decimal
    service_id: str | None = None
    iccid: str | None = None
    plan: str | None = None
    account: str | None = None
    quantity: Decimal = Decimal(1)


@dataclass
class Bill:
    currency: str
    items: list[Item] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def total(self) -> Decimal:
        return sum((i.amount for i in self.items), Decimal(0))

    @property
    def cost_total(self) -> Decimal:
        return sum((i.cost for i in self.items), Decimal(0))

    def lines(self) -> list[dict[str, Any]]:
        """Items summed per charge, supplier and type, in the order of LABELS."""
        groups: dict[tuple[str, str | None, str], dict[str, Any]] = {}
        for i in self.items:
            g = groups.setdefault(
                (i.kind, i.supplier_id, i.supply_type),
                {
                    "kind": i.kind,
                    "label": LABELS.get(i.kind, i.kind),
                    "supplier_id": i.supplier_id,
                    "supply_type": i.supply_type,
                    "quantity": Decimal(0),
                    "amount": Decimal(0),
                    "cost": Decimal(0),
                },
            )
            g["quantity"] += i.quantity
            g["amount"] += i.amount
            g["cost"] += i.cost
        order = list(LABELS)
        out = sorted(
            groups.values(),
            key=lambda g: (order.index(g["kind"]), g["supplier_id"] or "", g["supply_type"]),
        )
        return [{**g, "quantity": _m(g["quantity"]), "amount": _m(g["amount"]),
                 "cost": _m(g["cost"])} for g in out]  # fmt: skip


def _m(v: Decimal) -> str:
    return f"{v.quantize(FOUR):f}"


def _utc(v: datetime | None) -> datetime | None:
    if v is None:
        return None
    return v if v.tzinfo else v.replace(tzinfo=UTC)


def card_at(cards: list[PartnerRateCard], at: datetime) -> PartnerRateCard | None:
    """The card that was in use at a moment (else the first one activated after it, so a sale
    made before the first card was activated is still priced)."""
    used = [c for c in cards if c.activated_at is not None]
    for c in sorted(used, key=lambda c: _utc(c.activated_at) or at, reverse=True):
        start, end = _utc(c.activated_at), _utc(c.retired_at)
        if start is not None and start <= at and (end is None or at < end):
            return c
    later = [c for c in used if (_utc(c.activated_at) or at) > at]
    return min(later, key=lambda c: _utc(c.activated_at) or at) if later else None


def _span(s: CustomerService) -> tuple[datetime, datetime] | None:
    start = _utc(s.activated_at) or _utc(s.issued_at)
    if start is None:
        return None
    end = (
        _utc(s.ended_at)
        or _utc(s.expires_at)
        or (start + timedelta(days=s.validity_days) if s.validity_days else start)
    )
    return start, max(start, end)


def _rate(card: PartnerRateCard, countries: Iterable[str], field_: str, *, cost: bool
          ) -> Decimal | None:  # fmt: skip
    """A plan's rate on a card: the average over its countries of each country's rate (the
    whole-country line, else its cheapest network)."""
    attr = f"cost_{field_}" if cost else field_
    found: list[Decimal] = []
    for iso2 in countries:
        lines = [ln for ln in card.lines if ln.country_iso2 == iso2]
        base = [getattr(ln, attr) for ln in lines if not ln.network and not ln.mccmnc]
        vals = [v for v in (base or [getattr(ln, attr) for ln in lines]) if v is not None]
        if vals:
            found.append(min(vals))
    return sum(found, Decimal(0)) / len(found) if found else None


def _charge(card: PartnerRateCard, key: str, kind: str) -> tuple[Decimal, Decimal] | None:
    group = (card.charges or {}).get(key)
    item = ((group or {}).get("items") or {}).get(kind)
    if not item or item.get("price") is None:
        return None
    return Decimal(item["price"]), Decimal(item.get("cost") or 0)


def _priced_mb(db: Session, bundle_id: str | None) -> Decimal | None:
    from app.models import CatalogueBundle
    from app.services.fulfilment import priced_mb

    b = db.get(CatalogueBundle, bundle_id) if bundle_id else None
    return priced_mb(b) if b is not None else None


def bill(db: Session, partner: Tenant, start: date, end: date) -> Bill:
    """What a partner owes the account above it for the days start..end (inclusive), from its
    rate cards as they were when each thing happened. Covers its whole network."""
    cards = list(db.scalars(select(PartnerRateCard).where(PartnerRateCard.tenant_id == partner.id)))
    current = pr.active_card(db, partner.id)
    b = Bill(currency=(current.currency if current else None) or "USD")
    if not any(c.activated_at for c in cards):
        b.warnings.append("The partner has no rate card in use, so nothing can be priced.")
        return b
    lo = datetime(start.year, start.month, start.day, tzinfo=UTC)
    hi = datetime(end.year, end.month, end.day, tzinfo=UTC) + timedelta(days=1)
    ids = partners.descendants(db, partner.id, include_self=True)
    names = {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}
    services = list(db.scalars(
        select(CustomerService).where(
            CustomerService.tenant_id.in_(ids), CustomerService.status != "cancelled",
            CustomerService.issued_at.is_not(None), CustomerService.issued_at < hi)
    ))  # fmt: skip
    sims = {s.id: s for s in db.scalars(select(SimCard).where(
        SimCard.id.in_({x.sim_id for x in services if x.sim_id} or {""})))}  # fmt: skip
    missing: set[str] = set()
    currencies: set[str] = set()

    def add(kind: str, s: CustomerService, at: datetime, sim: SimCard | None,
            amount: Decimal, cost: Decimal, qty: Decimal = Decimal(1)) -> None:  # fmt: skip
        b.items.append(Item(
            kind=kind, at=at, supplier_id=s.supplier_id,
            supply_type=(sim.supply_type if sim else None) or DEFAULT_SUPPLY_TYPE,
            amount=amount.quantize(FOUR), cost=cost.quantize(FOUR), service_id=s.id,
            iccid=s.iccid or (sim.iccid if sim else None), plan=s.plan_name,
            account=names.get(s.tenant_id), quantity=qty,
        ))  # fmt: skip

    def fixed(kind: str, s: CustomerService, at: datetime, sim: SimCard | None) -> None:
        card = card_at(cards, at)
        if card is None:
            return
        typ = (sim.supply_type if sim else None) or DEFAULT_SUPPLY_TYPE
        key = skey(s.supplier_id or "", typ)
        got = _charge(card, key, kind)
        if got is not None:
            cur = ((card.charges or {}).get(key) or {}).get("currency") or card.currency
            currencies.add(cur)
            add(kind, s, at, sim, *got)

    for s in services:
        at = _utc(s.issued_at)
        assert at is not None
        sim = sims.get(s.sim_id) if s.sim_id else None
        if lo <= at < hi:
            card = card_at(cards, at)
            if card is None:
                missing.add(s.plan_name)
                continue
            currencies.add(card.currency)
            # The plan itself, at the card's rates for its countries.
            # Unlimited data is billed on the usage its bundle is priced on.
            data = s.data_mb if not s.data_unlimited else _priced_mb(db, s.bundle_id)
            for kind, field_, qty in (("plan_data", "data_per_mb", data),
                                      ("plan_voice", "voice_mo", s.voice_minutes),
                                      ("plan_sms", "sms", s.sms_count)):  # fmt: skip
                if not qty:
                    continue
                sell = _rate(card, s.countries or [], field_, cost=False)
                if sell is None:
                    missing.add(s.plan_name)
                    continue
                c = _rate(card, s.countries or [], field_, cost=True) or Decimal(0)
                q = Decimal(qty)
                add(kind, s, at, sim, sell * q, c * q, q)
            fixed("plan_charge", s, at, sim)
            if s.parent_id is not None:
                fixed("network_fee_recharge", s, at, sim)
            else:
                form = sim.form_factor if sim else "esim"
                if form == "psim":
                    fixed("psim_activation", s, at, sim)
                    fixed("psim_delivery", s, at, sim)
                else:
                    fixed("esim_activation", s, at, sim)
                    fixed("network_fee_esim", s, at, sim)

    # Monthly recharge charge: once per SIM per calendar month with a plan in force.
    month = date(start.year, start.month, 1)
    while month <= end:
        nxt = date(month.year + month.month // 12, month.month % 12 + 1, 1)
        m_lo = max(lo, datetime(month.year, month.month, 1, tzinfo=UTC))
        m_hi = min(hi, datetime(nxt.year, nxt.month, 1, tzinfo=UTC))
        seen: set[str] = set()
        for s in sorted(services, key=lambda x: _utc(x.issued_at) or lo):
            span = _span(s)
            if span is None or span[0] >= m_hi or span[1] < m_lo:
                continue
            sim_key = s.sim_id or s.iccid or s.id
            if sim_key in seen:
                continue
            seen.add(sim_key)
            fixed("monthly_recharge", s, max(span[0], m_lo), sims.get(s.sim_id or ""))
        month = nxt

    if missing:
        b.warnings.append("No rate on the card for: " + ", ".join(sorted(missing)[:10])
                          + (" …" if len(missing) > 10 else ""))  # fmt: skip
    if len(currencies) > 1:
        b.warnings.append("Charges are in more than one currency (" + ", ".join(sorted(currencies))
                          + "): totals add them as they are.")  # fmt: skip
    b.items.sort(key=lambda i: (i.at, i.kind))
    return b


def billing_account(db: Session, partner: Tenant) -> Tenant | None:
    """Who bills a partner: its parent (the platform for partners straight under it)."""
    if partner.parent_id is None or partner.type is TenantType.PLATFORM:
        return None
    return db.get(Tenant, partner.parent_id)
