"""A reseller's SIM is installed: its plan starts and the resellers earn their commission.

A voucher SIM counts as active once it is installed on a device. We learn that in one of three
ways, whichever comes first:
  * the supplier's SIM details say so (an EID on the profile, or a profile state such as
    installed / enabled): check_installed(), run from the stock page, and by the worker for SIMs
    whose voucher was printed,
  * the supplier's usage files (CDRs) show the SIM in use: after_import(),
  * someone above the reseller marks it installed by hand: activate(how="manual").

activate() then
  * marks the SIM installed and active,
  * starts its bound plan as a customer service of the account whose catalogue it is (a
    "voucher customer" stands in for the buyer, who is unknown), with any bonus data,
  * records each reseller's commission, from the reseller holding the SIM up to the last
    reseller under that account, each at its own rate and owed by the account above it.
It runs once per SIM: an installed SIM is left alone.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    CatalogueBundle,
    Customer,
    CustomerService,
    ResellerCommission,
    SimCard,
    SimEvent,
    Tenant,
    TenantProfile,
    TenantType,
    UsageRecord,
)
from app.models.supplier import new_id
from app.services import catalogues as cat
from app.services import rating
from app.services import reseller_stock as stock
from app.services.fulfilment import data_mb

log = logging.getLogger(__name__)
CENT4 = Decimal("0.0001")
# Profile states that mean "on a device" (not "active", which suppliers use for provisioned SIMs,
# nor "released", which means ready to download).
INSTALLED_STATES = {"installed", "enabled", "disabled", "downloaded", "in_use", "inuse"}
_STATE_KEYS = ("state", "status", "profilestate", "profilestatus", "esimstatus", "esimstate")


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


@dataclass
class Activated:
    sim_id: str
    iccid: str
    service_id: str | None
    commissions: list[ResellerCommission]


def _voucher_customer(db: Session, owner: uuid.UUID, sim: SimCard) -> Customer:
    """The stand-in for whoever bought the voucher: one per SIM, in the selling account."""
    email = f"voucher-{sim.iccid}@vouchers.invalid"
    found = db.scalar(select(Customer).where(Customer.tenant_id == owner, Customer.email == email))
    if found is not None:
        return found
    c = Customer(
        id=new_id(),
        tenant_id=owner,
        email=email,
        first_name="Voucher",
        last_name=sim.iccid[-6:],
        extra={"voucher": True, "iccid": sim.iccid},
    )
    db.add(c)
    db.flush()
    return c


def _chain(db: Session, holder: Tenant) -> list[Tenant]:
    """The resellers from the one holding the SIM up to the last one under a non-reseller."""
    out: list[Tenant] = []
    t: Tenant | None = holder
    while t is not None and t.type is TenantType.RESELLER and len(out) < 50:
        out.append(t)
        t = db.get(Tenant, t.parent_id) if t.parent_id else None
    return out


def commission_for(
    p: TenantProfile | None, price: Decimal | None
) -> tuple[str, Decimal, Decimal] | None:
    """(kind, rate, amount) a reseller earns on a plan sold at price; None for no commission."""
    if p is None or not p.commission_type:
        return None
    if p.commission_type == "percent":
        rate = p.commission_pct or Decimal(0)
        amount = (price or Decimal(0)) * rate / 100
    else:
        rate = p.commission_amount or Decimal(0)
        amount = rate
    return p.commission_type, rate, amount.quantize(CENT4, rounding=ROUND_HALF_UP)


def activate(
    db: Session,
    sim: SimCard,
    *,
    how: str,
    actor: str,
    at: datetime | None = None,
    bonus_pct: Decimal | None = None,
) -> Activated | None:
    """Mark a reseller's SIM installed and start its plan. None if it already was, or if no
    reseller holds it."""
    if sim.installed_at is not None:
        return None
    holder = db.get(Tenant, sim.partner_id) if sim.partner_id else None
    if holder is None or holder.type is not TenantType.RESELLER:
        return None
    at = at or _now()
    before = sim.status
    sim.installed_at = at
    if sim.status in ("available", "reserved", "assigned"):
        sim.status, sim.status_changed_at = "active", at
    sim.assigned_at = sim.assigned_at or at
    sim.activated_at = sim.activated_at or at
    db.add(
        SimEvent(
            id=new_id(),
            sim_id=sim.id,
            at=at,
            action="installed",
            from_status=before,
            to_status=sim.status,
            changes={"how": how},
            note=f"Installed ({how})",
            actor=actor,
        )
    )
    service: CustomerService | None = None
    price: Decimal | None = None
    currency: str | None = None
    name = "No plan"
    b = db.get(CatalogueBundle, sim.plan_bundle_id) if sim.plan_bundle_id else None
    if b is not None:
        owner = stock.owner_of(db, holder)
        c = b.catalogue
        area_name = stock._named(db, stock._area_names(c)).get(sim.plan_area, sim.plan_area)
        name = stock.plan_name(b, area_name if sim.plan_area else "")
        price = cat.area_price(b, sim.plan_area or None)
        op = db.get(TenantProfile, owner)
        currency = op.currency if op else None
        mb = data_mb(b)
        from app.services import reseller_offers

        bonus = bonus_pct if bonus_pct is not None else reseller_offers.bonus_for(db, holder, sim)
        if mb is not None and bonus:
            mb = (mb * (100 + bonus) / 100).quantize(Decimal("0.01"))
        customer = _voucher_customer(db, owner, sim)
        service = CustomerService(
            id=str(uuid.uuid4()),
            tenant_id=owner,
            customer_id=customer.id,
            sim_id=sim.id,
            iccid=sim.iccid,
            msisdn=sim.msisdn,
            catalogue_id=c.id,
            bundle_id=b.id,
            supplier_id=c.supplier_id or sim.supplier_id,
            plan_name=name + (f" (+{bonus.normalize():f} % bonus)" if bonus else ""),
            service=b.service,
            data_mb=mb,
            data_unlimited=b.data_unlimited,
            voice_minutes=b.voice_minutes if b.service == "full" else None,
            sms_count=b.sms_count if b.service == "full" else None,
            validity_days=b.validity_days,
            countries=cat.area_countries(c, sim.plan_area or None),
            status="active",
            issued_at=at,
            activated_at=at,
            expires_at=at + timedelta(days=b.validity_days),
            billing_type=b.billing_type,
            billing_period=b.billing_period,
            chain=rating.chain_ids(db, owner),
        )
        db.add(service)
        db.flush()
        # Usage already read for this SIM now belongs to the plan.
        db.execute(
            update(UsageRecord)
            .where(UsageRecord.sim_id == sim.id, UsageRecord.customer_service_id.is_(None))
            .values(customer_service_id=service.id)
        )
    lines: list[ResellerCommission] = []
    for r in _chain(db, holder):
        got = commission_for(db.get(TenantProfile, r.id), price)
        if got is None or r.parent_id is None:
            continue
        kind, rate, amount = got
        row = ResellerCommission(
            reseller_id=r.id,
            payer_id=r.parent_id,
            sim_id=sim.id,
            iccid=sim.iccid,
            service_id=service.id if service else None,
            bundle_id=b.id if b else None,
            plan_name=name,
            price=price,
            currency=currency,
            kind=kind,
            rate=rate,
            amount=amount,
            earned_at=at,
            status="earned",
        )
        db.add(row)
        lines.append(row)
    db.flush()
    return Activated(sim.id, sim.iccid, service.id if service else None, lines)


def activate_iccids(
    db: Session, below: Iterable[uuid.UUID], iccids: list[str], *, how: str, actor: str
) -> tuple[list[Activated], list[str]]:
    """Activate SIMs by ICCID among the stock of the given resellers. Returns (done, problems)."""
    scope = set(below)
    done: list[Activated] = []
    problems: list[str] = []
    for ic in dict.fromkeys(iccids):
        sim = db.scalar(select(SimCard).where(SimCard.iccid == ic))
        if sim is None or sim.partner_id not in scope:
            problems.append(f"{ic}: not in this reseller's stock.")
            continue
        if sim.installed_at is not None:
            problems.append(f"{ic}: already installed.")
            continue
        if sim.status not in ("available", "reserved", "assigned", "active"):
            problems.append(f"{ic}: {sim.status}.")
            continue
        got = activate(db, sim, how=how, actor=actor)
        if got is not None:
            done.append(got)
    return done, problems


# ---------------------------------------------------------------- learning it from suppliers


def after_import(db: Session, file_id: str) -> int:
    """SIMs of resellers seen in use in a usage file are installed. Never raises."""
    try:
        with db.begin_nested():
            ids = set(
                db.scalars(
                    select(UsageRecord.sim_id).where(
                        UsageRecord.file_id == file_id, UsageRecord.sim_id.is_not(None)
                    )
                )
            )
            n = 0
            for sid in ids:
                sim = db.get(SimCard, sid)
                if sim is not None and sim.installed_at is None:
                    first = db.scalar(
                        select(UsageRecord.started_at)
                        .where(UsageRecord.sim_id == sid)
                        .order_by(UsageRecord.started_at)
                        .limit(1)
                    )
                    if activate(db, sim, how="usage", actor="system", at=first) is not None:
                        n += 1
            return n
    except Exception:
        log.exception("Reseller activation after CDR import failed for file %s", file_id)
        return 0


def _walk(data: Any) -> Iterable[tuple[str, Any]]:
    if isinstance(data, dict):
        for k, v in data.items():
            yield str(k), v
            yield from _walk(v)
    elif isinstance(data, list):
        for v in data:
            yield from _walk(v)


def looks_installed(data: Any) -> bool:
    """Whether a supplier's SIM details say the eSIM is on a device: an EID, or a profile
    state like installed / enabled / in use."""
    for k, v in _walk(data):
        key = k.lower().replace("_", "").replace(" ", "")
        if key in ("eid", "deviceeid") and isinstance(v, str) and len(v.strip()) >= 20:
            return True
        state = v.strip().lower().replace(" ", "_") if isinstance(v, str) else ""
        if key in _STATE_KEYS and state in INSTALLED_STATES:
            return True
    return False


@dataclass
class CheckResult:
    checked: int
    installed: list[Any]  # what `start` returned: Activated for resellers
    failed: int
    no_api: list[str]  # supplier names that can't be asked


def check_installed(
    db: Session,
    settings: Settings,
    sims: list[SimCard],
    *,
    actor: str,
    start: Callable[..., Any] = activate,
) -> CheckResult:
    """Ask each SIM's supplier whether it is installed; activate those that are. `start` is what
    activates one (promotional eSIMs have their own)."""
    from app.services import supplier_api

    res = CheckResult(0, [], 0, [])
    no_api: set[str] = set()
    for sim in sims:
        if sim.installed_at is not None:
            continue
        try:
            c, key = supplier_api.connection_for(db, sim.supplier_id, "sim_details")
        except supplier_api.NoConnection:
            no_api.add(sim.supplier.name if sim.supplier else sim.supplier_id)
            continue
        out = supplier_api.run(
            db, settings, c, key, {"iccid": sim.iccid}, actor_email=actor, source="system",
            tenant_id=sim.partner_id or sim.tenant_id,
        )  # fmt: skip
        res.checked += 1
        if not out.result.ok:
            res.failed += 1
            continue
        if looks_installed(out.result.data):
            got = start(db, sim, how="supplier", actor=actor)
            if got is not None:
                res.installed.append(got)
        if sim.eid is None and isinstance(out.result.data, dict):
            eid = next((v for k, v in _walk(out.result.data) if k.lower() == "eid" and v), None)
            if isinstance(eid, str):
                sim.eid = eid[:32]
    res.no_api = sorted(no_api)
    db.flush()
    return res
