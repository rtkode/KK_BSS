"""After a shop order is paid: the customer, their service, the eSIM, and the emails.

  paid order (fulfilment "waiting")
    -> the customer is made or updated from the checkout answers
    -> a customer service holds the plan as sold (data, voice, SMS, validity)
    -> identity check needed and not approved yet (and the account holds eSIMs until then)?
         service "pending_kyc", order "kyc_pending"; issued once someone approves the check
    -> the customer chose an eSIM they already have from the plan's supplier (`target_sim_id`,
       see `reusable`)? The plan is added to it: no new eSIM, no QR code email.
    -> otherwise an eSIM is taken from stock: same supplier as the plan, data-only or full
       service as the plan needs, from the seller's own allocated stock first, then each account
       above it, then the platform's free stock. None left: "awaiting_stock" until a retry.
    -> emails, in the seller's branding and wording (Settings > Email > Messages):
         customer_order   at once
         customer_esim    when the eSIM is issued (QR code, SM-DP+ address, activation code)
         customer_how_to  right after, unless switched off
       The account switches the first and last on or off in Customers > Engagement, which also
       sends everything that follows (activation, usage, reminders): services/engagement.

Everything here can run more than once: the order row is locked and its state says what is
left to do, so the payment webhook and the customer's order page can both call `run`.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from urllib.parse import quote

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    CatalogueBundle,
    Customer,
    CustomerService,
    CustomerSim,
    PartnerCatalogue,
    SimCard,
    SimEvent,
    Storefront,
    StoreOrder,
    Tenant,
)
from app.models.base import utcnow
from app.services import catalogues as cat
from app.services import customers as cust
from app.services import rating, sim_inventory
from app.services import storefronts as shops
from app.services.tenancy import ancestor_ids

log = logging.getLogger(__name__)

# Mailer.send(tenant_id, key, [(email, name)], values) -> bool
Send = Callable[[uuid.UUID, str, list[tuple[str, str]], dict[str, str]], bool]
ACTOR = "shop"


class FulfilmentError(ValueError):
    pass


# ---------------------------------------------------------------- entry points


def run(db: Session, settings: Settings, send: Send, fallback_url: str, *,
        tenant_id: uuid.UUID | None = None, order_id: str | None = None) -> int:  # fmt: skip
    """Handle paid orders not handled yet (one order, or an account's). Returns how many."""
    stmt = select(StoreOrder.id).where(StoreOrder.status == "paid",
                                       StoreOrder.fulfilment == "waiting")  # fmt: skip
    if order_id:
        stmt = stmt.where(StoreOrder.id == order_id)
    if tenant_id:
        stmt = stmt.where(StoreOrder.tenant_id == tenant_id)
    done = 0
    for oid in list(db.scalars(stmt.limit(25))):
        try:
            with db.begin_nested():
                done += fulfil(db, settings, send, oid, fallback_url)
        except Exception:  # never fail a webhook or the order page over this; retried later
            log.exception("Could not fulfil order %s", oid)
    _refunded(db, tenant_id=tenant_id, order_id=order_id)
    return done


def fulfil(db: Session, settings: Settings, send: Send, order_id: str, fallback_url: str) -> int:
    order = db.scalar(select(StoreOrder).where(StoreOrder.id == order_id).with_for_update())
    if order is None or order.status != "paid" or order.fulfilment != "waiting":
        return 0
    send = quiet(send, order)
    customer = cust.upsert_customer(db, settings, order)
    service = _service_for(db, order, customer)
    eff = cust.settings_for(db, order.tenant_id)
    # An API order is refused before it is made when the plan needs an identity check.
    needs_check = (order.channel == "shop" and eff.kyc_for(service.service)
                   and customer.kyc_status != "approved")  # fmt: skip
    if needs_check and eff.kyc_hold:
        service.status = "pending_kyc"
        service.status_note = "Waiting for the identity check."
        order.fulfilment = "kyc_pending"
        order.fulfilment_note = "Waiting for the identity check."
        if customer.kyc_status == "rejected":
            customer.kyc_status = "submitted"  # a new order is a new try
        db.flush()
        _send_order(db, settings, send, order, customer, fallback_url,
                    "We'll check your details first, then email your eSIM. This usually takes"
                    " a few hours.")  # fmt: skip
        return 1
    target = _target(db, order, customer, service)
    if target is not None:
        add_to(db, service, target, order, customer)
        _send_order(db, settings, send, order, customer, fallback_url,
                    f"Your plan was added to your eSIM (ICCID {target.iccid}). It's already on"
                    " your phone, so there's nothing new to install.")  # fmt: skip
        return 1
    sim = issue(db, settings, service, order, customer)
    _send_order(db, settings, send, order, customer, fallback_url,
                "Your eSIM is on its way: look out for a second email with the QR code."
                if sim is not None else
                "We're preparing your eSIM and will email the QR code shortly.")  # fmt: skip
    if sim is not None:
        send_esim(db, settings, send, service, customer, order)
    else:
        _rescue(db, settings, send, order, fallback_url)
    return 1


def _rescue(db: Session, settings: Settings, send: Send, order: StoreOrder | None,
            fallback_url: str | None = None) -> None:  # fmt: skip
    """A paid new-eSIM order got no eSIM: raise its alarm and tell the customer (see
    services/esim_rescue.py)."""
    if order is None:
        return
    from app.services import esim_rescue

    try:
        with db.begin_nested():
            esim_rescue.raise_alarm(db, settings, send, order, fallback_url)
    except Exception:  # the worker raises it on its next round
        log.exception("Could not raise the eSIM alarm for order %s", order.number)


def _refunded(db: Session, *, tenant_id: uuid.UUID | None, order_id: str | None) -> None:
    """A refund before the eSIM was issued cancels the service that was waiting for it."""
    stmt = (
        select(CustomerService).join(StoreOrder, StoreOrder.id == CustomerService.order_id)
        .where(StoreOrder.status == "refunded",
               CustomerService.status.in_(("pending_kyc", "awaiting_stock")))
    )  # fmt: skip
    if order_id:
        stmt = stmt.where(StoreOrder.id == order_id)
    if tenant_id:
        stmt = stmt.where(StoreOrder.tenant_id == tenant_id)
    for s in db.scalars(stmt.limit(50)):
        s.status = "cancelled"
        s.status_note = "Order refunded."
        s.ended_at = utcnow()
        o = db.get(StoreOrder, s.order_id) if s.order_id else None
        if o is not None:
            o.fulfilment = "cancelled"
            o.fulfilment_note = "Refunded before the eSIM was issued."
    db.flush()


def quiet(send: Send, order: StoreOrder | None) -> Send:
    """No emails for an API order whose caller tells its customer itself."""
    if order is None or order.email_customer:
        return send
    return lambda *_: False


# ---------------------------------------------------------------- the service


def data_mb(b: CatalogueBundle | None) -> Decimal | None:
    """The plan's data cap in MB (None: no bundle, or unlimited data)."""
    if b is None or b.data_unlimited:
        return None
    return priced_mb(b)


def priced_mb(b: CatalogueBundle) -> Decimal:
    """The MB a bundle is priced on: its data, or for unlimited data the usage it is priced on."""
    amount = Decimal(b.data_amount or 0)
    return amount * 1024 if b.data_unit == "GB" else amount


def _service_for(db: Session, order: StoreOrder, customer: Customer) -> CustomerService:
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == order.id))
    if s is not None:
        return s
    b = db.get(CatalogueBundle, order.bundle_id)
    c = db.get(PartnerCatalogue, order.catalogue_id)
    s = CustomerService(
        # A B2C API caller knows the plan by the one id it got back.
        id=order.id if order.channel == "b2c" else str(uuid.uuid4()),
        tenant_id=order.tenant_id, customer_id=customer.id, order_id=order.id,
        catalogue_id=order.catalogue_id, bundle_id=order.bundle_id,
        supplier_id=order.supplier_id or (c.supplier_id if c else None),
        plan_name=order.plan_name, service=b.service if b else "data", data_mb=data_mb(b),
        data_unlimited=bool(b and b.data_unlimited),
        voice_minutes=b.voice_minutes if b and b.service == "full" else None,
        sms_count=b.sms_count if b and b.service == "full" else None,
        validity_days=order.validity_days, countries=cat.area_countries(c, order.area) if c else [],
        status="awaiting_stock",
        billing_type=b.billing_type if b else "one_time",
        billing_period=b.billing_period if b else None,
        chain=rating.chain_ids(db, order.tenant_id),
    )  # fmt: skip
    db.add(s)
    db.flush()
    return s


