"""eSIM rescue: a paid order for a new eSIM that didn't get one is never left waiting quietly.

  paid order, new eSIM chosen (a plan added to an eSIM the customer holds never takes one)
    -> no eSIM could be issued (none in stock), or the order was never handled (an error)
    -> an alarm is raised (`EsimAlarm`, one per order)
         -> the customer is emailed at once: we're working on it, you'll get it shortly
            (template customer_esim_delayed, in the seller's branding and wording)
         -> the alarm shows on the dashboard with a timer (the account's minutes)
    -> the timer runs out
         automatic: the system tries to issue the eSIM by itself; issued = the eSIM email goes
                    and the alarm closes, still none = the timer starts again
         manual:    nothing is tried; the alarm shows as overdue until a person issues it
    -> "Issue now" on the alarm tries at once, whatever the switch says
    -> issued some other way (the customer's page, Customers > Issue now), refunded or
       cancelled: the alarm closes by itself

Automatic or manual, the timer and the customer email are set per account (`settings_for`:
the account's own, else the nearest account above it, else the defaults), and each alarm can be
switched on its own. The worker (`Worker`, every TICK_S seconds, one process at a time) raises
alarms the order flow missed, closes the finished ones and runs the timers.
"""

from __future__ import annotations

import logging
import threading
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

from sqlalchemy import case, func, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    CustomerService,
    EsimAlarm,
    EsimRescueSettings,
    SimCard,
    StoreOrder,
    Supplier,
    Tenant,
)
from app.models.base import utcnow
from app.models.esim_rescue import RESCUE_MODES
from app.services import fulfilment as ful
from app.services import mail
from app.services.tenancy import ancestor_ids

log = logging.getLogger("app.esim_rescue")
LOCK = "kkbss_esim_rescue"
TICK_S = 30
# A paid order not handled after this long counts as stuck (the webhook and the order page
# normally handle it within seconds).
STUCK_AFTER = timedelta(minutes=2)
MIN_MINUTES, MAX_MINUTES = 1, 1440
DEFAULT_MODE, DEFAULT_MINUTES = "auto", 15
MAIL_KEY = "customer_esim_delayed"


class RescueError(ValueError):
    pass


# ---------------------------------------------------------------- settings


@dataclass
class Effective:
    mode: str
    minutes: int
    mail_customer: bool
    own: bool  # the account has its own settings (else they come from above or the defaults)
    from_tenant_id: uuid.UUID | None


def settings_for(db: Session, tenant_id: uuid.UUID) -> Effective:
    for i, tid in enumerate([tenant_id, *ancestor_ids(db, tenant_id)]):
        row = db.get(EsimRescueSettings, tid)
        if row is not None:
            return Effective(row.mode, row.minutes, row.mail_customer, i == 0, tid)
    return Effective(DEFAULT_MODE, DEFAULT_MINUTES, True, False, None)


def save_settings(db: Session, tenant_id: uuid.UUID, *, mode: str, minutes: int,
                  mail_customer: bool, actor: str) -> Effective:  # fmt: skip
    if mode not in RESCUE_MODES:
        raise RescueError("Pick automatic or manual.")
    if not MIN_MINUTES <= minutes <= MAX_MINUTES:
        raise RescueError(f"The timer must be {MIN_MINUTES} to {MAX_MINUTES} minutes.")
    row = db.get(EsimRescueSettings, tenant_id)
    if row is None:
        row = EsimRescueSettings(tenant_id=tenant_id)
        db.add(row)
    before = row.mode
    row.mode, row.minutes, row.mail_customer, row.updated_by = mode, minutes, mail_customer, actor
    db.flush()
    if before != mode:
        # The switch applies to the alarms already open in this account, not only new ones.
        for a in db.scalars(select(EsimAlarm).where(EsimAlarm.tenant_id == tenant_id,
                                                    EsimAlarm.status == "open")):  # fmt: skip
            a.mode = mode
            if mode == "auto" and a.due_at < utcnow():
                a.due_at = utcnow()  # overdue under manual: try on the next round
    db.flush()
    return settings_for(db, tenant_id)


# ---------------------------------------------------------------- raising an alarm


def wants_new_esim(order: StoreOrder) -> bool:
    """True when the order takes an eSIM from stock (not a plan added to the customer's own).
    Waiting for stock is always a new eSIM; an order not handled yet is one unless the customer
    chose an eSIM they have."""
    if order.fulfilment == "awaiting_stock":
        return True
    return order.fulfilment == "waiting" and not order.target_sim_id


