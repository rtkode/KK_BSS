"""Rating: price every billable event once per commercial relationship (models/billing.py).

**Usage.** Each usage record (supplier CDR line, not superseded) is rated:

- level 0, always: the platform pays the supplier, at the supplier's rate card in force on the
  day of the event (for the SIM's supply type). Unmatched usage is still the platform's cost.
- partner levels, when the plan (or at least the SIM's holder) is known: each account in the
  plan's chain pays its parent, at the card the parent gave it, version in force at the event.

The quantity is the supplier's billed bytes when the CDR gives them (else the actual bytes),
rounded by the connection's rounding rule (settings.rounding: none, kb, mb; default none), in MB
of 1,048,576 bytes; voice in started minutes; SMS by count. A rate line is the country's line for
the record's MCCMNC, else its network, else the whole country. No line: the row is written as
missing_rate with no amount, and is tried again on the next run.

**Fixed charges.** The rate cards' fixed charges (services/charges.py) are rated the same way,
per level, when the plan is activated: eSIM activation + network fee (eSIM) or pSIM activation +
delivery for a SIM's first plan, the network fee (recharge) for a plan added to a SIM, the plan
charge for every plan; the monthly recharge charge once per SIM per calendar month with a plan in
force. Plans never activated (or cancelled) are not charged.

Every row has an idempotency key, so running again (or importing the same file again) never
adds a charge.
"""

from __future__ import annotations

import logging
import math
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import and_, delete, exists, select
from sqlalchemy.orm import Session

from app.models import (
    CustomerService,
    PartnerRateCard,
    RatedCharge,
    SimCard,
    SupplierConnection,
    Tenant,
    TenantType,
    UsageRecord,
)
from app.models.base import utcnow
from app.models.billing import UNITS
from app.models.supplier import DEFAULT_SUPPLY_TYPE
from app.services import charges as ch
from app.services import ledger
from app.services import partner_rates as pr
from app.services import supplier_rates as sr

log = logging.getLogger(__name__)

MB = 1024 * 1024
SIX = Decimal("0.000001")
RATE_FIELD = {"data": "data_per_mb", "voice": "voice_mo", "sms": "sms"}
ROUNDING = ("none", "kb", "mb")
# Charged once per SIM, with its first plan.
ACTIVATION_KINDS = ("esim_activation", "psim_activation", "psim_delivery", "network_fee_esim")
BATCH = 2000


# ---------------------------------------------------------------- the chain


def chain_ids(db: Session, tenant_id: uuid.UUID | None) -> list[str]:
    """The account and every account above it, up to (not including) the platform."""
    out: list[str] = []
    t = db.get(Tenant, tenant_id) if tenant_id else None
    while t is not None and t.type is not TenantType.PLATFORM and len(out) < 50:
        out.append(str(t.id))
        t = db.get(Tenant, t.parent_id) if t.parent_id else None
    return out


def chain_of(db: Session, s: CustomerService) -> list[uuid.UUID]:
    """The plan's chain as it was sold (kept on the plan; filled from today's tree once)."""
    if s.chain is None:
        s.chain = chain_ids(db, s.tenant_id)
    return [uuid.UUID(x) for x in s.chain]


def platform_id(db: Session) -> uuid.UUID | None:
    return db.scalar(select(Tenant.id).where(Tenant.type == TenantType.PLATFORM).limit(1))


# ---------------------------------------------------------------- helpers


def _utc(v: datetime) -> datetime:
    return v if v.tzinfo else v.replace(tzinfo=UTC)


def period_of(at: datetime) -> str:
    return f"{at.year:04d}-{at.month:02d}"


def quantity(u: UsageRecord, rounding: str = "none") -> tuple[Decimal, str]:
    """How much of the record is billed, and in what unit."""
    if u.usage_type == "voice":
        return Decimal(math.ceil((u.seconds or 0) / 60)), UNITS["voice"]
    if u.usage_type == "sms":
        return Decimal(u.events or 0), UNITS["sms"]
    b = u.bytes_billable if u.bytes_billable is not None else (u.bytes_total or 0)
    if rounding == "kb":
        b = math.ceil(b / 1024) * 1024
    elif rounding == "mb":
        b = math.ceil(b / MB) * MB
    return (Decimal(b) / Decimal(MB)).quantize(SIX, ROUND_HALF_UP), UNITS["data"]