# ---------------------------------------------------------------- taking an eSIM from stock


def _owners(db: Session, tenant_id: uuid.UUID, own_only: bool = False) -> list[uuid.UUID | None]:
    """Whose stock a sale may use, in order: the seller's, each account above, then free.
    `own_only` (B2C API sales): only what is allotted to the seller."""
    if own_only:
        return [tenant_id]
    return [tenant_id, *ancestor_ids(db, tenant_id), None]


def supply_type_of(db: Session, catalogue_id: str | None) -> str | None:
    """The type (travel, local, iot) of the catalogue a plan was sold from: its eSIM must be
    stock of that type."""
    c = db.get(PartnerCatalogue, catalogue_id) if catalogue_id else None
    return c.supply_type if c is not None else None


def find_sim(db: Session, supplier_id: str | None, service: str,
             tenant_id: uuid.UUID, supply_type: str | None = None,
             own_only: bool = False) -> SimCard | None:  # fmt: skip
    """The eSIM to give: matching supplier, type (travel, local, iot) and kind (a full-service
    SIM can carry a data plan when no data-only SIM is left), soonest to expire first. Locked
    until the sale commits."""
    if not supplier_id:
        return None
    kinds = ("F",) if service == "full" else ("D", "F")
    today = date.today()
    for owner in _owners(db, tenant_id, own_only):
        for kind in kinds:
            stmt = select(SimCard).where(
                SimCard.status == "available", SimCard.form_factor == "esim",
                SimCard.supplier_id == supplier_id, SimCard.service_type == kind,
                SimCard.tenant_id.is_(None),
                func.json_contains(SimCard.secret_fields, '"activation_code"') == 1,
                or_(SimCard.expires_on.is_(None), SimCard.expires_on >= today),
                SimCard.partner_id == owner if owner is not None else SimCard.partner_id.is_(None),
                *([SimCard.supply_type == supply_type] if supply_type else []),
            ).order_by(SimCard.expires_on.is_(None), SimCard.expires_on, SimCard.received_on,
                       SimCard.iccid)  # fmt: skip
            sim = db.scalar(stmt.limit(1).with_for_update(skip_locked=True))
            if sim is not None:
                return sim
    return None


