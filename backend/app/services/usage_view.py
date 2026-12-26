"""Usage read from supplier CDRs, summed for a page: a sync, a file, a partner, a customer.

Totals are data (bytes), call seconds and SMS. With cost=True (the platform's own pages only)
each group is also priced: the supplier's own charge when the CDR carries one (Roamability
ResellerCharge), else the supplier's rate card in force that day (data per MB, voice MO per
minute, SMS each). What a partner pays its parent is worked out by billing, not here, so cost is
never shown to partners.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import Session

from app.models import SupplierRateCard, UsageRecord
from app.services import supplier_rates as rates

MB = Decimal(1024 * 1024)
CENT = Decimal("0.0001")


@dataclass
class Totals:
    records: int = 0
    unmatched: int = 0
    bytes_total: int = 0
    seconds: int = 0
    sms: int = 0
    # Supplier cost by currency, and records no rate or charge could price.
    cost: dict[str, Decimal] = field(default_factory=dict)
    unpriced: int = 0
    countries: dict[str, dict[str, int]] = field(default_factory=dict)

    def out(self, *, cost: bool, countries: bool = False) -> dict[str, Any]:
        d: dict[str, Any] = {
            "records": self.records, "unmatched": self.unmatched,
            "bytes_total": self.bytes_total, "seconds": self.seconds, "sms": self.sms,
        }  # fmt: skip
        if cost:
            d["cost"] = [{"currency": c, "amount": a.quantize(CENT)}
                         for c, a in sorted(self.cost.items())]  # fmt: skip
            d["unpriced"] = self.unpriced
        if countries:
            d["countries"] = sorted(
                ({"country_iso2": k or None, **v} for k, v in self.countries.items()),
                key=lambda x: (-x["bytes_total"], -x["seconds"], -x["records"]),
            )
        return d


@dataclass
class Gap:
    """Usage of one supplier, country and type that no rate (or CDR charge) priced."""

    supplier_id: str
    country_iso2: str | None
    usage_type: str
    records: int = 0
    bytes_total: int = 0
    seconds: int = 0
    sms: int = 0
    first_day: date | None = None
    last_day: date | None = None
    # no_country (no country known for it), no_rate (the supplier has no rate for the
    # country that day), no_service_rate (a rate line, but not for this type)
    reason: str = "no_rate"
    networks: set[str] = field(default_factory=set)

    def add(self, n: int, bytes_: int, secs: int, sms: int, day_: date, mccmnc: str | None,
            reason: str) -> None:  # fmt: skip
        self.records += n
        self.bytes_total += bytes_
        self.seconds += secs
        self.sms += sms
        self.first_day = min(self.first_day or day_, day_)
        self.last_day = max(self.last_day or day_, day_)
        self.reason = reason
        if mccmnc:
            self.networks.add(mccmnc)


def unpriced(db: Session, conds: list[ColumnElement[bool]]) -> list[Gap]:
    """What in the matching records has no rate, per supplier, country and usage type."""
    gaps: dict[tuple[str, str, str], Gap] = {}
    usage(db, conds, cost=True, gaps=gaps)
    return sorted(gaps.values(), key=lambda g: (-g.records, g.country_iso2 or "", g.usage_type))


class _Rates:
    """Supplier rate lines in force on a day, cached per supplier and day."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.cards: dict[str, list[SupplierRateCard]] = {}
        self.state: dict[tuple[str, date], dict[rates.Key, rates.Effective]] = {}

    def line(self, supplier_id: str, day: date, iso2: str | None, mccmnc: str | None
             ) -> rates.Effective | None:  # fmt: skip
        if not iso2:
            return None
        if supplier_id not in self.cards:
            self.cards[supplier_id] = list(self.db.scalars(
                select(SupplierRateCard).where(SupplierRateCard.supplier_id == supplier_id)
            ))  # fmt: skip
        k = (supplier_id, day)
        if k not in self.state:
            self.state[k] = rates.effective(self.cards[supplier_id], day)
        lines = [(key, e) for key, e in self.state[k].items() if key[0] == iso2]
        for key, e in lines:  # the network first, then the country's own line
            if mccmnc and key[1] == mccmnc:
                return e
        for key, e in lines:
            if not key[1] and not key[2]:
                return e
        return lines[0][1] if lines else None


