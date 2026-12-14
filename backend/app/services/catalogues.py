"""Catalogues: base rates from an account's active rate card, and bundle costs worked out from them.

The account's cost for a country is the selling price on its active partner rate card (what it
pays the account above), per supplier. When the card prices a country per network only, the
country's rate is the average of its networks; a whole-country line wins when there is one.

A catalogue for several countries costs the average of their per-unit rates: India at 0.10/MB
and China at 0.20/MB give 0.15/MB, and a 2 GB bundle then costs 0.15 x 2048 = 307.20. One
country uses its own rate. Full service bundles do the same for voice (outgoing minutes) and
SMS. A country with no rate for a service is left out of that service's average (and reported).

A selling price rule is a margin on the cost ("pct": +20 % of the cost, "amount": + a fixed
sum), then optional rounding to N decimals, or `charm` (round up to the next whole number less
0.01, e.g. 4.62 -> 4.99).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    CatalogueCountryDefault,
    GeoCountry,
    PartnerCatalogue,
    PartnerRateCard,
    Supplier,
    Tenant,
    TenantType,
)
from app.services import partner_rates as pr
from app.services import supplier_rates as srates

RATES = pr.RATES  # data_per_mb, sms, voice_mo, voice_mt
MB_PER_GB = 1024
CENT = Decimal("0.01")
SIX = pr.SIX
NO_SUPPLIER = ""  # rate card lines not tied to a supplier (for example an imported card)


class CatalogueError(ValueError):
    pass


@dataclass
class CountryRate:
    iso2: str
    rates: dict[str, Decimal | None]
    networks: int = 0  # network lines behind the rate (0: a whole-country line)


@dataclass
class Average:
    value: Decimal | None
    priced: int  # countries with a rate for this service
    lowest: Decimal | None = None
    highest: Decimal | None = None
    missing: list[str] = field(default_factory=list)


def _mean(values: list[Decimal]) -> Decimal | None:
    if not values:
        return None
    return (sum(values, Decimal(0)) / len(values)).quantize(SIX, rounding=ROUND_HALF_UP)


def base_rates(card: PartnerRateCard | PlatformCard) -> dict[str, dict[str, CountryRate]]:
    """{supplier id ("" when not tied to one): {country: its rates}} from a rate card."""
    grouped: dict[str, dict[str, dict[str, list[Any]]]] = {}
    for ln in card.lines:
        sells = {r: getattr(ln, r) for r in RATES}
        if all(v is None for v in sells.values()):
            continue
        per = grouped.setdefault(ln.supplier_id or NO_SUPPLIER, {}).setdefault(
            ln.country_iso2, {"whole": [], "nets": []}
        )
        per["nets" if (ln.network or ln.mccmnc) else "whole"].append(sells)
    out: dict[str, dict[str, CountryRate]] = {}
    for sid, countries in grouped.items():
        table: dict[str, CountryRate] = {}
        for iso, parts in countries.items():
            if parts["whole"]:
                table[iso] = CountryRate(iso, dict(parts["whole"][0]))
                continue
            nets = parts["nets"]
            table[iso] = CountryRate(
                iso,
                {r: _mean([s[r] for s in nets if s[r] is not None]) for r in RATES},
                networks=len(nets),
            )
        out[sid] = table
    return out


def averages(table: dict[str, CountryRate], countries: list[str]) -> dict[str, Average]:
    """Per service, the average rate over the countries (and the spread), from a supplier's
    base rates."""
    out: dict[str, Average] = {}
    for r in RATES:
        vals: list[Decimal] = []
        missing: list[str] = []
        for iso in countries:
            v = table[iso].rates.get(r) if iso in table else None
            if v is None:
                missing.append(iso)
            else:
                vals.append(v)
        out[r] = Average(_mean(vals), len(vals), min(vals, default=None),
                         max(vals, default=None), missing)  # fmt: skip
    return out


# Unlimited data bundles are costed on a usage allowance (the bundle's data_amount): by
# default this many GB for each day the plan lasts. The editor shows it as "Priced as" and
# it can be changed per bundle.
UNLIMITED_GB_PER_DAY = Decimal(1)
UNLIMITED = "Unlimited"


def size_text(amount: Decimal, unit: str, unlimited: bool = False) -> str:
    """A bundle's data as people see it: "5 GB", "500 MB" or "Unlimited"."""
    if unlimited:
        return UNLIMITED
    return f"{Decimal(amount).normalize():f} {unit}"