def own_stock(db: Session, tenant_id: uuid.UUID, supplier_id: str | None, service: str,
              supply_type: str | None = None) -> int:  # fmt: skip
    """How many eSIMs allotted to the account a B2C sale of such a plan could take now."""
    if not supplier_id:
        return 0
    return int(db.scalar(select(func.count()).select_from(SimCard).where(
        SimCard.status == "available", SimCard.form_factor == "esim",
        SimCard.supplier_id == supplier_id, SimCard.partner_id == tenant_id,
        SimCard.service_type.in_(("F",) if service == "full" else ("D", "F")),
        SimCard.tenant_id.is_(None),
        func.json_contains(SimCard.secret_fields, '"activation_code"') == 1,
        or_(SimCard.expires_on.is_(None), SimCard.expires_on >= date.today()),
        *([SimCard.supply_type == supply_type] if supply_type else []),
    )) or 0)  # fmt: skip


def issue(db: Session, settings: Settings, service: CustomerService, order: StoreOrder | None,
          customer: Customer) -> SimCard | None:  # fmt: skip
    """Give the service an eSIM from stock. None (and "awaiting_stock") when none is left.

    One eSIM goes to one customer only, whatever runs at the same time (the webhook, the order
    page, an admin's "Issue now"): the service row is locked so it is issued once, the SIM row is
    picked with FOR UPDATE SKIP LOCKED so two sales never wait on or take the same SIM, and the
    SIM is claimed with a conditional UPDATE (only while still available and unowned), so even a
    change made outside this code can't hand it out twice. A unique index on the original
    service per SIM (migration 0035) backs this up in the database."""
    db.refresh(service, with_for_update=True)
    if service.sim_id:
        return db.get(SimCard, service.sim_id)
    if service.status == "cancelled":  # cancelled while this was waiting for the lock
        return None
    sold = order or _order_of(db, service)
    own_only = sold is not None and sold.channel == "b2c"
    now = utcnow()
    sim = None
    for _ in range(5):
        sim = find_sim(db, service.supplier_id, service.service, service.tenant_id,
                       supply_type_of(db, service.catalogue_id), own_only)  # fmt: skip
        if sim is None:
            break
        claimed = db.execute(
            update(SimCard)
            .where(SimCard.id == sim.id, SimCard.status == "available", SimCard.tenant_id.is_(None))
            .values(status="assigned", tenant_id=service.tenant_id)
            .execution_options(synchronize_session=False)
        ).rowcount  # type: ignore[attr-defined]
        if claimed == 1:
            break
        log.warning("eSIM %s was taken by another sale; trying the next one", sim.iccid)
        sim = None
    if sim is not None:
        db.refresh(sim)
    if sim is None:
        service.status = "awaiting_stock"
        service.status_note = (
            "No matching eSIM in the account's allotted stock. Allot stock, then issue it again."
            if own_only else "No matching eSIM in stock. Load stock, then issue it again."
        )  # fmt: skip
        if order is not None:
            order.fulfilment = "awaiting_stock"
            order.fulfilment_note = service.status_note
        db.flush()
        return None
    sim.status = "assigned"
    sim.status_changed_at = now
    sim.assigned_at = sim.assigned_at or now
    sim.tenant_id = service.tenant_id
    sim.subscriber_id = customer.id[:50]
    sim.assigned_to = customer.full_name[:200]
    sim.order_ref = order.number if order else sim.order_ref
    # The owner record: its primary key is the SIM, so a second owner fails in the database.
    db.add(CustomerSim(sim_id=sim.id, customer_id=customer.id, tenant_id=service.tenant_id,
                       iccid=sim.iccid, assigned_at=now))  # fmt: skip
    db.add(SimEvent(
        id=str(uuid.uuid4()), sim_id=sim.id, at=now, action="assigned", from_status="available",
        to_status="assigned", changes={"customer": customer.email, "order": sim.order_ref},
        note=f"Issued for shop order {sim.order_ref}" if sim.order_ref else "Issued to a customer",
        actor=ACTOR,
    ))  # fmt: skip
    service.sim_id = sim.id
    service.iccid = sim.iccid
    service.msisdn = sim.msisdn
    service.status = "ready"
    service.status_note = None
    service.issued_at = now
    if order is not None:
        order.fulfilment = "delivered"
        order.fulfilment_note = None
    db.flush()
    return sim


