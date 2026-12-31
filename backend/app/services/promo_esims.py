"""Promotional eSIMs: a partner gives eSIMs to a brand, which hands them out as QR coupons.

**Issue.** The partner picks a brand, one of its own plans, how many eSIMs and how long they may
wait. The eSIMs leave its free stock (status "reserved") with the plan bound to them, so no shop
sale, reseller or withdrawal can take them. Each gets its own QR code.

**The QR code** holds a link (/store-api/v1/claim/<token>), not the activation code itself: a
printed activation code would go on installing after the eSIM was taken back. The page behind the
link shows the activation code when its button is pressed ("opened"), as long as the eSIM is out.

**Activation** is noticed as for reseller vouchers (services/reseller_activation.py): the
supplier says the eSIM is on a device, it shows up in a usage file, or someone marks it by hand.
Then the SIM is active, its plan starts, and the sale is kept as an order of 0 (channel "promo"):
the partner's own reports count what it pays for the plan as a cost with no revenue, while the
accounts above bill the partner as for any other sale.

**The end.** Unused eSIMs past the issue's end day are "expired": their QR codes stop working and
the partner is alerted. It then takes them back into stock, or gives the brand more time. Taking
back early is possible too. An eSIM whose code was already shown to someone may still be
installed by them, so those are only taken back when asked for on purpose.
"""

from __future__ import annotations

import logging
import secrets
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, and_, case, func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    CatalogueBundle,
    Customer,
    CustomerService,
    PromoEsim,
    PromoEsimBatch,
    SimCard,
    SimEvent,
    StoreOrder,
    Tenant,
    TenantStatus,
    TenantType,
    UsageRecord,
)
from app.models.base import utcnow
from app.models.supplier import new_id
from app.services import catalogues as cat
from app.services import charges, finance, payments, rating, reseller_activation, wallets
from app.services import partner_rates as pr
from app.services import reseller_stock as stock
from app.services.fulfilment import data_mb
from app.services.partners import log_sims

log = logging.getLogger(__name__)
CHUNK = 1000
MAX_ISSUE = 5000
# On the rate card, what an eSIM's first plan costs on top of the plan itself.
FEES = ("plan_charge", "esim_activation", "network_fee_esim")
STATES = ("issued", "opened", "activated", "expired", "returned")


class PromoError(ValueError):
    pass


# ---------------------------------------------------------------- states


def state(row: PromoEsim, batch: PromoEsimBatch, now: datetime | None = None) -> str:
    """issued, opened (its code was shown), activated, expired (unused, past the end) or
    returned."""
    if row.status != "issued":
        return row.status
    if batch.expires_at <= (now or utcnow()):
        return "expired"
    return "opened" if row.opened_at else "issued"


def in_state(name: str, now: datetime) -> ColumnElement[bool]:
    """`state` as a condition, on PromoEsim joined to its PromoEsimBatch."""
    out = PromoEsim.status == "issued"
    live = PromoEsimBatch.expires_at > now
    match name:
        case "issued":
            return and_(out, live, PromoEsim.opened_at.is_(None))
        case "opened":
            return and_(out, live, PromoEsim.opened_at.is_not(None))
        case "expired":
            return and_(out, ~live)
    return PromoEsim.status == name


def end_of(days: int, now: datetime | None = None) -> datetime:
    """The end of the day `days` from today (UTC)."""
    on = (now or utcnow()).date() + timedelta(days=days)
    return datetime.combine(on, time(23, 59, 59), UTC)


# ---------------------------------------------------------------- issuing


def can_issue(t: Tenant) -> bool:
    """Partners and sub-partners: they have their own plans and stock. A reseller sells its
    parent's stock, and the platform sells through partners."""
    return t.type is TenantType.PARTNER


def pool(t: Tenant, until: date | None = None) -> Any:
    """The partner's free eSIMs that can be given away: their activation code is in stock, and
    they don't run out before the promotion ends."""
    q = stock.giver_pool(t).where(
        SimCard.form_factor == "esim",
        SimCard.plan_bundle_id.is_(None),
        SimCard.promo_esim_id.is_(None),
        SimCard.installed_at.is_(None),
        func.json_contains(SimCard.secret_fields, '"activation_code"') == 1,
    )
    if until is not None:
        q = q.where(or_(SimCard.expires_on.is_(None), SimCard.expires_on >= until))
    return q