def _price(e: rates.Effective, kind: str, bytes_: int, seconds: int, sms: int) -> Decimal | None:
    ln = e.line
    if kind == "data":
        return None if ln.data_per_mb is None else Decimal(bytes_) / MB * ln.data_per_mb
    if kind == "voice":
        return None if ln.voice_mo is None else Decimal(seconds) / 60 * ln.voice_mo
    return None if ln.sms is None else Decimal(sms) * ln.sms


def usage(
    db: Session,
    conds: list[ColumnElement[bool]],
    *,
    by: Any = None,
    cost: bool = False,
    countries: bool = False,
    gaps: dict[tuple[str, str, str], Gap] | None = None,
) -> dict[Any, Totals]:
    """Totals of the matching (not superseded) records, per value of `by` (one key None when
    by is None). Always filter on started_at or file_id: the table is big."""
    u = UsageRecord
    keys = [by] if by is not None else []
    day = func.date(u.started_at)
    charged = u.supplier_charge.is_not(None)
    # Permanent SIMs are paid for with their package, so no per-MB rate is expected.
    mvno = u.match_status == "mvno"
    q = (
        select(
            *keys, u.supplier_id, day, u.usage_type, u.country_iso2, u.mccmnc, charged, mvno,
            func.count(), func.sum(u.match_status == "unmatched"),
            func.coalesce(func.sum(func.coalesce(u.bytes_billable, u.bytes_total)), 0),
            func.coalesce(func.sum(u.bytes_total), 0), func.coalesce(func.sum(u.seconds), 0),
            func.coalesce(func.sum(u.events), 0), func.sum(u.supplier_charge),
        )
        .where(u.superseded_by.is_(None), *conds)
        .group_by(*keys, u.supplier_id, day, u.usage_type, u.country_iso2, u.mccmnc, charged,
                  mvno)
    )  # fmt: skip
    out: dict[Any, Totals] = {}
    priced = _Rates(db) if cost else None
    for row in db.execute(q):
        k = row[0] if keys else None
        (sid, d, kind, iso2, mccmnc, has_charge, is_mvno, n, unm, billed, total, secs, events,
         charge) = row[len(keys):]  # fmt: skip
        day_ = d if isinstance(d, date) else date.fromisoformat(str(d))
        t = out.setdefault(k, Totals())
        n, secs, events = int(n), int(secs), int(events)
        t.records += n
        t.unmatched += int(unm or 0)
        t.bytes_total += int(total)
        t.seconds += secs
        t.sms += events if kind == "sms" else 0
        if countries:
            c = t.countries.setdefault(iso2 or "", {"records": 0, "bytes_total": 0,
                                                    "seconds": 0, "sms": 0})  # fmt: skip
            c["records"] += n
            c["bytes_total"] += int(total)
            c["seconds"] += secs
            c["sms"] += events if kind == "sms" else 0
        if priced is None:
            continue
        if has_charge:
            line = priced.line(sid, day_, iso2, mccmnc)
            cur = line.card.currency if line else "USD"
            t.cost[cur] = t.cost.get(cur, Decimal(0)) + Decimal(charge or 0)
            continue
        line = priced.line(sid, day_, iso2, mccmnc)
        amount = _price(line, kind, int(billed), secs, events) if line else None
        if amount is None or line is None:
            if is_mvno:
                continue
            t.unpriced += n
            if gaps is not None:
                g = gaps.setdefault((sid, iso2 or "", kind), Gap(sid, iso2 or None, kind))
                g.add(n, int(total), secs, events if kind == "sms" else 0, day_, mccmnc,
                      "no_country" if not iso2 else "no_rate" if line is None
                      else "no_service_rate")  # fmt: skip
            continue
        t.cost[line.card.currency] = t.cost.get(line.card.currency, Decimal(0)) + amount
    return out


def one(db: Session, conds: list[ColumnElement[bool]], *, cost: bool = False,
        countries: bool = False) -> Totals:  # fmt: skip
    return usage(db, conds, cost=cost, countries=countries).get(None) or Totals()