def money(v: Decimal) -> Decimal:
    return v.quantize(SIX, ROUND_HALF_UP)


def card_line(lines: Iterable[Any], iso2: str | None, mccmnc: str | None, network: str | None,
              supplier_id: str | None = None) -> Any | None:  # fmt: skip
    """The rate line for a place: its MCCMNC's, else its network's, else the whole country's."""
    if not iso2:
        return None
    here = [
        ln
        for ln in lines
        if ln.country_iso2 == iso2
        and (supplier_id is None or getattr(ln, "supplier_id", None) in (None, supplier_id))
    ]
    if mccmnc:
        hit = next((ln for ln in here if ln.mccmnc == mccmnc), None)
        if hit is not None:
            return hit
    if network:
        low = network.strip().lower()
        hit = next((ln for ln in here if ln.network and ln.network.strip().lower() == low), None)
        if hit is not None:
            return hit
    return next((ln for ln in here if not ln.network and not ln.mccmnc), None)


@dataclass
class Result:
    usage_rated: int = 0
    rows: int = 0
    missing: int = 0
    unattributed: int = 0
    voided: int = 0
    adjustments: int = 0
    fixed_rows: int = 0
    notes: list[str] = field(default_factory=list)


class _Cache:
    """Cards and supplier rate tables used in one run."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.cards: dict[uuid.UUID, list[PartnerRateCard]] = {}
        self.supplier: dict[tuple[str, str, date], dict[Any, Any]] = {}
        self.supplier_cards: dict[str, list[Any]] = {}
        self.rounding: dict[str | None, str] = {}
        self.sims: dict[str, SimCard | None] = {}
        self.services: dict[str, CustomerService | None] = {}

    def card(self, tenant_id: uuid.UUID, at: datetime) -> PartnerRateCard | None:
        if tenant_id not in self.cards:
            self.cards[tenant_id] = list(self.db.scalars(
                select(PartnerRateCard).where(PartnerRateCard.tenant_id == tenant_id)))  # fmt: skip
        used = [c for c in self.cards[tenant_id] if c.activated_at is not None]
        for c in used:
            start = _utc(c.activated_at)  # type: ignore[arg-type]
            end = _utc(c.retired_at) if c.retired_at else None
            if start <= at and (end is None or at < end):
                return c
        return None

    def supplier_table(self, supplier_id: str, supply_type: str, on: date) -> dict[Any, Any]:
        k = (supplier_id, supply_type, on)
        if k not in self.supplier:
            if supplier_id not in self.supplier_cards:
                self.supplier_cards[supplier_id] = pr.supplier_cards(self.db, supplier_id)
            self.supplier[k] = sr.effective(self.supplier_cards[supplier_id], on,
                                            supply_type=supply_type)  # fmt: skip
        return self.supplier[k]

    def round_rule(self, connection_id: str | None) -> str:
        if connection_id not in self.rounding:
            c = self.db.get(SupplierConnection, connection_id) if connection_id else None
            r = str(((c.settings or {}) if c else {}).get("rounding") or "none")
            self.rounding[connection_id] = r if r in ROUNDING else "none"
        return self.rounding[connection_id]

    def sim(self, sim_id: str | None) -> SimCard | None:
        if not sim_id:
            return None
        if sim_id not in self.sims:
            self.sims[sim_id] = self.db.get(SimCard, sim_id)
        return self.sims[sim_id]

    def service(self, sid: str | None) -> CustomerService | None:
        if not sid:
            return None
        if sid not in self.services:
            self.services[sid] = self.db.get(CustomerService, sid)
        return self.services[sid]


def _existing(db: Session, keys: list[str]) -> set[str]:
    got: set[str] = set()
    for i in range(0, len(keys), 500):
        got |= set(db.scalars(select(RatedCharge.idempotency_key).where(
            RatedCharge.idempotency_key.in_(keys[i:i + 500]))))  # fmt: skip
    return got


# ---------------------------------------------------------------- usage


def _usage_rows(db: Session, c: _Cache, u: UsageRecord, platform: uuid.UUID
                ) -> tuple[list[RatedCharge], bool]:  # fmt: skip
    """The rows for one usage record, and whether its seller is known."""
    at = _utc(u.started_at)
    sim = c.sim(u.sim_id)
    typ = (sim.supply_type if sim else None) or DEFAULT_SUPPLY_TYPE
    qty, unit = quantity(u, c.round_rule(u.connection_id))
    svc_ = c.service(u.customer_service_id)
    if svc_ is not None:
        chain = chain_of(db, svc_)
        seller = svc_.tenant_id
    elif u.tenant_id is not None:  # no plan matched: bill the SIM's holder at import
        chain = [uuid.UUID(x) for x in chain_ids(db, u.tenant_id)]
        seller = u.tenant_id
    else:
        chain, seller = [], None
    field_ = RATE_FIELD.get(u.usage_type, "data_per_mb")
    base = dict(
        occurred_at=at, period=period_of(at), source="usage", kind=u.usage_type,
        usage_id=u.id, customer_service_id=svc_.id if svc_ else None, sim_id=u.sim_id,
        iccid=u.iccid, supplier_id=u.supplier_id, supply_type=typ, country_iso2=u.country_iso2,
        seller_id=seller, quantity=qty, unit=unit,
    )  # fmt: skip
    rows: list[RatedCharge] = []

    # Level 0: the platform pays the supplier.
    table = c.supplier_table(u.supplier_id, typ, at.date())
    hit = card_line([e.line for e in table.values()], u.country_iso2, u.mccmnc, u.network)
    eff = next((e for e in table.values() if e.line is hit), None) if hit is not None else None
    rate = getattr(hit, field_, None) if hit is not None else None
    rows.append(RatedCharge(
        **base, level=0, payer_id=platform, payee_supplier_id=u.supplier_id,
        unit_rate=rate, amount=money(qty * rate) if rate is not None else None,
        currency=(eff.card.currency if eff else None) or "USD",
        rate_card_id=eff.card.id if eff else None,
        rate_card_version=eff.card.version if eff else None,
        status="rated" if rate is not None else "missing_rate",
        idempotency_key=f"u:{u.id}:0",
        note=None if rate is not None else "No supplier rate for this place on that day.",
    ))  # fmt: skip

    # Partner levels: each account in the chain pays its parent, at the card it was given.
    n = len(chain)
    for i, payer in enumerate(chain):
        level = n - i
        payee = chain[i + 1] if i + 1 < n else platform
        card = c.card(payer, at)
        line = card_line(card.lines, u.country_iso2, u.mccmnc, u.network, u.supplier_id) \
            if card is not None else None  # fmt: skip
        rate = getattr(line, field_, None) if line is not None else None
        rows.append(RatedCharge(
            **base, level=level, payer_id=payer, payee_id=payee, unit_rate=rate,
            amount=money(qty * rate) if rate is not None else None,
            currency=card.currency if card else "USD",
            rate_card_id=card.id if card else None,
            rate_card_version=card.version if card else None,
            status="rated" if rate is not None else "missing_rate",
            idempotency_key=f"u:{u.id}:{level}",
            note=None if rate is not None else (
                "No rate card in use at the time." if card is None
                else "No rate on the card for this place."),
        ))  # fmt: skip
    return rows, seller is not None


def _retry_missing(db: Session, usage_ids: list[str] | None = None) -> int:
    """Rows with no rate, not on an invoice, are removed with their usage's other uninvoiced
    rows, so the usage is rated again (cards or rates may have been fixed since)."""
    q = select(RatedCharge.usage_id).where(
        RatedCharge.status == "missing_rate", RatedCharge.invoice_id.is_(None),
        RatedCharge.usage_id.is_not(None))  # fmt: skip
    if usage_ids is not None:
        q = q.where(RatedCharge.usage_id.in_(usage_ids or [""]))
    ids = list(set(db.scalars(q)))
    for i in range(0, len(ids), 500):
        db.execute(delete(RatedCharge).where(
            RatedCharge.usage_id.in_(ids[i:i + 500]),
            RatedCharge.invoice_id.is_(None)))  # fmt: skip
    return len(ids)


def _corrections(db: Session, res: Result) -> None:
    """Usage records replaced by a corrected one: void their rows not yet invoiced, and offset
    the invoiced ones with an adjustment in the current period."""
    rows = db.scalars(
        select(RatedCharge).where(
            RatedCharge.source == "usage", RatedCharge.status != "void",
            exists().where(and_(UsageRecord.id == RatedCharge.usage_id,
                                UsageRecord.superseded_by.is_not(None))),
        )
    ).all()  # fmt: skip
    now = utcnow()
    adj_keys = _existing(db, [f"adj:{r.id}" for r in rows if r.invoice_id])
    for r in rows:
        if r.invoice_id is None:
            r.status = "void"
            res.voided += 1
        elif f"adj:{r.id}" not in adj_keys and r.amount is not None:
            db.add(RatedCharge(
                occurred_at=now, period=period_of(now), source="adjustment", kind=r.kind,
                usage_id=r.usage_id, customer_service_id=r.customer_service_id, sim_id=r.sim_id,
                iccid=r.iccid, supplier_id=r.supplier_id, supply_type=r.supply_type,
                country_iso2=r.country_iso2, seller_id=r.seller_id, level=r.level,
                payer_id=r.payer_id, payee_id=r.payee_id, payee_supplier_id=r.payee_supplier_id,
                quantity=-r.quantity, unit=r.unit, unit_rate=r.unit_rate, amount=-r.amount,
                currency=r.currency, rate_card_id=r.rate_card_id,
                rate_card_version=r.rate_card_version, adjusts_id=r.id,
                idempotency_key=f"adj:{r.id}",
                note="Usage record corrected by the supplier after invoicing.",
            ))  # fmt: skip
            res.adjustments += 1


def rate_usage(db: Session, *, supplier_id: str | None = None, file_id: str | None = None,
               start: datetime | None = None, end: datetime | None = None,
               limit: int = 200_000) -> Result:  # fmt: skip
    """Rate usage records not rated yet (optionally one supplier, file or time range)."""
    res = Result()
    platform = platform_id(db)
    if platform is None:
        res.notes.append("No platform account.")
        return res
    _corrections(db, res)
    _retry_missing(db)
    db.flush()
    cache = _Cache(db)
    done = 0
    while done < limit:
        q = select(UsageRecord).where(
            UsageRecord.superseded_by.is_(None),
            UsageRecord.match_status != "mvno",  # billed with the subscription (mvno_usage)
            ~exists().where(and_(RatedCharge.usage_id == UsageRecord.id,
                                 RatedCharge.level == 0)),
        )  # fmt: skip
        if supplier_id:
            q = q.where(UsageRecord.supplier_id == supplier_id)
        if file_id:
            q = q.where(UsageRecord.file_id == file_id)
        if start is not None:
            q = q.where(UsageRecord.started_at >= start)
        if end is not None:
            q = q.where(UsageRecord.started_at < end)
        batch = db.scalars(q.order_by(UsageRecord.started_at).limit(BATCH)).all()
        if not batch:
            break
        new: list[RatedCharge] = []
        for u in batch:
            rows, known = _usage_rows(db, cache, u, platform)
            if not known:
                res.unattributed += 1
            new += rows
        have = _existing(db, [r.idempotency_key for r in new])
        for r in new:
            if r.idempotency_key in have:
                continue
            db.add(r)
            res.rows += 1
            res.missing += r.status == "missing_rate"
        res.usage_rated += len(batch)
        done += len(batch)
        db.flush()
        if len(batch) < BATCH:
            break
    return res


# ---------------------------------------------------------------- fixed charges


def _months(lo: datetime, hi: datetime) -> list[tuple[datetime, datetime]]:
    out = []
    m = datetime(lo.year, lo.month, 1, tzinfo=UTC)
    while m < hi:
        nxt = datetime(m.year + m.month // 12, m.month % 12 + 1, 1, tzinfo=UTC)
        out.append((max(m, lo), min(nxt, hi)))
        m = nxt
    return out


def _fixed_row(db: Session, c: _Cache, platform: uuid.UUID, s: CustomerService,
               sim: SimCard | None, chain: list[uuid.UUID], kind: str, at: datetime,
               key: str) -> list[RatedCharge]:  # fmt: skip
    """One fixed charge at every level of the plan's chain, where the card prices it."""
    typ = (sim.supply_type if sim else None) or DEFAULT_SUPPLY_TYPE
    sid = s.supplier_id or ""
    base = dict(
        occurred_at=at, period=period_of(at), source="activation" if kind in ACTIVATION_KINDS
        else "fixed", kind=kind, customer_service_id=s.id, sim_id=s.sim_id,
        iccid=s.iccid or (sim.iccid if sim else None), supplier_id=sid, supply_type=typ,
        country_iso2=(s.countries or [""])[0] or None, seller_id=s.tenant_id,
        quantity=Decimal(1), unit="each",
    )  # fmt: skip
    rows: list[RatedCharge] = []
    pol = ch.policy_on(db, sid, typ, at.date()) if sid else None
    amt = (pol.charges or {}).get(kind) if pol is not None else None
    if amt not in (None, ""):
        v = Decimal(str(amt))
        rows.append(RatedCharge(
            **base, level=0, payer_id=platform, payee_supplier_id=sid, unit_rate=v, amount=money(v),
            currency=pol.currency if pol else "USD", rate_card_id=pol.id if pol else None,
            idempotency_key=f"{key}:0",
        ))  # fmt: skip
    n = len(chain)
    for i, payer in enumerate(chain):
        level = n - i
        card = c.card(payer, at)
        if card is None:
            continue
        got = ch._charge(card, ch.skey(sid, typ), kind)
        if got is None:
            continue
        price = got[0]
        cur = ((card.charges or {}).get(ch.skey(sid, typ)) or {}).get("currency") or card.currency
        rows.append(RatedCharge(
            **base, level=level, payer_id=payer, payee_id=chain[i + 1] if i + 1 < n else platform,
            unit_rate=price, amount=money(price), currency=cur, rate_card_id=card.id,
            rate_card_version=card.version, idempotency_key=f"{key}:{level}",
        ))  # fmt: skip
    return rows