# ---------------------------------------------------------------- an eSIM the customer has

# An eSIM that can take another plan: given out and not stopped for good.
IN_USE = ("assigned", "active")


def reusable(db: Session, tenant_id: uuid.UUID, email: str, supplier_id: str | None,
             service: str, supply_type: str | None = None) -> list[SimCard]:  # fmt: skip
    """The eSIMs a customer of this shop already holds that a new plan can go on: from the
    plan's supplier (an eSIM only works on its own supplier's network), still in use, and able
    to carry the plan (a plan with calls and texts needs a full-service eSIM). Oldest first.

    Empty for a new customer, or one whose eSIMs are all from other suppliers: then the shop
    doesn't ask and a new eSIM comes from stock."""
    if not supplier_id or not email:
        return []
    email = email.strip().lower()
    customer = db.scalar(
        select(Customer).where(Customer.tenant_id == tenant_id, Customer.email == email)
    )
    if customer is None:
        return []
    stmt = (
        select(SimCard).join(CustomerSim, CustomerSim.sim_id == SimCard.id)
        .where(CustomerSim.customer_id == customer.id, CustomerSim.tenant_id == tenant_id,
               SimCard.supplier_id == supplier_id, SimCard.status.in_(IN_USE))
        .order_by(CustomerSim.assigned_at, SimCard.iccid)
    )  # fmt: skip
    if service == "full":
        stmt = stmt.where(SimCard.service_type == "F")
    if supply_type:
        stmt = stmt.where(SimCard.supply_type == supply_type)
    return list(db.scalars(stmt))