def megabytes(amount: Decimal, unit: str) -> Decimal:
    return amount * MB_PER_GB if unit == "GB" else amount


def bundle_cost(
    avg: dict[str, Average], service: str, amount: Decimal, unit: str,
    minutes: int | None, sms: int | None, which: str = "value",
) -> Decimal | None:  # fmt: skip
    """What a bundle costs from the averaged rates (which="highest": in the dearest country)."""

    def rate(r: str) -> Decimal | None:
        v: Decimal | None = getattr(avg[r], which)
        return v

    data = rate("data_per_mb")
    if data is None:
        return None
    total = data * megabytes(amount, unit)
    if service == "full":
        if minutes:
            if (v := rate("voice_mo")) is None:
                return None
            total += v * minutes
        if sms:
            if (s := rate("sms")) is None:
                return None
            total += s * sms
    return total.quantize(SIX, rounding=ROUND_HALF_UP)


# ---------------------------------------------------------------- prices


def clean_rule(raw: Any) -> dict[str, Any] | None:
    if not raw:
        return None
    if not isinstance(raw, dict) or raw.get("kind") not in ("pct", "amount"):
        raise CatalogueError("A price rule is a margin as a percentage (pct) or an amount.")
    try:
        value = Decimal(str(raw.get("value")))
    except (InvalidOperation, ValueError):
        raise CatalogueError("A margin must be a number.") from None
    if not value.is_finite() or abs(value) > Decimal("100000"):
        raise CatalogueError("A margin must be a number.")
    if raw["kind"] == "pct" and value < -100:
        raise CatalogueError("A margin can't take more than 100 % off the cost.")
    places = raw.get("round")
    if places is not None and (not isinstance(places, int) or not 0 <= places <= 6):
        raise CatalogueError("Rounding is 0 to 6 decimals.")
    return {"kind": raw["kind"], "value": f"{value.normalize():f}", "round": places,
            "charm": bool(raw.get("charm"))}  # fmt: skip


def price(cost: Decimal | None, rule: dict[str, Any] | None) -> Decimal | None:
    if cost is None or rule is None:
        return None
    value = Decimal(str(rule["value"]))
    out = cost * (1 + value / 100) if rule["kind"] == "pct" else cost + value
    if rule.get("charm"):
        out = out.quantize(Decimal(1), rounding=ROUND_CEILING) - CENT
        if out < 0:
            out = Decimal(0)
    elif rule.get("round") is not None:
        out = out.quantize(Decimal(1).scaleb(-rule["round"]), rounding=ROUND_HALF_UP)
    return max(Decimal(0), out).quantize(SIX)


def markup(cost: Decimal | None, sell: Decimal | None) -> Decimal | None:
    if cost is None or sell is None or cost == 0:
        return None
    return (sell - cost) / cost * 100


# ---------------------------------------------------------------- checks


def continents(db: Session, iso: list[str]) -> dict[str, str]:
    if not iso:
        return {}
    return dict(
        db.execute(select(GeoCountry.iso2, GeoCountry.continent).where(GeoCountry.iso2.in_(iso)))
        .tuples()
        .all()
    )


def check_countries(db: Session, kind: str, countries: list[str]) -> None:
    """The rules for a catalogue's countries when they are picked one by one (single-country
    catalogues, and regional or global ones saved before regions)."""
    if kind == "single" and not countries:
        raise CatalogueError("A single-country catalogue needs at least one country.")
    if kind == "regional" and len(countries) < 2:
        raise CatalogueError("A regional catalogue has at least two countries.")
    if kind == "global":
        if len(countries) < 2:
            raise CatalogueError("A global catalogue has at least two countries.")
        if len(set(continents(db, countries).values())) < 2:
            raise CatalogueError("A global catalogue covers countries on more than one continent.")


# The platform (super admin) has no partner rate card: what it pays is its suppliers' live
# rate cards. Its catalogues are costed from those, as if they were one card.
PLATFORM_CARD = "platform"


@dataclass
class PlatformLine:
    """One line of the platform's rates: a supplier's rate in force for a country / network."""

    supplier_id: str
    country_iso2: str
    network: str
    mccmnc: str
    data_per_mb: Decimal | None
    sms: Decimal | None
    voice_mo: Decimal | None
    voice_mt: Decimal | None


