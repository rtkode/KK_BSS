"""What subscribers of mobile plans (MVNO) used, read from supplier CDRs.

A usage record that belongs to a permanent SIM (`MvnoSim`) is marked "mvno" and tied to the
subscription on that SIM (`MvnoUsage`). It never goes through the travel rating:

- used in the plan's countries: taken from the month's allowance, and only shown;
- used anywhere else: roaming, priced at the partner's roaming rates on the next bill, one line
  per country and kind of use. Use with no roaming rate, or worth less than a cent so far, waits
  and is looked at again after the next file, when the rates are saved and when the bill is made.

A SIM is never given to a second subscriber, so use dated a little before the subscription
started (a clock running behind, a test file) is still that subscriber's.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.orm import Session

from app.models import (
    MvnoSim,
    MvnoSubscription,
    MvnoUsage,
    MvnoUsageCharge,
    SupplierCdrFile,
    UsageDaily,
    UsageRecord,
)
from app.models.base import utcnow
from app.services import mvno_billing as billing

MB = Decimal(1024 * 1024)
MILLI = Decimal("0.001")
MICRO = Decimal("0.000001")
BILLABLE = ("active", "past_due", "suspended")
# How far back records that had no SIM are looked at again (their SIM may be loaded since).
LOOK_BACK_DAYS = 100
LOOK_BACK_ROWS = 20_000
_INCOMING = re.compile(r"incoming|inbound|received|terminat|\bmtc?\b|\bin\b", re.I)
_TYPE_HEADS = {"usagetype", "servicetype", "recordtype", "eventtype", "calltype", "service",
               "traffictype", "type", "direction", "calldirection"}  # fmt: skip


# ---------------------------------------------------------------- whose usage it is


def find_sims(db: Session, supplier_id: str, recs: list[dict[str, Any]]) -> dict[str, MvnoSim]:
    """{event_key: SIM} by ICCID, else the supplier's IMSI, else its phone number."""
    iccids = {r["iccid"] for r in recs if r["iccid"]}
    imsis = {r["imsi"] for r in recs if r["imsi"]}
    numbers = {f"+{r['msisdn']}" for r in recs if r["msisdn"]}
    conds: list[Any] = []
    if iccids:
        conds.append(MvnoSim.iccid.in_(iccids))
    if imsis:
        conds.append(MvnoSim.imsi.in_(imsis))
    if numbers:
        conds.append(MvnoSim.msisdn.in_(numbers))
    if not conds:
        return {}
    sims = list(db.scalars(select(MvnoSim).where(
        MvnoSim.supplier_id == supplier_id, or_(*conds))))  # fmt: skip
    by_iccid = {s.iccid: s for s in sims}
    by_imsi = {s.imsi: s for s in sims if s.imsi}
    by_number = {s.msisdn: s for s in sims if s.msisdn}
    out = {}
    for r in recs:
        sim = (by_iccid.get(r["iccid"] or "") or by_imsi.get(r["imsi"] or "")
               or by_number.get(f"+{r['msisdn']}"))  # fmt: skip
        if sim is not None:
            out[r["event_key"]] = sim
    return out


def _naive(d: datetime) -> datetime:
    return billing.as_utc(d).replace(tzinfo=None)


def _kind(r: dict[str, Any]) -> tuple[str, Decimal]:
    """(kind of use, how much) of a record: MB, minutes or messages."""
    if r["usage_type"] == "data":
        used = r["bytes_billable"] if r.get("bytes_billable") is not None else r["bytes_total"]
        return "data_mb", (Decimal(used or 0) / MB).quantize(MICRO, ROUND_HALF_UP)
    if r["usage_type"] == "sms":
        return "sms", Decimal(r["events"] or 0)
    said = " ".join(str(v) for h, v in (r.get("raw") or {}).items()
                    if re.sub(r"[^a-z]", "", h.lower()) in _TYPE_HEADS)  # fmt: skip
    minutes = (Decimal(r["seconds"] or 0) / 60).quantize(MICRO, ROUND_HALF_UP)
    return ("call_in" if _INCOMING.search(said) else "call_out"), minutes