def plans_on(db: Session, sim_id: str) -> list[CustomerService]:
    """The plans an eSIM carries (not the cancelled ones), first bought first."""
    return list(db.scalars(
        select(CustomerService).where(CustomerService.sim_id == sim_id,
                                      CustomerService.status != "cancelled")
        .order_by(CustomerService.created_at, CustomerService.id)
    ))  # fmt: skip


def data_text(mb: Decimal | None, unlimited: bool = False) -> str:
    if unlimited:
        return cat.UNLIMITED
    if mb is None:
        return ""
    m = float(mb)
    return f"{m / 1024:g} GB" if m >= 1024 else f"{m:g} MB"


def plan_out(s: CustomerService) -> dict[str, Any]:
    return {
        "id": s.id, "plan_name": s.plan_name, "data": data_text(s.data_mb, s.data_unlimited),
        "validity_days": s.validity_days, "countries": list(s.countries or []),
        "service": s.service, "status": s.status,
    }  # fmt: skip


def esim_out(db: Session, sim: SimCard) -> dict[str, Any]:
    """An eSIM and the plans on it, for the customer (the order page, the checkout choice)."""
    return {"id": sim.id, "iccid": sim.iccid,
            "plans": [plan_out(s) for s in plans_on(db, sim.id)]}  # fmt: skip


def _target(db: Session, order: StoreOrder, customer: Customer,
            service: CustomerService) -> SimCard | None:  # fmt: skip
    """The eSIM the customer chose at checkout, if it can still take this plan. Checked again
    here (it may have been stopped since): if it can't, a new eSIM comes from stock instead."""
    if not order.target_sim_id:
        return None
    if service.sim_id:
        return db.get(SimCard, service.sim_id)
    ok = reusable(
        db,
        order.tenant_id,
        customer.email,
        service.supplier_id,
        service.service,
        supply_type_of(db, service.catalogue_id),
    )
    sim = next((x for x in ok if x.id == order.target_sim_id), None)
    if sim is None:
        log.info("Order %s: the chosen eSIM can't take the plan; a new one is issued",
                 order.number)  # fmt: skip
    return sim


def add_to(db: Session, service: CustomerService, sim: SimCard, order: StoreOrder | None,
           customer: Customer) -> SimCard:  # fmt: skip
    """Put the plan on an eSIM the customer already has: the eSIM stays theirs, the plan is one
    more service on it (`parent_id`: the plan it follows)."""
    db.refresh(service, with_for_update=True)
    if service.sim_id:
        return sim
    now = utcnow()
    before = plans_on(db, sim.id)
    service.parent_id = before[-1].id if before else None
    service.sim_id = sim.id
    service.iccid = sim.iccid
    service.msisdn = sim.msisdn
    service.status = "ready"
    service.status_note = None
    service.issued_at = now
    service.esim_sent_at = None
    db.add(SimEvent(
        id=str(uuid.uuid4()), sim_id=sim.id, at=now, action="plan_added", from_status=sim.status,
        to_status=sim.status, changes={"customer": customer.email, "plan": service.plan_name,
                                       "order": order.number if order else None},
        note=f"Plan {service.plan_name} added"
        + (f" by shop order {order.number}" if order else ""),
        actor=ACTOR,
    ))  # fmt: skip
    if order is not None:
        order.fulfilment = "delivered"
        order.fulfilment_note = None
    db.flush()
    return sim