def rate_fixed(db: Session, start: date, end: date) -> Result:
    """Rate the fixed charges of plans activated in start..end (inclusive), and the monthly
    recharge charge for the months of that range."""
    res = Result()
    platform = platform_id(db)
    if platform is None:
        return res
    lo = datetime(start.year, start.month, start.day, tzinfo=UTC)
    hi = min(datetime(end.year, end.month, end.day, tzinfo=UTC) + timedelta(days=1),
             utcnow() + timedelta(seconds=1))  # fmt: skip
    if hi <= lo:
        return res
    cache = _Cache(db)
    services = list(db.scalars(
        select(CustomerService).where(
            CustomerService.status != "cancelled", CustomerService.activated_at.is_not(None),
            CustomerService.activated_at < hi)
        .order_by(CustomerService.activated_at)
    ))  # fmt: skip
    new: list[RatedCharge] = []
    for s in services:
        at = _utc(s.activated_at)  # type: ignore[arg-type]
        sim = cache.sim(s.sim_id)
        chain = chain_of(db, s)
        if lo <= at < hi:
            unit = s.sim_id or s.id
            new += _fixed_row(db, cache, platform, s, sim, chain, "plan_charge", at,
                              f"a:plan_charge:{s.id}")  # fmt: skip
            if s.parent_id is not None:
                new += _fixed_row(db, cache, platform, s, sim, chain, "network_fee_recharge", at,
                                  f"a:network_fee_recharge:{s.id}")  # fmt: skip
            else:
                psim = sim is not None and sim.form_factor == "psim"
                kinds = ("psim_activation", "psim_delivery") if psim \
                    else ("esim_activation", "network_fee_esim")  # fmt: skip
                for k in kinds:
                    new += _fixed_row(db, cache, platform, s, sim, chain, k, at, f"a:{k}:{unit}")
    for m_lo, m_hi in _months(lo, hi):
        seen: set[str] = set()
        for s in services:
            span = ch._span(s)
            if span is None or span[0] >= m_hi or span[1] < m_lo:
                continue
            key = s.sim_id or s.iccid or s.id
            if key in seen:
                continue
            seen.add(key)
            m = f"{m_lo.year:04d}-{m_lo.month:02d}"
            month_start = datetime(m_lo.year, m_lo.month, 1, tzinfo=UTC)
            new += _fixed_row(db, cache, platform, s, cache.sim(s.sim_id), chain_of(db, s),
                              "monthly_recharge", max(span[0], month_start),
                              f"m:{key}:{m}")  # fmt: skip
    have = _existing(db, [r.idempotency_key for r in new])
    for r in new:
        if r.idempotency_key not in have:
            have.add(r.idempotency_key)
            db.add(r)
            res.fixed_rows += 1
    db.flush()
    return res