@dataclass
class Option:
    """A plan the partner can put on promotional eSIMs."""

    plan: stock.PlanView
    cost: Decimal | None  # what the partner pays for the plan at its rate card
    fees: Decimal  # the eSIM charges on its rate card
    problem: str | None  # why it can't be given away now


def options(db: Session, t: Tenant) -> list[Option]:
    card = pr.active_card(db, t.id)
    tables: dict[str, Any] = {}
    out = []
    for p in stock.options(db, t):
        if p.custom:  # made for one reseller
            continue
        b = db.get(CatalogueBundle, p.bundle_id)
        if b is None:
            continue
        cost, problem = None, None
        if card is None:
            problem = "no_card"
        else:
            sid = p.supplier_id or cat.NO_SUPPLIER
            if sid not in tables:
                tables[sid] = finance.card_table(card, sid)
            cost = finance.plan_cost(
                tables[sid], b.catalogue, b, cat.area_countries(b.catalogue, p.area or None)
            )
            if cost is None:
                problem = "no_cost"
        out.append(Option(p, cost, fees_for(card, p.supplier_id, p.supply_type), problem))
    return out


def fees_for(card: Any, supplier_id: str | None, supply_type: str | None) -> Decimal:
    """The charges for a new eSIM on the partner's rate card, in the card's currency."""
    if card is None:
        return Decimal(0)
    key = charges.skey(supplier_id or "", supply_type)
    group = (card.charges or {}).get(key) or {}
    if group.get("currency") not in (None, card.currency):
        return Decimal(0)
    got = (charges._charge(card, key, k) for k in FEES)
    return sum((x[0] for x in got if x is not None), Decimal(0))


def new_number(db: Session, t: Tenant) -> str:
    n = db.scalar(select(func.count()).where(PromoEsimBatch.tenant_id == t.id)) or 0
    while True:
        n += 1
        number = f"PROMO-{n:04d}"
        taken = select(PromoEsimBatch.id).where(
            PromoEsimBatch.tenant_id == t.id, PromoEsimBatch.number == number
        )
        if db.scalar(taken) is None:
            return number


@dataclass
class Issue:
    """What an issue would take, and the issue itself once applied."""

    ids: list[str]
    free: int
    problems: list[str]
    batch: PromoEsimBatch | None = None