def links(db: Session, recs: list[tuple[dict[str, Any], MvnoSim]]) -> list[dict[str, Any]]:
    """The MvnoUsage rows for these records, and their shop (tenant_id) set on them. Records of
    a SIM nobody has subscribed with yet get none."""
    subs: dict[str, list[MvnoSubscription]] = defaultdict(list)
    ids = {sim.id for _, sim in recs}
    if ids:
        for s in db.scalars(select(MvnoSubscription).where(MvnoSubscription.sim_id.in_(ids))
                            .order_by(MvnoSubscription.created_at)):  # fmt: skip
            subs[s.sim_id or ""].append(s)
    out = []
    for r, sim in recs:
        mine = subs.get(sim.id)
        if not mine:
            continue
        before = [s for s in mine if _naive(s.created_at) <= _naive(r["started_at"])]
        s = before[-1] if before else mine[0]
        kind, quantity = _kind(r)
        iso = r["country_iso2"]
        r["tenant_id"] = s.tenant_id
        out.append({
            "usage_id": r["id"], "subscription_id": s.id, "supplier_id": r["supplier_id"],
            "used_at": r["started_at"], "country_iso2": iso, "kind": kind, "quantity": quantity,
            "roaming": bool(iso and iso not in (s.plan.get("countries") or [])),
            "usage_charge_id": None,
        })  # fmt: skip
    return out


def _match_again(db: Session, supplier_id: str) -> None:
    """Records read before their SIM or its subscriber was known (or before MVNO usage was
    matched at all)."""
    u = UsageRecord

    def ours(column: Any, value: Any) -> Any:
        return value.in_(select(column).where(
            MvnoSim.supplier_id == supplier_id, column.is_not(None)))  # fmt: skip

    rows = db.execute(
        select(u.id, u.supplier_id, u.event_key, u.iccid, u.imsi, u.msisdn, u.usage_type,
               u.started_at, u.country_iso2, u.bytes_total, u.bytes_billable, u.seconds, u.events,
               u.raw, u.match_status, u.partner_id, u.tenant_id, u.file_id)
        .outerjoin(MvnoUsage, MvnoUsage.usage_id == u.id)
        .where(u.supplier_id == supplier_id, u.match_status.in_(("unmatched", "mvno")),
               MvnoUsage.usage_id.is_(None), u.superseded_by.is_(None),
               u.started_at >= utcnow() - timedelta(days=LOOK_BACK_DAYS),
               or_(ours(MvnoSim.iccid, u.iccid), ours(MvnoSim.imsi, u.imsi),
                   ours(MvnoSim.msisdn, func.concat("+", u.msisdn))))
        .order_by(u.started_at.desc()).limit(LOOK_BACK_ROWS)
    ).mappings()  # fmt: skip
    recs = [dict(r) for r in rows]
    for i in range(0, len(recs), 1000):
        part = recs[i:i + 1000]  # fmt: skip
        sims = find_sims(db, supplier_id, part)
        found = [(r, sims[r["event_key"]]) for r in part if r["event_key"] in sims]
        new = links(db, found)
        for r, sim in found:
            if r["match_status"] == "mvno" and r["tenant_id"] is None:
                continue  # still a SIM without a subscriber
            db.execute(
                update(u).where(u.id == r["id"], u.started_at == r["started_at"])
                .values(match_status="mvno", partner_id=sim.partner_id, tenant_id=r["tenant_id"])
                .execution_options(synchronize_session=False))  # fmt: skip
            if r["match_status"] == "unmatched":
                db.execute(update(SupplierCdrFile).where(
                    SupplierCdrFile.id == r["file_id"], SupplierCdrFile.rows_unmatched > 0
                ).values(rows_unmatched=SupplierCdrFile.rows_unmatched - 1)
                    .execution_options(synchronize_session=False))  # fmt: skip
                db.execute(
                    update(UsageDaily).where(
                        UsageDaily.supplier_id == supplier_id,
                        UsageDaily.day == r["started_at"].date(),
                        UsageDaily.usage_type == r["usage_type"],
                        UsageDaily.country_iso2 == (r["country_iso2"] or ""),
                        UsageDaily.unmatched > 0,
                    ).values(unmatched=UsageDaily.unmatched - 1)
                    .execution_options(synchronize_session=False))  # fmt: skip
        if new:
            db.execute(mysql_insert(MvnoUsage).prefix_with("IGNORE"), new)