def rate_period(db: Session, start: date, end: date) -> Result:
    """Everything billable in start..end: usage records and fixed charges."""
    lo, hi = day_bounds(start, end)
    res = rate_usage(db, start=lo, end=hi)
    fx = rate_fixed(db, start, end)
    res.fixed_rows = fx.fixed_rows
    ledger.sync_retail(db, lo, hi)
    return res


def after_import(db: Session, file_id: str) -> Result | None:
    """Rate a file's usage just after it was read (and this month's fixed charges). Never
    raises: a problem is logged and rating is tried again on the next run."""
    try:
        with db.begin_nested():
            res = rate_usage(db, file_id=file_id)
            today = utcnow().date()
            rate_fixed(db, date(today.year, today.month, 1), today)
        return res
    except Exception:
        log.exception("Rating after CDR import failed for file %s", file_id)
        return None


# ---------------------------------------------------------------- totals for pages


@dataclass
class Rated:
    cost: Decimal = Decimal(0)  # level 0: what the platform owes the supplier
    billed: Decimal = Decimal(0)  # level 1: what the partners under the platform owe it
    missing: int = 0
    currency: str | None = None


def _totals(db: Session, key: Any, cond: Any) -> dict[str, Rated]:
    from sqlalchemy import case, func

    rows = db.execute(
        select(key, RatedCharge.level, func.sum(RatedCharge.amount),
               func.sum(case((RatedCharge.status == "missing_rate", 1), else_=0)),
               func.min(RatedCharge.currency))
        .join(UsageRecord, UsageRecord.id == RatedCharge.usage_id)
        .where(cond, RatedCharge.level <= 1, RatedCharge.status != "void")
        .group_by(key, RatedCharge.level)
    ).all()  # fmt: skip
    out: dict[str, Rated] = {}
    for k, level, amount, missing, cur in rows:
        r = out.setdefault(k, Rated())
        if level == 0:
            r.cost += amount or 0
            r.currency = r.currency or cur
        else:
            r.billed += amount or 0
        r.missing += int(missing or 0)
    return out