def issue(
    db: Session,
    t: Tenant,
    opt: Option,
    *,
    name: str,
    brand_name: str,
    brand_contact: str | None,
    brand_email: str | None,
    note: str | None,
    quantity: int | None,
    iccids: list[str],
    days: int,
    apply: bool,
    actor: str,
) -> Issue:
    """Take eSIMs out of the partner's free stock for a brand, with the plan bound to them."""
    if not can_issue(t):
        raise PromoError("Only a partner issues promotional eSIMs.")
    if t.status is not TenantStatus.ACTIVE:
        raise PromoError("The partner isn't active yet.")
    if opt.problem == "no_card":
        raise PromoError("The partner has no active rate card, so the plan has no cost.")
    if opt.problem or opt.cost is None:
        raise PromoError("The rate card doesn't price every country of this plan.")
    plan = opt.plan
    now = utcnow()
    ends = end_of(days, now)
    ids, free, problems = stock._pick(
        db,
        pool(t, ends.date()),
        supplier_id=None,
        form_factor=None,
        quantity=quantity,
        iccids=iccids or None,
        plan=plan,
        what="not a free eSIM of this partner with its activation code in stock, or it runs out"
        " before the promotion ends",
    )
    if len(ids) > MAX_ISSUE:
        raise PromoError(f"At most {MAX_ISSUE} eSIMs in one issue.")
    out = Issue(ids, free, problems)
    if not apply:
        return out
    if not ids or (quantity and not iccids and len(ids) < quantity):
        raise PromoError(f"Only {len(ids)} free eSIMs match this plan.")
    # Issues of one partner go one after the other: numbers and stock can't clash.
    db.execute(select(Tenant.id).where(Tenant.id == t.id).with_for_update())
    b = db.get(CatalogueBundle, plan.bundle_id)
    assert b is not None
    batch = PromoEsimBatch(
        id=new_id(), tenant_id=t.id, number=new_number(db, t), name=name, brand_name=brand_name,
        brand_contact=brand_contact, brand_email=brand_email, note=note,
        catalogue_id=plan.catalogue_id, bundle_id=plan.bundle_id, area=plan.area,
        plan_name=plan.name, data_label=cat.size_text(b.data_amount, b.data_unit, b.data_unlimited),
        validity_days=plan.validity_days, price=plan.price, currency=currency_of(db, t),
        plan_cost=opt.cost, fees=opt.fees, quantity=len(ids), issued_at=now, issued_by=actor,
        expires_at=ends,
    )  # fmt: skip
    db.add(batch)
    db.flush()
    for i in range(0, len(ids), CHUNK):
        part = ids[i : i + CHUNK]
        sims = list(db.scalars(
            select(SimCard)
            .where(SimCard.id.in_(part), SimCard.status == "available",
                   SimCard.tenant_id.is_(None), SimCard.partner_id == t.id)
            .with_for_update().execution_options(populate_existing=True)
        ))  # fmt: skip
        if len(sims) != len(part):  # sold or moved since they were picked
            raise PromoError("Some of these eSIMs were just taken. Try again.")
        for s in sims:
            row = PromoEsim(id=new_id(), batch_id=batch.id, tenant_id=t.id, sim_id=s.id,
                            iccid=s.iccid, token=secrets.token_urlsafe(20))  # fmt: skip
            db.add(row)
            s.status, s.status_changed_at = "reserved", now
            s.promo_esim_id = row.id
            s.plan_bundle_id, s.plan_area, s.plan_bound_at = plan.bundle_id, plan.area, now
            s.assigned_to, s.order_ref = brand_name[:200], batch.number
            db.add(SimEvent(
                id=new_id(), sim_id=s.id, at=now, action="promo_issued", from_status="available",
                to_status="reserved", changes={"batch": batch.number, "brand": brand_name},
                note=f"Issued to {brand_name} as a promotion ({batch.number}) with plan"
                f" {plan.name}"[:500], actor=actor,
            ))  # fmt: skip
        db.flush()
    out.batch = batch
    return out


def currency_of(db: Session, t: Tenant) -> str:
    card = pr.active_card(db, t.id)
    return (card.currency if card else None) or "USD"


# ---------------------------------------------------------------- the brand's customer


def by_token(db: Session, token: str) -> tuple[PromoEsim, PromoEsimBatch] | None:
    if not token or len(token) > 40:
        return None
    row = db.scalar(select(PromoEsim).where(PromoEsim.token == token))
    batch = db.get(PromoEsimBatch, row.batch_id) if row is not None else None
    return (row, batch) if row is not None and batch is not None else None


def open_code(db: Session, row: PromoEsim, batch: PromoEsimBatch) -> bool:
    """Someone pressed the button that shows the activation code. False once it ended."""
    db.refresh(row, with_for_update=True)
    if state(row, batch) not in ("issued", "opened"):
        return False
    if row.opened_at is None:
        row.opened_at = utcnow()
        note = f"The QR code was opened ({batch.number}, {batch.brand_name})"
        log_sims(db, [row.sim_id], "promo_opened", "reserved", note, "customer")
    db.flush()
    return True


# ---------------------------------------------------------------- activation


def _customer(db: Session, batch: PromoEsimBatch, sim: SimCard) -> Customer:
    """Stands in for whoever got the coupon: we never learn who they are."""
    email = f"promo-{sim.iccid}@vouchers.invalid"
    found = db.scalar(select(Customer).where(Customer.tenant_id == batch.tenant_id,
                                             Customer.email == email))  # fmt: skip
    if found is not None:
        return found
    c = Customer(
        id=new_id(), tenant_id=batch.tenant_id, email=email, first_name="Promo",
        last_name=sim.iccid[-6:],
        extra={"voucher": True, "promo": batch.number, "brand": batch.brand_name,
               "iccid": sim.iccid},
    )  # fmt: skip
    db.add(c)
    db.flush()
    return c


