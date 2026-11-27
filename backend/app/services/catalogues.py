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
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CatalogueBundle, GeoCountry, PartnerCatalogue, PartnerRateCard
from app.services import partner_rates as pr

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


def base_rates(card: PartnerRateCard) -> dict[str, dict[str, CountryRate]]:
    """{supplier id ("" when not tied to one): {country: its rates}} from a rate card."""
    grouped: dict[str, dict[str, dict[str, list[Any]]]] = {}
    for ln in card.lines:
        sells = pr.sells_of(ln)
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
    if kind == "single" and len(countries) != 1:
        raise CatalogueError("A single-country catalogue has exactly one country.")
    if kind == "regional" and len(countries) < 2:
        raise CatalogueError("A regional catalogue has at least two countries.")
    if kind == "global":
        if len(countries) < 2:
            raise CatalogueError("A global catalogue has at least two countries.")
        if len(set(continents(db, countries).values())) < 2:
            raise CatalogueError("A global catalogue covers countries on more than one continent.")


def active_rate_card(db: Session, tenant_id: uuid.UUID) -> PartnerRateCard | None:
    return pr.active_card(db, tenant_id)


def list_catalogues(db: Session, tenant_id: uuid.UUID) -> list[PartnerCatalogue]:
    return list(
        db.scalars(
            select(PartnerCatalogue)
            .where(PartnerCatalogue.tenant_id == tenant_id)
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
