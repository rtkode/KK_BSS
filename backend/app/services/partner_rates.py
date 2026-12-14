"""Partner rate cards: where costs come from, how selling prices are worked out from them, and
the checks that protect revenue (see app/models/partner_rate.py for the rules).

Costs for a partner straight under the platform come from its assigned suppliers' rate cards in
force on the day; with several suppliers, the first one (in the order picked) that prices a
country / network gives the cost. Further down the network, the cost is the selling price on
the parent partner's active card, limited to the suppliers the account was given.

A selling price is set from the cost by a rule: "pct" adds a percentage of the cost (a markup:
cost 0.010 + 20 % = 0.012), "amount" adds a fixed amount in the card's currency. An optional
number of decimals rounds the result (half up). Prices never go below 0.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    PartnerRate,
    PartnerRateCard,
    Supplier,
    SupplierRateCard,
    Tenant,
    TenantType,
)
from app.services import partners
from app.services import supplier_rates as svc

RATES = svc.RATES
SIX = svc.SIX
MAX_RATE = svc.MAX_RATE
KINDS = ("pct", "amount")
Key = svc.Key


class PartnerRatesError(ValueError):
    pass


# ---------------------------------------------------------------- prices


def quant(v: Decimal, places: int | None = None) -> Decimal:
    step = SIX if places is None else Decimal(1).scaleb(-places)
    return v.quantize(step, rounding=ROUND_HALF_UP).quantize(SIX)


def clean_rule(raw: Any) -> dict[str, Any] | None:
    """A rule as stored: {"kind": "pct" | "amount", "value": "12.5", "round": 4 | None}."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    if kind not in KINDS:
        raise PartnerRatesError("A margin is a percentage (pct) or an amount.")
    try:
        value = Decimal(str(raw.get("value")))
    except (InvalidOperation, ValueError):
        raise PartnerRatesError("A margin must be a number.") from None
    if not value.is_finite() or abs(value) > Decimal("100000"):
        raise PartnerRatesError("A margin must be a number.")
    if kind == "pct" and value < -100:
        raise PartnerRatesError("A margin can't take more than 100 % off the cost.")
    places = raw.get("round")
    if places is not None and (not isinstance(places, int) or not 0 <= places <= 6):
        raise PartnerRatesError("Rounding is 0 to 6 decimals.")
    return {"kind": kind, "value": f"{value.normalize():f}", "round": places}


def price(cost: Decimal | None, rule: dict[str, Any] | None) -> Decimal | None:
    """The selling price a rule gives for a cost (None when there is no cost)."""
    if cost is None or rule is None:
        return None
    value = Decimal(str(rule["value"]))
    out = cost * (1 + value / 100) if rule["kind"] == "pct" else cost + value
    return max(Decimal(0), quant(out, rule.get("round")))


def markup(cost: Decimal | None, sell: Decimal | None) -> Decimal | None:
    """Margin as a percentage of the cost (None when there is no cost to compare with)."""
    if cost is None or sell is None or cost == 0:
        return None
    return (sell - cost) / cost * 100


def costs_of(ln: PartnerRate) -> dict[str, Decimal | None]:
    return {r: getattr(ln, f"cost_{r}") for r in RATES}


def sells_of(ln: PartnerRate) -> dict[str, Decimal | None]:
    return {r: getattr(ln, r) for r in RATES}


def set_costs(ln: PartnerRate, costs: dict[str, Decimal | None]) -> None:
    for r in RATES:
        setattr(ln, f"cost_{r}", costs.get(r))


@dataclass
class Health:
    lines: int = 0
    countries: int = 0
    priced: int = 0  # selling prices set
    below_cost: int = 0  # lines with at least one price under its cost
    at_cost: int = 0  # lines with at least one price equal to a non-zero cost
    no_cost: int = 0  # prices with no cost to compare with
    unpriced: int = 0  # lines with no selling price at all
    avg_markup: float | None = None
    min_markup: float | None = None
    below_cost_ids: list[str] = field(default_factory=list)