def activate(
    db: Session, sim: SimCard, *, how: str, actor: str, at: datetime | None = None
) -> PromoEsim | None:
    """A promotional eSIM was installed: start its plan and book its cost. None if it isn't out
    on a promotion (any more)."""
    if sim.promo_esim_id is None:
        return None
    row = db.get(PromoEsim, sim.promo_esim_id, with_for_update=True, populate_existing=True)
    if row is None or row.status != "issued":
        return None
    batch = db.get(PromoEsimBatch, row.batch_id)
    seller = db.get(Tenant, row.tenant_id)
    if batch is None or seller is None:
        return None
    at = at or utcnow()
    before = sim.status
    sim.status, sim.status_changed_at = "active", at
    sim.installed_at = sim.installed_at or at
    sim.assigned_at = sim.assigned_at or at
    sim.activated_at = sim.activated_at or at
    db.add(SimEvent(
        id=new_id(), sim_id=sim.id, at=at, action="promo_activated", from_status=before,
        to_status="active", changes={"how": how, "batch": batch.number},
        note=f"Activated from the promotion {batch.number} for {batch.brand_name}"[:500],
        actor=actor,
    ))  # fmt: skip
    b = db.get(CatalogueBundle, batch.bundle_id)
    c = b.catalogue if b is not None else None
    customer = _customer(db, batch, sim)
    order = StoreOrder(
        id=new_id(), number=payments.new_number(db, seller), tenant_id=seller.id,
        access_key=secrets.token_urlsafe(24), status="paid", fulfilment="delivered",
        customer_id=customer.id, email=customer.email,
        country_iso2=batch.area if len(batch.area) == 2 else None,
        bundle_id=batch.bundle_id, catalogue_id=batch.catalogue_id, area=batch.area or None,
        plan_name=batch.plan_name, data_label=batch.data_label, validity_days=batch.validity_days,
        currency=batch.currency, price=batch.price or Decimal(0),
        discount=batch.price or Decimal(0), total=Decimal(0), provider="promo", mode="live",
        channel="promo", paid_at=at, email_customer=False,
        customer_data={"promo": {"batch": batch.number, "brand": batch.brand_name}},
    )  # fmt: skip
    db.add(order)
    db.flush()
    finance.snapshot(db, order)
    service: CustomerService | None = None
    if b is not None and c is not None:
        service = CustomerService(
            id=new_id(), tenant_id=seller.id, customer_id=customer.id, order_id=order.id,
            sim_id=sim.id, iccid=sim.iccid, msisdn=sim.msisdn, catalogue_id=c.id, bundle_id=b.id,
            supplier_id=c.supplier_id or sim.supplier_id, plan_name=batch.plan_name,
            service=b.service, data_mb=data_mb(b), data_unlimited=b.data_unlimited,
            voice_minutes=b.voice_minutes if b.service == "full" else None,
            sms_count=b.sms_count if b.service == "full" else None,
            validity_days=batch.validity_days,
            countries=cat.area_countries(c, batch.area or None), status="active", issued_at=at,
            activated_at=at, expires_at=at + timedelta(days=batch.validity_days),
            billing_type=b.billing_type, billing_period=b.billing_period,
            chain=rating.chain_ids(db, seller.id),
        )  # fmt: skip
        db.add(service)
        db.flush()
        # Usage already read for this eSIM now belongs to the plan.
        db.execute(
            update(UsageRecord)
            .where(UsageRecord.sim_id == sim.id, UsageRecord.customer_service_id.is_(None),
                   UsageRecord.started_at >= at)
            .values(customer_service_id=service.id)
        )  # fmt: skip
        _debit(db, seller, order, b)
    row.status, row.activated_at, row.activated_how = "activated", at, how
    row.order_id, row.service_id = order.id, service.id if service else None
    own = next((s for s in order.shares if s.is_seller), None)
    row.plan_cost = own.cost if own is not None and own.cost is not None else batch.plan_cost
    row.fees = fees_for(pr.active_card(db, seller.id), sim.supplier_id, sim.supply_type)
    db.flush()
    return row