# ---------------------------------------------------------------- emails


def _shop(db: Session, tenant_id: uuid.UUID) -> tuple[str, shops.Shop | None]:
    t = db.get(Tenant, tenant_id)
    sf = db.get(Storefront, tenant_id)
    name = (sf.display_name if sf else None) or (t.name if t else "")
    return name, shops.Shop(sf, t) if sf is not None and t is not None else None


def first_name(c: Customer) -> str:
    return c.first_name or c.email.split("@", 1)[0]


def _base_values(db: Session, order: StoreOrder | None, service: CustomerService | None,
                 customer: Customer) -> dict[str, str]:  # fmt: skip
    shop_name, _ = _shop(db, customer.tenant_id)
    plan = order.plan_name if order else (service.plan_name if service else "")
    data = order.data_label if order else None
    if data is None and service and (service.data_mb is not None or service.data_unlimited):
        data = data_text(service.data_mb, service.data_unlimited)
    days = (order.validity_days if order else None) or (service.validity_days if service else None)
    kind = service.service if service else "data"
    return {
        "shop_name": shop_name,
        "order_number": order.number if order else "",
        "plan_name": plan,
        "data": data or "",
        "validity_days": str(days or ""),
        "service": "Data, calls and texts" if kind == "full" else "Data only",
    }


def _send(send: Send, customer: Customer, key: str, values: dict[str, str]) -> bool:
    try:
        return send(customer.tenant_id, key, [(customer.email, first_name(customer))], values)
    except Exception:
        log.exception("Could not queue email %s", key)
        return False


def order_url(db: Session, settings: Settings, order: StoreOrder, fallback_url: str) -> str:
    """The customer's own page for the order, on the shop's address ("" without a shop, and for
    orders of the B2B and B2C APIs: their caller has pages of its own)."""
    if order.channel != "shop":
        return ""
    _, shop = _shop(db, order.tenant_id)
    if shop is None:
        return ""
    base = shops.addresses(settings, shop, fallback_url)[0]
    return f"{base}?order={order.id}&key={order.access_key}"


def _send_order(db: Session, settings: Settings, send: Send, order: StoreOrder,
                customer: Customer, fallback_url: str, next_step: str) -> None:  # fmt: skip
    # A B2C API order: the portal confirmed the payment, and our total is the account's cost.
    if order.confirmation_sent_at is not None or order.channel == "b2c":
        return
    from app.services import engagement

    if not engagement.wants(db, order.tenant_id, "order"):
        order.confirmation_sent_at = utcnow()  # switched off in Engagement: dealt with
        return
    url = order_url(db, settings, order, fallback_url)
    values = {
        **_base_values(db, order, None, customer),
        "total": f"{Decimal(order.total):.2f} {order.currency}",
        "next_step": next_step,
        "order_url": url,
    }
    _send(send, customer, "customer_order", values)
    order.confirmation_sent_at = utcnow()


def split_code(code: str) -> tuple[str, str]:
    """(SM-DP+ address, matching id) from an LPA activation code: LPA:1$smdp.example$MATCH."""
    parts = code.split("$")
    if len(parts) >= 3 and parts[0].upper().startswith("LPA:"):
        return parts[1], parts[2]
    return "", code


def esim_values(settings: Settings, sim: SimCard) -> dict[str, str]:
    secrets = sim_inventory.unseal(sim_inventory.crypto(settings), sim.secrets_enc)
    code = secrets.get("activation_code") or ""
    smdp, matching = split_code(code)
    return {
        "activation_code": code,
        "smdp_address": smdp or (sim.smdp_address or ""),
        "matching_id": matching,
        "iccid": sim.iccid,
        "install_url": "https://esimsetup.apple.com/esim_qrcode_provisioning?carddata="
        + quote(code, safe=""),
    }