def file_totals(db: Session, file_ids: list[str]) -> dict[str, Rated]:
    """Rated amounts of each file's usage (level 0 cost, level 1 billed)."""
    return _totals(db, UsageRecord.file_id, UsageRecord.file_id.in_(file_ids or [""]))


def record_totals(db: Session, usage_ids: list[str]) -> dict[str, Rated]:
    return _totals(db, UsageRecord.id, UsageRecord.id.in_(usage_ids or [""]))


def day_bounds(start: date, end: date) -> tuple[datetime, datetime]:
    return (datetime(start.year, start.month, start.day, tzinfo=UTC),
            datetime(end.year, end.month, end.day, tzinfo=UTC) + timedelta(days=1))  # fmt: skip


def unrated_count(db: Session, lo: datetime, hi: datetime) -> int:
    from sqlalchemy import func

    return int(db.scalar(
        select(func.count()).select_from(UsageRecord).where(
            UsageRecord.started_at >= lo, UsageRecord.started_at < hi,
            UsageRecord.superseded_by.is_(None), UsageRecord.match_status != "mvno",
            ~exists().where(and_(RatedCharge.usage_id == UsageRecord.id, RatedCharge.level == 0)))
    ) or 0)  # fmt: skip


# ---------------------------------------------------------------- a customer's usage