def _debit(db: Session, seller: Tenant, order: StoreOrder, b: CatalogueBundle) -> None:
    """Accounts billed from a prepaid wallet pay for the plan now, as for any sale. The eSIM is
    already in use, so this can't be refused: a wallet may go below zero."""
    try:
        due = wallets.charges_for(db, seller, b.catalogue, b, order.currency,
                                  cat.area_countries(b.catalogue, order.area))  # fmt: skip
    except wallets.Refused as refused:
        log.warning("Promo order %s: wallet not charged: %s", order.number, refused)
        return
    bill = wallets.Bill(order.id, order.number, seller.id, f"Promotion: {order.plan_name}")
    wallets.debit(db, bill, due)


def activate_iccids(
    db: Session, batch: PromoEsimBatch, iccids: Iterable[str], actor: str
) -> tuple[int, list[str]]:
    """Mark eSIMs of an issue activated by hand. (done, problems)"""
    done, problems = 0, []
    for ic in dict.fromkeys(iccids):
        row = db.scalar(select(PromoEsim).where(PromoEsim.batch_id == batch.id,
                                                PromoEsim.iccid == ic))  # fmt: skip
        sim = db.get(SimCard, row.sim_id) if row is not None else None
        if row is None or sim is None:
            problems.append(f"{ic}: not in this issue.")
        elif sim.promo_esim_id != row.id or activate(db, sim, how="manual", actor=actor) is None:
            problems.append(f"{ic}: already {row.status}.")
        else:
            done += 1
    return done, problems


def after_import(db: Session, file_id: str) -> int:
    """Promotional eSIMs seen in use in a usage file are activated. Never raises."""
    try:
        with db.begin_nested():
            rows = db.execute(
                select(SimCard, func.min(UsageRecord.started_at))
                .join(UsageRecord, UsageRecord.sim_id == SimCard.id)
                .join(PromoEsim, PromoEsim.id == SimCard.promo_esim_id)
                .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
                .where(UsageRecord.file_id == file_id, PromoEsim.status == "issued",
                       UsageRecord.started_at >= PromoEsimBatch.issued_at)
                .group_by(SimCard.id)
            ).all()  # fmt: skip
            return sum(
                activate(db, sim, how="usage", actor="system", at=first) is not None
                for sim, first in rows
            )
    except Exception:
        log.exception("Promotional eSIMs after CDR import failed for file %s", file_id)
        return 0


def check(db: Session, settings: Settings, batch: PromoEsimBatch, *, actor: str, limit: int = 200
          ) -> reseller_activation.CheckResult:  # fmt: skip
    """Ask the supplier which eSIMs of an issue are installed, the opened ones first."""
    sims = list(db.scalars(
        select(SimCard).join(PromoEsim, PromoEsim.id == SimCard.promo_esim_id)
        .where(PromoEsim.batch_id == batch.id, PromoEsim.status == "issued")
        .order_by(PromoEsim.opened_at.is_(None), PromoEsim.opened_at, SimCard.iccid).limit(limit)
    ))  # fmt: skip
    return reseller_activation.check_installed(db, settings, sims, actor=actor, start=activate)


# ---------------------------------------------------------------- the end


def extend(db: Session, batch: PromoEsimBatch, days: int) -> None:
    """Give the brand until the end of the day `days` from today; expired QR codes work again."""
    ends = end_of(days)
    if ends <= batch.expires_at:
        raise PromoError("Pick a later day than the one it has now.")
    first = db.scalar(select(func.min(SimCard.expires_on)).join(
        PromoEsim, PromoEsim.id == SimCard.promo_esim_id).where(
        PromoEsim.batch_id == batch.id, PromoEsim.status == "issued"))  # fmt: skip
    if first is not None and first < ends.date():
        raise PromoError(f"Some of these eSIMs run out on {first.isoformat()}, before that day.")
    batch.expires_at = ends
    db.flush()


@dataclass
class Taken:
    returned: list[str] = field(default_factory=list)  # ICCIDs back in stock
    opened: int = 0  # left out: their code was shown to someone