def _wait_text(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes} minute{'s' if minutes != 1 else ''}"
    hours = round(minutes / 60)
    return f"{hours} hour{'s' if hours != 1 else ''}"


def _first_name(order: StoreOrder) -> str:
    data = order.customer_data or {}
    return str(data.get("first_name") or "").strip() or order.email.split("@", 1)[0]


def _mail_customer(db: Session, settings: Settings, send: ful.Send, order: StoreOrder,
                   minutes: int, fallback_url: str) -> bool:  # fmt: skip
    send = ful.quiet(send, order)
    shop_name, _ = ful._shop(db, order.tenant_id)
    values = {
        "shop_name": shop_name,
        "order_number": order.number,
        "plan_name": order.plan_name,
        "data": order.data_label or "",
        "validity_days": str(order.validity_days or ""),
        "service": "",
        "wait": _wait_text(minutes),
        "order_url": ful.order_url(db, settings, order, fallback_url),
    }
    try:
        return send(order.tenant_id, MAIL_KEY, [(order.email, _first_name(order))], values)
    except Exception:
        log.exception("Could not queue email %s", MAIL_KEY)
        return False


def raise_alarm(
    db: Session, settings: Settings, send: ful.Send, order: StoreOrder,
    fallback_url: str | None = None, reason: str = "no_stock",
) -> EsimAlarm | None:  # fmt: skip
    """Raise the order's alarm (once) and email the customer. None when the order doesn't need
    one (not paid, not a new eSIM, already delivered)."""
    if order.status != "paid" or not wants_new_esim(order):
        return None
    alarm = db.scalar(select(EsimAlarm).where(EsimAlarm.order_id == order.id))
    if alarm is not None:
        return alarm if alarm.status == "open" else None
    eff = settings_for(db, order.tenant_id)
    now = utcnow()
    service = db.scalar(select(CustomerService.id).where(CustomerService.order_id == order.id))
    alarm = EsimAlarm(
        id=str(uuid.uuid4()), tenant_id=order.tenant_id, order_id=order.id, service_id=service,
        status="open", reason=reason, mode=eff.mode, raised_at=now,
        due_at=now + timedelta(minutes=eff.minutes),
        last_result=order.fulfilment_note,
    )  # fmt: skip
    db.add(alarm)
    db.flush()
    if eff.mail_customer:
        base = fallback_url or (settings.public_base_url or "")
        if _mail_customer(db, settings, send, order, eff.minutes, base):
            alarm.customer_mailed_at = utcnow()
    log.warning("eSIM alarm raised for order %s (%s)", order.number, reason)
    db.flush()
    return alarm


# ---------------------------------------------------------------- issuing


def _close(alarm: EsimAlarm, status: str, how: str, by: str | None, note: str | None,
           iccid: str | None = None) -> None:  # fmt: skip
    alarm.status = status
    alarm.resolved_at = utcnow()
    alarm.resolved_how = how
    alarm.resolved_by = by
    alarm.last_result = note
    alarm.iccid = iccid or alarm.iccid


def _settle(db: Session, alarm: EsimAlarm, order: StoreOrder, how: str, by: str | None) -> bool:
    """Close the alarm if its order no longer waits. True when it closed."""
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == order.id))
    if order.status == "paid" and s is not None and s.sim_id and order.fulfilment != "delivered":
        order.fulfilment = "delivered"  # the order's own eSIM was given: it no longer waits
        order.fulfilment_note = None
    if order.status == "paid" and order.fulfilment == "delivered":
        _close(alarm, "resolved", how, by, "eSIM issued and emailed to the customer.",
               s.iccid if s else None)  # fmt: skip
        alarm.service_id = alarm.service_id or (s.id if s else None)
        return True
    if order.status != "paid" or order.fulfilment == "cancelled":
        _close(alarm, "cancelled", "refunded" if order.status == "refunded" else "cancelled",
               by, order.fulfilment_note or "The order no longer needs an eSIM.")  # fmt: skip
        return True
    if order.fulfilment == "kyc_pending":
        _close(alarm, "cancelled", "kyc", by, "Waiting for the identity check now.")
        return True
    return False