def health(lines: list[PartnerRate]) -> Health:
    h = Health(lines=len(lines), countries=len({ln.country_iso2 for ln in lines}))
    marks: list[Decimal] = []
    for ln in lines:
        below = at = False
        sells = sells_of(ln)
        if all(v is None for v in sells.values()):
            h.unpriced += 1
        for r in RATES:
            cost, sell = getattr(ln, f"cost_{r}"), sells[r]
            if sell is None:
                continue
            h.priced += 1
            if cost is None:
                h.no_cost += 1
                continue
            below = below or sell < cost
            at = at or (sell == cost and cost > 0)
            if (m := markup(cost, sell)) is not None:
                marks.append(m)
        if below:
            h.below_cost += 1
            h.below_cost_ids.append(ln.id)
        h.at_cost += at
    if marks:
        h.avg_markup = float(sum(marks) / len(marks))
        h.min_markup = float(min(marks))
    return h


# ---------------------------------------------------------------- where costs come from


@dataclass
class Cost:
    rates: dict[str, Decimal | None]
    supplier_id: str | None
    currency: str
    network: str = ""  # as the source wrote it (keys hold it in lower case)


def source_kind(db: Session, tenant: Tenant) -> str:
    """suppliers (straight under the platform) or parent (further down)."""
    parent = db.get(Tenant, tenant.parent_id) if tenant.parent_id else None
    if parent is None:
        raise PartnerRatesError("The platform has no rate card.")
    return "suppliers" if parent.type is TenantType.PLATFORM else "parent"


def active_card(db: Session, tenant_id: uuid.UUID) -> PartnerRateCard | None:
    return db.scalar(
        select(PartnerRateCard).where(
            PartnerRateCard.tenant_id == tenant_id, PartnerRateCard.status == "active"
        )
    )


def has_active_card(db: Session, tenant_id: uuid.UUID) -> bool:
    return active_card(db, tenant_id) is not None


def active_cards(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, PartnerRateCard]:
    if not ids:
        return {}
    return {
        c.tenant_id: c
        for c in db.scalars(
            select(PartnerRateCard).where(
                PartnerRateCard.tenant_id.in_(ids), PartnerRateCard.status == "active"
            )
        )
    }


def supplier_cards(db: Session, supplier_id: str) -> list[SupplierRateCard]:
    return list(
        db.scalars(select(SupplierRateCard).where(SupplierRateCard.supplier_id == supplier_id))
    )


def costs(db: Session, tenant: Tenant, supplier_ids: list[str] | None, on: date) -> dict[Key, Cost]:
    """What each country / network costs this account on a day, from the chosen suppliers (all
    the account's suppliers when None), first supplier first."""
    assigned = partners.assigned_supplier_ids(db, tenant.id)
    chosen = [s for s in dict.fromkeys(supplier_ids or []) if s in assigned] if supplier_ids \
        else sorted(assigned)  # fmt: skip
    if supplier_ids and len(chosen) != len(set(supplier_ids)):
        raise PartnerRatesError("Pick suppliers this partner has been given.")
    out: dict[Key, Cost] = {}
    if source_kind(db, tenant) == "suppliers":
        for sid in chosen:
            for k, e in svc.effective(supplier_cards(db, sid), on).items():
                if k not in out:
                    out[k] = Cost(svc.rates_of(e.line), sid, e.card.currency, e.line.network)
        return out
    assert tenant.parent_id is not None
    parent_card = active_card(db, tenant.parent_id)
    if parent_card is None:
        return out
    wanted = set(chosen)
    for ln in parent_card.lines:
        if ln.supplier_id is not None and ln.supplier_id not in wanted:
            continue
        sells = sells_of(ln)
        if all(v is None for v in sells.values()):
            continue
        out[svc.key_of(ln.country_iso2, ln.mccmnc, ln.network)] = Cost(
            sells, ln.supplier_id, parent_card.currency, ln.network
        )
    return out