def take_back(
    db: Session,
    batch: PromoEsimBatch,
    *,
    iccids: list[str] | None = None,
    include_opened: bool = False,
    early: bool = False,
    apply: bool = True,
    actor: str,
) -> Taken:
    """Put the unused eSIMs of an issue back in the partner's free stock, without the plan."""
    now = utcnow()
    if batch.expires_at > now and not early:
        raise PromoError("This promotion is still running.")
    q = select(PromoEsim).where(PromoEsim.batch_id == batch.id, PromoEsim.status == "issued")
    if iccids:
        q = q.where(PromoEsim.iccid.in_(iccids))
    if apply:
        q = q.with_for_update().execution_options(populate_existing=True)
    out = Taken()
    todo = []
    for row in db.scalars(q.order_by(PromoEsim.iccid)):
        if row.opened_at is not None and not include_opened:
            out.opened += 1
        else:
            todo.append(row)
    out.returned = [r.iccid for r in todo]
    if not apply:
        return out
    for i in range(0, len(todo), CHUNK):
        part = {r.id: r for r in todo[i : i + CHUNK]}
        for r in part.values():
            r.status, r.returned_at, r.returned_by = "returned", now, actor
        for s in db.scalars(select(SimCard).where(SimCard.promo_esim_id.in_(part))):
            before = s.status
            s.promo_esim_id = s.plan_bundle_id = s.plan_bound_at = None
            s.plan_area = ""
            s.assigned_to = s.order_ref = None
            if before == "reserved":
                s.status, s.status_changed_at = "available", now
            db.add(SimEvent(
                id=new_id(), sim_id=s.id, at=now, action="promo_returned", from_status=before,
                to_status=s.status, changes={"batch": batch.number},
                note=f"Taken back from {batch.brand_name}, not used ({batch.number})"[:500],
                actor=actor,
            ))  # fmt: skip
        db.flush()
    return out


# ---------------------------------------------------------------- figures


@dataclass
class Figures:
    issued: int = 0  # every eSIM of the issue
    waiting: int = 0  # out, not opened
    opened: int = 0  # out, the code was shown
    activated: int = 0
    expired: int = 0  # unused, to take back
    expired_opened: int = 0  # of those, the code was shown
    returned: int = 0
    plan_cost: Decimal = Decimal(0)
    fees: Decimal = Decimal(0)

    @property
    def out(self) -> int:
        return self.waiting + self.opened

    @property
    def cost(self) -> Decimal:
        return self.plan_cost + self.fees


def figures(db: Session, *where: ColumnElement[bool], by: Any = PromoEsim.batch_id
            ) -> dict[Any, Figures]:  # fmt: skip
    """Counts and costs so far, per issue (or per account: by=PromoEsim.tenant_id)."""
    now = utcnow()

    def n(cond: ColumnElement[bool]) -> Any:
        return func.coalesce(func.sum(case((cond, 1), else_=0)), 0)

    rows = db.execute(
        select(by, func.count(), *(n(in_state(s, now)) for s in STATES),
               n(and_(in_state("expired", now), PromoEsim.opened_at.is_not(None))),
               func.coalesce(func.sum(PromoEsim.plan_cost), 0),
               func.coalesce(func.sum(PromoEsim.fees), 0))
        .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
        .where(*where).group_by(by)
    ).all()  # fmt: skip
    return {
        r[0]: Figures(issued=int(r[1]), waiting=int(r[2]), opened=int(r[3]), activated=int(r[4]),
                      expired=int(r[5]), returned=int(r[6]), expired_opened=int(r[7]),
                      plan_cost=Decimal(r[8]), fees=Decimal(r[9]))
        for r in rows
    }  # fmt: skip


@dataclass
class Due:
    """An issue whose time is up with eSIMs still unused: the alert."""

    batch: PromoEsimBatch
    tenant_name: str
    expired: int
    opened: int


def due(db: Session, tenant_ids: list[uuid.UUID] | None) -> list[Due]:
    """Issues with eSIMs to take back, the longest waiting first (None: every account's)."""
    where = [PromoEsimBatch.expires_at <= utcnow(), PromoEsim.status == "issued"]
    if tenant_ids is not None:
        where.append(PromoEsim.tenant_id.in_(tenant_ids or [uuid.uuid4()]))
    got = figures(db, *where)
    if not got:
        return []
    rows = db.execute(
        select(PromoEsimBatch, Tenant.name).join(Tenant, Tenant.id == PromoEsimBatch.tenant_id)
        .where(PromoEsimBatch.id.in_(got)).order_by(PromoEsimBatch.expires_at)
    ).tuples()  # fmt: skip
    return [Due(b, name, got[b.id].expired, got[b.id].expired_opened) for b, name in rows]