@dataclass
class PlanUsage:
    service_id: str
    plan: str
    iccid: str | None
    status: str
    records: int = 0
    mb: Decimal = Decimal(0)
    minutes: Decimal = Decimal(0)
    sms: Decimal = Decimal(0)
    countries: list[str] = field(default_factory=list)
    usage_amount: Decimal = Decimal(0)  # what the seller owes the account above for the usage
    fixed_amount: Decimal = Decimal(0)  # its fixed charges (activation, plan, monthly ...)
    currency: str | None = None
    last_used_at: datetime | None = None


def customer_usage(db: Session, customer_id: str) -> list[PlanUsage]:
    """Each of a customer's plans with its usage (from CDRs) and what the seller owes on it."""
    from sqlalchemy import func

    plans = list(db.scalars(
        select(CustomerService).where(CustomerService.customer_id == customer_id)
        .order_by(CustomerService.created_at.desc())))  # fmt: skip
    if not plans:
        return []
    ids = [p.id for p in plans]
    out = {p.id: PlanUsage(service_id=p.id, plan=p.plan_name, iccid=p.iccid, status=p.status)
           for p in plans}  # fmt: skip
    for sid, typ, n, b, sec, ev, last in db.execute(
        select(UsageRecord.customer_service_id, UsageRecord.usage_type, func.count(),
               func.sum(func.coalesce(UsageRecord.bytes_billable, UsageRecord.bytes_total)),
               func.sum(UsageRecord.seconds), func.sum(UsageRecord.events),
               func.max(UsageRecord.started_at))
        .where(UsageRecord.customer_service_id.in_(ids), UsageRecord.superseded_by.is_(None))
        .group_by(UsageRecord.customer_service_id, UsageRecord.usage_type)
    ).all():  # fmt: skip
        u = out[sid]
        u.records += n
        u.mb += (Decimal(b or 0) / Decimal(MB)).quantize(Decimal("0.001"))
        u.minutes += Decimal(math.ceil((sec or 0) / 60)) if typ == "voice" else 0
        u.sms += Decimal(ev or 0) if typ == "sms" else 0
        last = _utc(last) if last else None
        u.last_used_at = max(filter(None, [u.last_used_at, last]), default=None)
    for sid, iso in db.execute(
        select(UsageRecord.customer_service_id, UsageRecord.country_iso2).distinct()
        .where(UsageRecord.customer_service_id.in_(ids), UsageRecord.country_iso2.is_not(None))
    ).all():  # fmt: skip
        out[sid].countries.append(iso)
    sellers = {p.id: p.tenant_id for p in plans}
    for sid, payer, src, amount, cur in db.execute(
        select(RatedCharge.customer_service_id, RatedCharge.payer_id, RatedCharge.source,
               func.sum(RatedCharge.amount), func.min(RatedCharge.currency))
        .where(RatedCharge.customer_service_id.in_(ids), RatedCharge.status != "void",
               RatedCharge.level > 0)
        .group_by(RatedCharge.customer_service_id, RatedCharge.payer_id, RatedCharge.source)
    ).all():  # fmt: skip
        if payer != sellers.get(sid):
            continue
        u = out[sid]
        if src in ("usage", "adjustment"):
            u.usage_amount += amount or 0
        else:
            u.fixed_amount += amount or 0
        u.currency = u.currency or cur
    for u in out.values():
        u.countries.sort()
    return [out[i] for i in ids]