@dataclass
class PlatformCard:
    """The platform's rates, read the way a partner rate card is: every active supplier's live
    rate card (its main type, travel) in force today. Nothing is stored; it is built on read,
    so a newly published supplier rate shows at once."""

    lines: list[PlatformLine]
    currency: str
    activated_at: Any = None
    id: str = PLATFORM_CARD
    version: int = 0
    name: str | None = "Live supplier rates"
    tenant_id: uuid.UUID | None = None
    status: str = "active"


def platform_card(db: Session) -> PlatformCard | None:
    """The live supplier rates, as the platform's card. Suppliers in a currency other than
    the one most of them use are left out (a catalogue is costed in one currency). None when no
    active supplier has a live rate."""
    per: dict[str, tuple[str, list[PlatformLine], Any]] = {}
    for sup in db.scalars(select(Supplier).where(Supplier.status == "active")):
        now = srates.effective(pr.supplier_cards(db, sup.id), date.today())
        if not now:
            continue
        lines = [
            PlatformLine(
                supplier_id=sup.id,
                country_iso2=e.line.country_iso2,
                network=e.line.network,
                mccmnc=e.line.mccmnc,
                **{r: getattr(e.line, r) for r in RATES},
            )
            for e in now.values()
        ]
        cards = {e.card for e in now.values()}
        currency = next(iter(cards)).currency
        when = max((c.published_at for c in cards if c.published_at), default=None)
        per[sup.id] = (currency, lines, when)
    if not per:
        return None
    counts: dict[str, int] = {}
    for cur, _, _ in per.values():
        counts[cur] = counts.get(cur, 0) + 1
    currency = max(sorted(counts), key=lambda c: counts[c])
    kept = [v for v in per.values() if v[0] == currency]
    return PlatformCard(
        lines=[ln for _, lines, _ in kept for ln in lines],
        currency=currency,
        activated_at=max((w for _, _, w in kept if w), default=None),
    )


def is_platform_card(card: Any) -> bool:
    return isinstance(card, PlatformCard)


def active_rate_card(db: Session, tenant_id: uuid.UUID) -> PartnerRateCard | PlatformCard | None:
    """The card an account's catalogues are costed from: its active partner rate card, or for
    the platform its suppliers' live rates."""
    t = db.get(Tenant, tenant_id)
    if t is not None and t.type is TenantType.PLATFORM:
        return platform_card(db)
    return pr.active_card(db, tenant_id)


# A killed catalogue is retired for good: off sale, out of every list, and kept only to be
# looked at (and copied) in its account's Killed section. Plans already sold on it keep working.
KILLED = "killed"


def list_catalogues(
    db: Session, tenant_id: uuid.UUID, *, killed: bool = False
) -> list[PartnerCatalogue]:
    """The account's catalogues; killed ones only when `killed` (then only those)."""
    is_killed = PartnerCatalogue.status == KILLED
    return list(
        db.scalars(
            select(PartnerCatalogue)
            .where(PartnerCatalogue.tenant_id == tenant_id, is_killed if killed else ~is_killed)
            .order_by(PartnerCatalogue.sort_order, PartnerCatalogue.name)
        )
    )


def recost(b: CatalogueBundle, avg: dict[str, Average] | None) -> None:
    """Take the bundle's cost again from the rate card; prices set by a rule follow."""
    b.cost = None if avg is None else bundle_cost(
        avg, b.service, b.data_amount, b.data_unit, b.voice_minutes, b.sms_count
    )  # fmt: skip
    if b.price_rule and b.cost is not None:
        b.price = price(b.cost, b.price_rule)


# ---------------------------------------------------------------- areas

LEGACY = ""  # the area of a regional or global catalogue saved before regions: all its countries


@dataclass
class Area:
    """A part of a catalogue sold on its own: a country (single), a region, or (LEGACY) the
    whole catalogue."""

    key: str
    name: str | None
    countries: list[str]


def areas_of(c: PartnerCatalogue) -> list[Area]:
    if c.kind == "single":
        return [Area(i, None, [i]) for i in c.countries or []]
    if c.areas:
        return [Area(str(a["id"]), a.get("name"), list(a.get("countries") or []))
                for a in c.areas]  # fmt: skip
    if c.kind == "custom":
        return []
    return [Area(LEGACY, None, list(c.countries or []))]