def cost_for(table: dict[Key, Cost], iso2: str, mccmnc: str, network: str) -> Cost | None:
    """The cost of a line: its own network's, else the whole country's."""
    return table.get(svc.key_of(iso2, mccmnc, network)) or (
        table.get(svc.key_of(iso2, "", "")) if (mccmnc or network) else None
    )


def one_currency(table: dict[Key, Cost]) -> str | None:
    found = {c.currency for c in table.values()}
    if len(found) > 1:
        raise PartnerRatesError(
            "The chosen suppliers price in different currencies ("
            + ", ".join(sorted(found))
            + "). Build the card from suppliers in one currency."
        )
    return next(iter(found), None)


def next_version(db: Session, tenant_id: uuid.UUID) -> int:
    top = db.scalar(
        select(func.max(PartnerRateCard.version)).where(PartnerRateCard.tenant_id == tenant_id)
    )
    return (top or 0) + 1


def reprice(ln: PartnerRate) -> None:
    """Work the selling prices out again from the costs, for rates set by a rule."""
    for r, rule in (ln.rules or {}).items():
        if r in RATES and rule:
            cost = getattr(ln, f"cost_{r}")
            if cost is not None:
                setattr(ln, r, price(cost, rule))


def supplier_names(db: Session, ids: set[str]) -> dict[str, str]:
    ids.discard("")
    if not ids:
        return {}
    return {s.id: s.name for s in db.scalars(select(Supplier).where(Supplier.id.in_(ids)))}


def drift(db: Session, tenant: Tenant, card: PartnerRateCard, on: date) -> dict[str, Cost]:
    """Lines whose cost has moved since the card was built (a supplier published new rates, or
    the partner above changed its card), by line id, with today's cost. Retired cards: none."""
    if card.status == "inactive":
        return {}
    try:
        now = costs(db, tenant, card.supplier_ids or None, on)
    except PartnerRatesError:
        return {}
    out: dict[str, Cost] = {}
    for ln in card.lines:
        cur = cost_for(now, ln.country_iso2, ln.mccmnc, ln.network)
        was = costs_of(ln)
        if cur is not None and any(cur.rates.get(r) != was.get(r) for r in RATES
                                   if was.get(r) is not None):  # fmt: skip
            out[ln.id] = cur
    return out


def added(db: Session, tenant: Tenant, card: PartnerRateCard, on: date) -> dict[Key, Cost]:
    """Countries / networks the card's suppliers (or the partner above) price today that the card
    has no line for: a supplier published a card with more countries. Retired cards: none."""
    if card.status == "inactive":
        return {}
    try:
        now = costs(db, tenant, card.supplier_ids or None, on)
    except PartnerRatesError:
        return {}
    have = {svc.key_of(ln.country_iso2, ln.mccmnc, ln.network) for ln in card.lines}
    return {k: c for k, c in now.items() if k not in have}


def usual_rules(card: PartnerRateCard) -> dict[str, dict[str, Any]]:
    """The margin most lines of a card use, per rate: what a line new to the card starts on."""
    seen: dict[str, dict[str, tuple[int, dict[str, Any]]]] = {}
    for ln in card.lines:
        for r, rule in (ln.rules or {}).items():
            if r in RATES and rule:
                key = json.dumps(rule, sort_keys=True)
                n, _ = seen.setdefault(r, {}).get(key, (0, rule))
                seen[r][key] = (n + 1, rule)
    return {r: max(by.values(), key=lambda x: x[0])[1] for r, by in seen.items()}


def new_line(key: Key, cost: Cost, rules: dict[str, dict[str, Any]]) -> PartnerRate:
    """A line for a country / network new to the card, on the card's usual margins."""
    iso2, mccmnc, _ = key
    ln = PartnerRate(country_iso2=iso2, mccmnc=mccmnc, network=cost.network,
                     supplier_id=cost.supplier_id)  # fmt: skip
    set_costs(ln, cost.rates)
    mine = {r: rule for r, rule in rules.items() if cost.rates.get(r) is not None}
    for r, rule in mine.items():
        setattr(ln, r, price(cost.rates.get(r), rule))
    ln.rules = mine or None
    return ln