def service_tips(service: CustomerService) -> str:
    if service.service == "full":
        number = f" Your number is {service.msisdn}." if service.msisdn else ""
        return (f"This plan includes {service.voice_minutes or 0} minutes of calls and"
                f" {service.sms_count or 0} texts.{number}")  # fmt: skip
    return "This plan is data only: use WhatsApp, FaceTime or other apps for calls and messages."


def send_esim(db: Session, settings: Settings, send: Send, service: CustomerService,
              customer: Customer, order: StoreOrder | None, *,
              how_to: bool = True) -> bool:  # fmt: skip
    """The eSIM email (and the how-to guide after it, when the account sends one)."""
    sim = db.get(SimCard, service.sim_id) if service.sim_id else None
    if sim is None:
        raise FulfilmentError("No eSIM has been issued for this service yet.")
    base = _base_values(db, order, service, customer)
    values = {**base, **esim_values(settings, sim)}
    if not values["activation_code"]:
        raise FulfilmentError("This eSIM has no activation code in stock.")
    sent = _send(send, customer, "customer_esim", values)
    service.esim_sent_at = utcnow()
    from app.services import engagement

    if how_to and engagement.wants(db, service.tenant_id, "how_to"):
        _send(send, customer, "customer_how_to",
              {**base, "iccid": sim.iccid, "service_tips": service_tips(service)})  # fmt: skip
        service.how_to_sent_at = utcnow()
    db.flush()
    return sent


def send_how_to(db: Session, send: Send, service: CustomerService) -> bool:
    """The how-to guide on its own (install, data roaming, picking a network by hand)."""
    customer = service.customer
    sim = db.get(SimCard, service.sim_id) if service.sim_id else None
    values = {**_base_values(db, _order_of(db, service), service, customer),
              "iccid": sim.iccid if sim else (service.iccid or ""),
              "service_tips": service_tips(service)}  # fmt: skip
    sent = _send(send, customer, "customer_how_to", values)
    service.how_to_sent_at = utcnow()
    db.flush()
    return sent


# ---------------------------------------------------------------- later steps, by people


def _order_of(db: Session, s: CustomerService) -> StoreOrder | None:
    return db.get(StoreOrder, s.order_id) if s.order_id else None


def review_kyc(db: Session, settings: Settings, send: Send, customer: Customer, *,
               approve: bool, note: str | None, actor: str) -> int:  # fmt: skip
    """Approve or reject a customer's identity check. Approving issues the eSIMs that waited for
    it; rejecting cancels them and tells the customer. Returns how many services changed."""
    if customer.kyc_status == "none":
        raise FulfilmentError("This customer hasn't sent identity details.")
    now = utcnow()
    customer.kyc_status = "approved" if approve else "rejected"
    customer.kyc_reviewed_at = now
    customer.kyc_reviewed_by = actor
    customer.kyc_note = (note or "").strip()[:500] or None
    waiting = [s for s in customer.services if s.status == "pending_kyc"]
    for s in waiting:
        order = _order_of(db, s)
        if approve:
            target = _target(db, order, customer, s) if order is not None else None
            if target is not None:
                add_to(db, s, target, order, customer)
            elif issue(db, settings, s, order, customer) is not None:
                send_esim(db, settings, send, s, customer, order)
            else:
                _rescue(db, settings, send, order)
        else:
            s.status = "cancelled"
            s.status_note = "Identity check not passed."
            s.ended_at = now
            if order is not None:
                order.fulfilment = "cancelled"
                order.fulfilment_note = "Identity check not passed. Refund the payment if due."
            _send(send, customer, "customer_kyc_rejected", {
                **_base_values(db, order, s, customer),
                "reason": customer.kyc_note or "",
            })  # fmt: skip
    db.flush()
    return len(waiting)


def retry(db: Session, settings: Settings, send: Send, service: CustomerService) -> bool:
    """Try again to issue an eSIM for a service waiting for stock."""
    if service.status != "awaiting_stock":
        raise FulfilmentError("Only a service waiting for stock can be issued again.")
    customer = service.customer
    order = _order_of(db, service)
    send = quiet(send, order)
    sim = issue(db, settings, service, order, customer)
    if sim is None:
        return False
    send_esim(db, settings, send, service, customer, order)
    return True