def area_of(c: PartnerCatalogue, key: str | None) -> Area | None:
    return next((a for a in areas_of(c) if a.key == (key or LEGACY)), None)


def area_countries(c: PartnerCatalogue, key: str | None) -> list[str]:
    a = area_of(c, key)
    return a.countries if a is not None else list(c.countries or [])


def _dec(v: Any) -> Decimal | None:
    return None if v is None else Decimal(str(v))


def area_cost(b: CatalogueBundle, key: str | None) -> Decimal | None:
    if not key:
        return b.cost
    return _dec(((b.area_prices or {}).get(key) or {}).get("cost"))


def area_price(b: CatalogueBundle, key: str | None) -> Decimal | None:
    """What the bundle sells for in an area (LEGACY / None: the bundle's own price)."""
    if not key:
        return b.price
    return _dec(((b.area_prices or {}).get(key) or {}).get("price"))


def area_fixed(b: CatalogueBundle, key: str) -> bool:
    return bool(((b.area_prices or {}).get(key) or {}).get("fixed"))


def area_off(b: CatalogueBundle, key: str | None) -> bool:
    """Switched off in this one country or region (the bundle stays on sale elsewhere)."""
    row = (b.area_prices or {}).get(key or "") or {}
    return bool(key) and bool(row.get("off") or row.get("gone"))


def area_gone(b: CatalogueBundle, key: str | None) -> bool:
    """Deleted from this one country or region (from All plans): never sold or listed there."""
    return bool(key) and bool(((b.area_prices or {}).get(key or "") or {}).get("gone"))


def reprice(b: CatalogueBundle, table: dict[str, CountryRate] | None, areas: list[Area]) -> None:
    """Cost the bundle again for each area from the rate table. An area's price is the one
    typed for it (fixed), else the bundle's rule on the area's cost, else the bundle's typed
    price. The bundle's own cost and (with a rule) price become the cheapest area's."""
    if not areas or areas[0].key == LEGACY:
        b.area_prices = None
        recost(b, averages(table, areas[0].countries) if table and areas else None)
        return
    old = b.area_prices or {}
    typed = None if b.price_rule else b.price
    out: dict[str, dict[str, Any]] = {}
    costs: list[Decimal] = []
    prices: list[Decimal] = []
    for a in areas:
        cost = None
        if table is not None and all(i in table for i in a.countries):
            cost = bundle_cost(averages(table, a.countries), b.service, b.data_amount,
                               b.data_unit, b.voice_minutes, b.sms_count)  # fmt: skip
        prev = old.get(a.key) or {}
        fixed = bool(prev.get("fixed")) and prev.get("price") is not None
        if fixed:
            p = _dec(prev["price"])
        elif b.price_rule:
            p = price(cost, b.price_rule)
        else:
            p = typed
        out[a.key] = {"cost": None if cost is None else str(cost),
                      "price": None if p is None else str(p), "fixed": fixed,
                      "off": bool(prev.get("off")), "gone": bool(prev.get("gone"))}  # fmt: skip
        if cost is not None:
            costs.append(cost)
        if p is not None:
            prices.append(p)
    b.area_prices = out
    b.cost = min(costs, default=None)
    if b.price_rule:
        b.price = min(prices, default=None)


# ---------------------------------------------------------------- default supplier per country


def supplier_key(c: PartnerCatalogue) -> str:
    return c.supplier_id or NO_SUPPLIER


def country_defaults(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    rows = db.scalars(select(CatalogueCountryDefault).where(
        CatalogueCountryDefault.tenant_id == tenant_id))  # fmt: skip
    return {r.country_iso2: r.supplier_id for r in rows}


def set_country_default(db: Session, tenant_id: uuid.UUID, iso2: str, supplier: str | None) -> None:
    """Make `supplier` (a supplier key, see supplier_key) the shop's pick for a country; None
    clears it."""
    row = db.get(CatalogueCountryDefault, (tenant_id, iso2))
    if supplier is None:
        if row is not None:
            db.delete(row)
        return
    if row is None:
        db.add(CatalogueCountryDefault(tenant_id=tenant_id, country_iso2=iso2,
                                       supplier_id=supplier))  # fmt: skip
    else:
        row.supplier_id = supplier