# ---------------------------------------------------------------- roaming, on the next bill


def _waiting(s_id: str) -> tuple[Any, ...]:
    return (MvnoUsage.subscription_id == s_id, MvnoUsage.roaming.is_(True),
            MvnoUsage.usage_charge_id.is_(None))  # fmt: skip


def price_roaming(db: Session, s: MvnoSubscription) -> None:
    """Put the subscription's roaming that isn't priced yet on lines for its next bill. The
    subscription must be locked. A line made here grows until it is billed, unless the price
    changed since."""
    if s.status not in BILLABLE:
        return
    groups = db.execute(
        select(MvnoUsage.country_iso2, MvnoUsage.kind, func.sum(MvnoUsage.quantity),
               func.max(MvnoUsage.used_at))
        .where(*_waiting(s.id)).group_by(MvnoUsage.country_iso2, MvnoUsage.kind)
        .order_by(MvnoUsage.country_iso2, MvnoUsage.kind)
    ).tuples().all()  # fmt: skip
    if not groups:
        return
    lines = {(x.country_iso2, x.kind, Decimal(x.unit_price)): x
             for x in billing.usage_waiting(db, s) if x.from_cdr}  # fmt: skip
    for iso, kind, more, last in groups:
        if iso is None:
            continue
        qty = Decimal(more).quantize(MILLI, ROUND_HALF_UP)
        use = billing.price_use(db, s, iso, kind, qty)
        if use is None:
            continue  # no roaming rate yet
        line = lines.get((iso, kind, use[0]))
        if line is not None:
            qty = Decimal(line.quantity) + qty
            use = billing.price_use(db, s, iso, kind, qty) or use
        price, amount, chain = use
        if line is None and amount <= 0 < price:
            continue  # less than a cent so far
        if line is None:
            line = MvnoUsageCharge(
                subscription_id=s.id, country_iso2=iso, kind=kind, unit_price=price,
                currency=s.currency, created_by="CDR", from_cdr=True, used_on=last.date(),
                quantity=qty, amount=amount, chain=chain)  # fmt: skip
            db.add(line)
        else:
            line.quantity, line.amount, line.chain = qty, amount, chain
            line.used_on = max(line.used_on, last.date())
        db.flush()
        db.execute(update(MvnoUsage).where(
            *_waiting(s.id), MvnoUsage.country_iso2 == iso, MvnoUsage.kind == kind
        ).values(usage_charge_id=line.id))  # fmt: skip
        billing.event(db, s, "roaming", f"Roaming in {iso} from the supplier's usage file:"
                      f" {billing.cash(amount, s.currency)} so far, on the next bill.")  # fmt: skip
    db.flush()


def price_supplier(db: Session, supplier_id: str) -> None:
    """Price what waits for every subscriber of a supplier (a new file, or new rates)."""
    ids = db.scalars(
        select(MvnoUsage.subscription_id).distinct()
        .join(MvnoSubscription, MvnoSubscription.id == MvnoUsage.subscription_id)
        .where(MvnoUsage.supplier_id == supplier_id, MvnoUsage.roaming.is_(True),
               MvnoUsage.usage_charge_id.is_(None), MvnoSubscription.status.in_(BILLABLE))
        .order_by(MvnoUsage.subscription_id)
    ).all()  # fmt: skip
    for sid in ids:
        s = billing.lock(db, sid)
        if s is not None:
            price_roaming(db, s)