def try_issue(db: Session, settings: Settings, send: ful.Send, alarm: EsimAlarm, *,
              fallback_url: str | None = None, actor: str = "system") -> bool:  # fmt: skip
    """Try to issue the order's eSIM now. True when it was issued (the eSIM email went)."""
    if alarm.status != "open":
        raise RescueError("This alarm is closed already.")
    order = db.get(StoreOrder, alarm.order_id)
    how = "auto" if actor == "system" else "manual"
    if order is None:
        _close(alarm, "cancelled", "cancelled", actor, "The order was removed.")
        return False
    if _settle(db, alarm, order, how, actor):
        db.flush()
        return alarm.status == "resolved"
    now = utcnow()
    alarm.attempts += 1
    alarm.last_try_at = now
    base = fallback_url or (settings.public_base_url or "")
    try:
        with db.begin_nested():
            if order.fulfilment == "waiting":
                ful.fulfil(db, settings, send, order.id, base)
            else:
                s = db.scalar(select(CustomerService).where(CustomerService.order_id == order.id))
                if s is None:
                    raise RescueError("The order has no service to issue an eSIM for.")
                alarm.service_id = s.id
                ful.retry(db, settings, send, s)
    except Exception as e:  # kept on the alarm for the people looking at it
        log.exception("eSIM rescue for order %s failed", order.number)
        db.refresh(order)
        alarm.last_result = f"Couldn't issue: {e}"[:300]
    else:
        db.refresh(order)
        alarm.last_result = order.fulfilment_note
    if _settle(db, alarm, order, how, actor):
        db.flush()
        return alarm.status == "resolved"
    alarm.last_result = alarm.last_result or "Still no matching eSIM in stock."
    alarm.due_at = utcnow() + timedelta(minutes=settings_for(db, alarm.tenant_id).minutes)
    db.flush()
    return False


def set_mode(db: Session, alarm: EsimAlarm, mode: str) -> None:
    if mode not in RESCUE_MODES:
        raise RescueError("Pick automatic or manual.")
    if alarm.status != "open":
        raise RescueError("This alarm is closed already.")
    alarm.mode = mode
    if mode == "auto" and alarm.due_at < utcnow():
        alarm.due_at = utcnow()
    db.flush()


# ---------------------------------------------------------------- why no eSIM was issued


@dataclass
class Step:
    """One check an eSIM must pass, in the order fulfilment.find_sim applies them: `kept` are
    the eSIMs still in the running after it, `lost` the ones it rules out (with why)."""

    key: str
    kept: int
    lost: int
    details: list[dict[str, Any]]