# ---------------------------------------------------------------- the mark on a SIM


@dataclass
class Mark:
    """What the QR icon beside an ICCID says."""

    batch_id: str
    tenant_id: uuid.UUID
    number: str
    name: str
    brand_name: str
    state: str
    expires_at: datetime


def marks(db: Session, sims: Iterable[SimCard]) -> dict[str, Mark]:
    """{SIM id: mark} for the SIMs out on a promotion, or activated from one."""
    ids = {s.promo_esim_id for s in sims if s.promo_esim_id}
    if not ids:
        return {}
    return {
        e.sim_id: Mark(b.id, b.tenant_id, b.number, b.name, b.brand_name, state(e, b), b.expires_at)
        for e, b in db.execute(
            select(PromoEsim, PromoEsimBatch)
            .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
            .where(PromoEsim.id.in_(ids))
        ).tuples()
    }


def out_on_promo(db: Session, sims: Iterable[SimCard]) -> set[str]:
    """The SIMs (ids) still with a brand: only taking them back, or activating them, moves them."""
    return {k for k, m in marks(db, sims).items() if m.state in ("issued", "opened", "expired")}


def bundles_out(db: Session, bundle_ids: Iterable[str]) -> int:
    """How many promotional eSIMs still wait with one of these plans on them."""
    return db.scalar(
        select(func.count()).select_from(PromoEsim)
        .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
        .where(PromoEsim.status == "issued", PromoEsimBatch.bundle_id.in_(list(bundle_ids) or [""]))
    ) or 0  # fmt: skip


# ---------------------------------------------------------------- the report


@dataclass
class ReportRow:
    key: str
    label: str
    currency: str
    issued: int = 0
    opened: int = 0
    activated: int = 0
    returned: int = 0
    plan_cost: Decimal = Decimal(0)
    fees: Decimal = Decimal(0)
    retail: Decimal = Decimal(0)  # what the activated plans sell for


def report(db: Session, tenant_ids: list[uuid.UUID], start: date, end: date, by: str
           ) -> list[ReportRow]:  # fmt: skip
    """What happened from start to end (UTC days, both included): each eSIM counts as issued,
    opened, activated or returned on the day it was. Costs come with the activation."""
    lo = datetime.combine(start, time.min, UTC)
    hi = datetime.combine(end + timedelta(days=1), time.min, UTC)
    rows: dict[tuple[str, str], ReportRow] = {}

    def within(d: datetime | None) -> bool:
        return d is not None and lo <= d < hi

    def row(b: PromoEsimBatch, at: datetime) -> ReportRow:
        key, label = {
            "brand": lambda: (b.brand_name.strip().lower(), b.brand_name),
            "plan": lambda: (f"{b.bundle_id}.{b.area}", b.plan_name),
            "month": lambda: (at.strftime("%Y-%m"), at.strftime("%Y-%m")),
        }.get(by, lambda: (b.id, f"{b.number} · {b.name}"))()
        return rows.setdefault((key, b.currency), ReportRow(key, label, b.currency))

    found = db.execute(
        select(PromoEsimBatch, PromoEsim.opened_at, PromoEsim.activated_at, PromoEsim.returned_at,
               PromoEsim.plan_cost, PromoEsim.fees)
        .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
        .where(PromoEsim.tenant_id.in_(tenant_ids or [uuid.uuid4()]),
               or_(*(and_(c >= lo, c < hi) for c in (
                   PromoEsimBatch.issued_at, PromoEsim.opened_at, PromoEsim.activated_at,
                   PromoEsim.returned_at))))
    ).tuples()  # fmt: skip
    for b, opened, activated, returned, cost, fees in found:
        if within(b.issued_at):
            row(b, b.issued_at).issued += 1
        if opened is not None and within(opened):
            row(b, opened).opened += 1
        if returned is not None and within(returned):
            row(b, returned).returned += 1
        if activated is not None and within(activated):
            r = row(b, activated)
            r.activated += 1
            r.plan_cost += cost or 0
            r.fees += fees or 0
            r.retail += b.price or 0
    if by == "month":
        return sorted(rows.values(), key=lambda r: r.key)
    return sorted(rows.values(), key=lambda r: (-(r.plan_cost + r.fees), -r.issued, r.label))