def after_import(db: Session, supplier_id: str) -> None:
    _match_again(db, supplier_id)
    price_supplier(db, supplier_id)


# ---------------------------------------------------------------- shown to people


@dataclass
class Month:
    """What was used of the monthly allowance, and abroad."""

    start: datetime | None = None
    end: datetime | None = None
    data_mb: Decimal = Decimal(0)
    minutes: Decimal = Decimal(0)
    sms: Decimal = Decimal(0)
    last_used_at: datetime | None = None
    # Use abroad with no roaming rate: it can't be billed until the platform adds one.
    unpriced: list[str] = field(default_factory=list)


def month_of(s: MvnoSubscription, now: datetime) -> tuple[datetime | None, datetime | None]:
    """The month of the allowance now running: a term of 3, 6 or 12 months has one after the
    other. For a subscription that is over, its last one."""
    if s.period_start is None or s.period_end is None:
        return None, None
    begin, over = billing.as_utc(s.period_start), billing.as_utc(s.period_end)
    if now < begin:  # renewed early: the month before the new period still runs
        return billing.add_months(begin, -1, s.anchor_day), begin
    start, end = begin, over
    for n in range(1, s.term + 1):
        end = min(billing.add_months(begin, n, s.anchor_day), over)
        if now < end or end >= over:
            break
        start = end
    return start, end


def month(db: Session, s: MvnoSubscription, now: datetime | None = None) -> Month:
    start, end = month_of(s, now or utcnow())
    m = Month(start=start, end=end)
    m.last_used_at = db.scalar(
        select(func.max(MvnoUsage.used_at)).where(MvnoUsage.subscription_id == s.id))  # fmt: skip
    if m.last_used_at is None:
        return m
    q = select(MvnoUsage.kind, func.sum(MvnoUsage.quantity)).where(
        MvnoUsage.subscription_id == s.id, MvnoUsage.roaming.is_(False))  # fmt: skip
    # The first month also takes what is dated before the start (see the note at the top).
    if start is not None and s.started_at is not None and start > billing.as_utc(s.started_at):
        q = q.where(MvnoUsage.used_at >= start)
    got: dict[str, Decimal] = {k: Decimal(n) for k, n in db.execute(
        q.group_by(MvnoUsage.kind)).tuples()}  # fmt: skip
    m.data_mb = got.get("data_mb", Decimal(0)).quantize(MILLI, ROUND_HALF_UP)
    calls = got.get("call_out", Decimal(0)) + got.get("call_in", Decimal(0))
    m.minutes = calls.quantize(MILLI, ROUND_HALF_UP)
    m.sms = got.get("sms", Decimal(0))
    m.unpriced = _unpriced(db, s)
    return m


def _unpriced(db: Session, s: MvnoSubscription) -> list[str]:
    rows = db.execute(select(MvnoUsage.country_iso2, MvnoUsage.kind).distinct().where(
        *_waiting(s.id))).tuples()  # fmt: skip
    return sorted({iso for iso, kind in rows
                   if iso and billing.price_use(db, s, iso, kind, Decimal(1)) is None})  # fmt: skip


def roaming_lines(rows: Iterable[MvnoUsageCharge]) -> list[dict[str, Any]]:
    """Use abroad waiting for the next bill, for the customer's page."""
    return [{"country": u.country_iso2, "kind": u.kind, "quantity": float(u.quantity),
             "unit_price": float(u.unit_price), "amount": float(u.amount),
             "used_on": u.used_on.isoformat()}
            for u in sorted(rows, key=lambda x: (x.used_on, x.country_iso2, x.kind))]  # fmt: skip