MOVES: dict[str, tuple[str, ...]] = {
    "ready": ("active", "suspended", "cancelled"),
    "active": ("suspended", "expired", "cancelled"),
    "suspended": ("active", "cancelled"),
    "expired": ("cancelled",),
    "pending_kyc": ("cancelled",),
    "awaiting_stock": ("cancelled",),
    "cancelled": (),
}
SIM_STATUS = {"active": "active", "suspended": "suspended", "cancelled": "terminated",
              "expired": "terminated"}  # fmt: skip
RUNNING = ("ready", "active", "suspended")


def _sim_after(db: Session, service: CustomerService, before: str, to: str) -> str | None:
    """The status a SIM takes when one of its plans changes (None: it stays as it is). A SIM ends
    with its last plan: while another plan on it still runs, ending this one leaves the SIM alone,
    except that a SIM paused with this plan is switched back on for an active one."""
    new = SIM_STATUS.get(to)
    if new != "terminated":
        return new
    others = set(db.scalars(select(CustomerService.status).where(
        CustomerService.sim_id == service.sim_id, CustomerService.id != service.id,
        CustomerService.status.in_(RUNNING))))  # fmt: skip
    if not others:
        return new
    return "active" if before == "suspended" and "active" in others else None


def set_status(db: Session, service: CustomerService, to: str, note: str | None,
               actor: str) -> None:  # fmt: skip
    """Change a service by hand (switched on, paused, ended), and its SIM with it (_sim_after)."""
    if to not in MOVES.get(service.status, ()):
        raise FulfilmentError(f"A {service.status.replace('_', ' ')} service can't be set to"
                              f" {to.replace('_', ' ')}.")  # fmt: skip
    now = utcnow()
    before = service.status
    service.status = to
    service.status_note = (note or "").strip()[:300] or None
    if to == "active" and service.activated_at is None:
        service.activated_at = now
        if service.validity_days:
            service.expires_at = now + timedelta(days=service.validity_days)
    if to in ("cancelled", "expired"):
        service.ended_at = now
    sim = db.get(SimCard, service.sim_id) if service.sim_id else None
    new = _sim_after(db, service, before, to) if sim is not None else None
    if sim is not None and new and sim.status != new and sim.status != "terminated":
        db.add(SimEvent(
            id=str(uuid.uuid4()), sim_id=sim.id, at=now, action="status", from_status=sim.status,
            to_status=new, changes={"service": service.id}, note=f"Customer service {to}",
            actor=actor,
        ))  # fmt: skip
        sim.status = new
        sim.status_changed_at = now
        if new == "active" and sim.activated_at is None:
            sim.activated_at = now
        if new == "terminated":
            sim.terminated_at = now
    log.info("Service %s: %s -> %s by %s", service.id, before, to, actor)
    db.flush()


def refresh_expired(db: Session, tenant_ids: list[uuid.UUID] | None) -> int:
    """Active services past their end date become expired (checked when lists are read)."""
    stmt = select(CustomerService).where(CustomerService.status == "active",
                                         CustomerService.expires_at < utcnow())  # fmt: skip
    if tenant_ids is not None:
        stmt = stmt.where(CustomerService.tenant_id.in_(tenant_ids))
    n = 0
    for s in db.scalars(stmt.limit(500)):
        set_status(db, s, "expired", "Validity ended.", "system")
        n += 1
    return n


def summary_values(s: CustomerService) -> dict[str, Any]:
    """Used by the admin screens: how much of the plan is left, as far as is known."""
    left = None
    if s.data_mb is not None and s.data_used_mb is not None:
        left = max(Decimal(s.data_mb) - Decimal(s.data_used_mb), Decimal(0))
    days_left = None
    if s.expires_at is not None:
        days_left = max((s.expires_at - utcnow()).days, 0)
    return {"data_left_mb": float(left) if left is not None else None, "days_left": days_left}