def diagnose(db: Session, alarm: EsimAlarm) -> dict[str, Any]:
    """Why the order's eSIM couldn't be issued: the eSIM the plan needs, and the supplier's eSIMs
    checked one rule at a time (free to give, in the seller's stock or an account above it,
    the catalogue's type, data-only or full service, not expired, with an activation code),
    so the step where the count drops to 0 is the reason."""
    order = db.get(StoreOrder, alarm.order_id)
    service = db.scalar(select(CustomerService).where(CustomerService.order_id == alarm.order_id))
    supplier_id = service.supplier_id if service else None
    supplier_id = supplier_id or (order.supplier_id if order else None)
    kind = service.service if service else "data"
    catalogue_id = service.catalogue_id if service else None
    catalogue_id = catalogue_id or (order.catalogue_id if order else None)
    supply_type = ful.supply_type_of(db, catalogue_id)
    own_only = order is not None and order.channel == "b2c"  # sold from the account's stock only
    owners = ful._owners(db, alarm.tenant_id, own_only)
    chain_ids = [o for o in owners if o is not None]
    names = {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(chain_ids)))}
    supplier = db.get(Supplier, supplier_id) if supplier_id else None
    out: dict[str, Any] = {
        "order_number": order.number if order else "",
        "plan_name": order.plan_name if order else "",
        "seller_id": str(alarm.tenant_id),
        "seller_name": names.get(alarm.tenant_id, ""),
        "supplier_id": supplier_id,
        "supplier_name": supplier.name if supplier else None,
        "service": kind,
        "supply_type": supply_type,
        "chain": [names.get(o, "") for o in chain_ids],
        "steps": [],
        "issuable": 0,
        "blocked_at": None,
        "other_suppliers_available": 0,
        "customer_esims": customer_esims(db, order),
    }
    free = (SimCard.status == "available") & SimCard.tenant_id.is_(None)
    out["other_suppliers_available"] = int(db.scalar(
        select(func.count()).where(SimCard.form_factor == "esim", free,
                                   *([SimCard.supplier_id != supplier_id] if supplier_id else []))
    ) or 0)  # fmt: skip
    if not supplier_id:
        out["blocked_at"] = "supplier"
        return out
    today = date.today()
    has_code = func.json_contains(SimCard.secret_fields, '"activation_code"') == 1
    expired = case((SimCard.expires_on.is_not(None) & (SimCard.expires_on < today), 1), else_=0)
    rows = db.execute(
        select(SimCard.status, SimCard.tenant_id.is_(None), SimCard.partner_id,
               SimCard.service_type, SimCard.supply_type, expired,
               case((has_code, 1), else_=0), func.count())
        .where(SimCard.supplier_id == supplier_id, SimCard.form_factor == "esim")
        .group_by(SimCard.status, SimCard.tenant_id.is_(None), SimCard.partner_id,
                  SimCard.service_type, SimCard.supply_type, expired,
                  case((has_code, 1), else_=0))
    ).all()  # fmt: skip
    in_chain = set(chain_ids)
    kinds = ("F",) if kind == "full" else ("D", "F")
    total = sum(int(r[-1]) for r in rows)
    checks = ("free", "owner", "type", "kind", "expiry", "code")
    lost: dict[str, dict[Any, int]] = {k: {} for k in checks}
    kept_after: dict[str, int] = {}
    left = [(r[0], bool(r[1]), r[2], r[3], r[4], int(r[5]), int(r[6]), int(r[7])) for r in rows]

    def cut(key: str, bad: Any, label: Any) -> None:
        nonlocal left
        keep = []
        for r in left:
            if bad(r):
                lbl = label(r)
                lost[key][lbl] = lost[key].get(lbl, 0) + r[-1]
            else:
                keep.append(r)
        left = keep
        kept_after[key] = sum(r[-1] for r in left)

    cut(
        "free",
        lambda r: not (r[0] == "available" and r[1]),
        lambda r: r[0] if r[0] != "available" else "taken",
    )
    cut(
        "owner", lambda r: not (r[2] in in_chain or (r[2] is None and not own_only)), lambda r: r[2]
    )
    if supply_type:
        cut("type", lambda r: r[4] != supply_type, lambda r: r[4])
    else:
        kept_after["type"] = kept_after["owner"]
    cut("kind", lambda r: r[3] not in kinds, lambda r: r[3])
    cut("expiry", lambda r: r[5] == 1, lambda r: "expired")
    cut("code", lambda r: r[6] == 0, lambda r: "no_code")
    others = {pid for pid in lost["owner"] if pid is not None}
    other_names = {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(others)))} \
        if others else {}  # fmt: skip
    steps = [Step("supplier", total, 0, [])]
    prev = total
    for key in checks:
        kept = kept_after[key]
        details: list[dict[str, Any]] = []
        for lbl, n in sorted(lost[key].items(), key=lambda x: -x[1]):
            d: dict[str, Any] = {"key": str(lbl), "count": n}
            if key == "owner":
                d = {"key": "account", "count": n, "account_id": str(lbl),
                     "account_name": other_names.get(lbl, "" if lbl else "Not allotted")
                     }  # fmt: skip
            details.append(d)
        steps.append(Step(key, kept, prev - kept, details[:8]))
        prev = kept
    out["steps"] = [s.__dict__ for s in steps]
    out["issuable"] = prev
    out["blocked_at"] = next((s.key for s in steps if s.kept == 0), None)
    return out


def customer_esims(db: Session, order: StoreOrder | None) -> list[dict[str, Any]]:
    """The eSIMs this customer already holds (from their other orders), and why this order's
    plan can't go on each one (an eSIM only works on its own supplier's network, must still be
    in use, be of the catalogue's stock type, and be full service for a plan with calls)."""
    if order is None or not order.customer_id:
        return []
    rows = db.execute(
        select(CustomerService, SimCard)
        .join(SimCard, SimCard.id == CustomerService.sim_id)
        .where(CustomerService.customer_id == order.customer_id,
               CustomerService.order_id.is_distinct_from(order.id))
        .order_by(CustomerService.issued_at.desc(), CustomerService.id)
    ).all()  # fmt: skip
    service = db.scalar(select(CustomerService).where(CustomerService.order_id == order.id))
    supplier_id = (service.supplier_id if service else None) or order.supplier_id
    kind = service.service if service else "data"
    catalogue_id = (service.catalogue_id if service else None) or order.catalogue_id
    supply_type = ful.supply_type_of(db, catalogue_id)
    sids = {sim.supplier_id for _, sim in rows if sim.supplier_id}
    names = {x.id: x.name for x in db.scalars(select(Supplier).where(Supplier.id.in_(sids)))} \
        if sids else {}  # fmt: skip
    orders = {o.id: o.number for o in db.scalars(select(StoreOrder).where(
        StoreOrder.id.in_({cs.order_id for cs, _ in rows if cs.order_id})))}  # fmt: skip
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for cs, sim in rows:
        if sim.id in seen:
            continue  # several plans on one eSIM: list the eSIM once, with its latest plan
        seen.add(sim.id)
        if sim.supplier_id != supplier_id:
            why = "other_supplier"
        elif sim.status not in ful.IN_USE:
            why = "not_in_use"
        elif supply_type and sim.supply_type != supply_type:
            why = "type"
        elif kind == "full" and sim.service_type != "F":
            why = "kind"
        else:
            why = "not_chosen"
        out.append({
            "iccid": sim.iccid, "msisdn": sim.msisdn, "plan_name": cs.plan_name,
            "order_number": orders.get(cs.order_id or ""),
            "supplier_name": names.get(sim.supplier_id or ""),
            "chosen": bool(order.target_sim_id and order.target_sim_id == sim.id),
            "why": why,
        })  # fmt: skip
        if len(out) >= 6:
            break
    return out


# ---------------------------------------------------------------- the worker's round


def run(db: Session, settings: Settings, send: ful.Send, fallback_url: str | None = None,
        tenant_ids: list[uuid.UUID] | None = None) -> dict[str, int]:  # fmt: skip
    """One round: raise missed alarms, close finished ones, run the timers that ran out."""
    now = utcnow()
    out = {"raised": 0, "closed": 0, "issued": 0, "tried": 0}
    # 1. Paid new-eSIM orders still without an eSIM and without an alarm.
    have = select(EsimAlarm.order_id)
    stmt = select(StoreOrder).where(
        StoreOrder.status == "paid", StoreOrder.fulfilment.in_(("waiting", "awaiting_stock")),
        StoreOrder.id.not_in(have),
    )  # fmt: skip
    if tenant_ids is not None:
        stmt = stmt.where(StoreOrder.tenant_id.in_(tenant_ids))
    for o in db.scalars(stmt.limit(100)):
        if o.fulfilment == "waiting" and (o.paid_at or o.updated_at) > now - STUCK_AFTER:
            continue  # being handled right now
        reason = "stuck" if o.fulfilment == "waiting" else "no_stock"
        if raise_alarm(db, settings, send, o, fallback_url, reason) is not None:
            out["raised"] += 1
    # 2. Open alarms whose order was dealt with some other way.
    q = select(EsimAlarm, StoreOrder).join(StoreOrder, StoreOrder.id == EsimAlarm.order_id).where(
        EsimAlarm.status == "open")  # fmt: skip
    if tenant_ids is not None:
        q = q.where(EsimAlarm.tenant_id.in_(tenant_ids))
    for a, o in db.execute(q.limit(500)).all():
        if _settle(db, a, o, "manual", None):
            out["closed"] += 1
    # 3. Automatic alarms whose timer ran out.
    due = select(EsimAlarm).where(EsimAlarm.status == "open", EsimAlarm.mode == "auto",
                                  EsimAlarm.due_at <= now)  # fmt: skip
    if tenant_ids is not None:
        due = due.where(EsimAlarm.tenant_id.in_(tenant_ids))
    for a in list(db.scalars(due.order_by(EsimAlarm.due_at).limit(50))):
        out["tried"] += 1
        try:
            if try_issue(db, settings, send, a, fallback_url=fallback_url):
                out["issued"] += 1
        except Exception:
            log.exception("eSIM rescue round failed for alarm %s", a.id)
    db.flush()
    return out


def worker_send(db: Session, settings: Settings, database: Database) -> ful.Send:
    """Emails from the worker go out at once (there is no response to send them after)."""
    base = (settings.public_base_url or "http://localhost:5173").rstrip("/")

    def send(tenant_id: uuid.UUID, key: str, recipients: list[tuple[str, str]],
             values: dict[str, str]) -> bool:  # fmt: skip
        return mail.notify(db, settings, database, lambda fn, *a: fn(*a), tenant_id=tenant_id,
                           key=key, recipients=recipients, values=values,
                           fallback_url=base) > 0  # fmt: skip

    return send


class Worker:
    """Runs a round every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="esim-rescue", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.round()
            except Exception:
                log.exception("eSIM rescue round failed")

    def round(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                run(db, self.settings, worker_send(db, self.settings, database))
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})
