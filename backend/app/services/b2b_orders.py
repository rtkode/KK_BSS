"""Orders placed through the two APIs, where the account took its customer's money itself.

The order's total is what the account pays (its rate card's price): what it charged its own
customer is not known here, so its reports show such a sale without a margin of its own. The
customer is only emailed when asked. The `channel` says which API:

- b2b: the account's own system buys a plan. It is paid from the prepaid wallet
  (services/wallets), so only accounts on wallet billing can order. Stock as for the hosted shop.
- b2c: the account's own portal assigns a plan its subscriber paid for there. Only catalogues
  open for B2C, and eSIMs allotted to the account. Paid from the wallet when the account has one;
  otherwise nothing is taken now and the account is billed for activation and usage, as always.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    ApiCredential,
    Customer,
    CustomerService,
    CustomerSim,
    SimCard,
    StoreOrder,
    Tenant,
)
from app.models.base import utcnow
from app.services import customers, finance, fulfilment, payments, rating, wallets
from app.services import storefronts as shops


class OrderError(Exception):
    def __init__(self, code: str, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


NO_BALANCE = OrderError(
    "insufficient_balance", "The wallet doesn't have enough balance for this plan.", 402
)
REUSED = OrderError("reference_used", "This reference was already used for another order.")
ISSUED = OrderError("already_issued", "The eSIM is already issued, so the order can't be cancelled")
NO_PLAN = OrderError("plan_not_found", "This plan isn't on sale.", 404)


IDENTITY = OrderError("identity_check_needed", "This plan needs an identity check, which this API"
                      " doesn't do. Sell it in the shop.")  # fmt: skip
API_NAME = {"b2b": "B2B API", "b2c": "B2C API"}


def shelf(db: Session, tenant: Tenant, channel: str = "b2b") -> shops.Shelf:
    return shops.Shelf.load(db, tenant.id, b2c=channel == "b2c", cover=False)


def own_price(db: Session, tenant: Tenant, o: shops.Offer, currency: str) -> Decimal | None:
    pays = finance.chain_pays(db, [tenant], o.catalogue, o.bundle, currency,
                              o.catalogue.supplier_id or "", countries=o.countries)  # fmt: skip
    return wallets.cents(pays[0]) if pays and pays[0] is not None else None


def plans(db: Session, tenant: Tenant, country: str | None = None) -> list[dict[str, Any]]:
    """Every plan on sale the account's rate card prices, cheapest first."""
    on_sale = shelf(db, tenant)
    if not on_sale.currency:
        return []
    iso = country.strip().upper() if country else None
    out = []
    for o in on_sale.offers():
        if iso and iso not in o.countries:
            continue
        price = own_price(db, tenant, o, on_sale.currency)
        if price is None:
            continue
        b = o.bundle
        full = b.service == "full"
        mb = fulfilment.data_mb(b)
        out.append({
            "id": o.id, "name": b.name or shops.data_label(b), "catalogue": o.catalogue.name,
            "region": o.area_name, "service": b.service, "data": shops.data_label(b),
            "data_mb": float(mb) if mb is not None else None,
            "voice_minutes": b.voice_minutes if full else None,
            "sms_count": b.sms_count if full else None, "validity_days": b.validity_days,
            "countries": list(o.countries), "currency": on_sale.currency, "price": float(price),
            "retail_price": shops.money(o.price),
        })  # fmt: skip
    out.sort(key=lambda p: (p["price"], p["name"]))
    return out


def offer(db: Session, tenant: Tenant, plan_id: str) -> dict[str, Any]:
    p = next((x for x in plans(db, tenant) if x["id"] == plan_id), None)
    if p is None:
        raise NO_PLAN
    return p


def country_of(plan: dict[str, Any], country: str | None) -> str | None:
    iso = (country or "").strip().upper()
    if iso in plan["countries"]:
        return iso
    return plan["countries"][0] if len(plan["countries"]) == 1 else None


def needs_identity(db: Session, tenant_id: uuid.UUID, service: str) -> bool:
    """Whether a plan of this kind waits for an identity check before its eSIM is issued."""
    eff = customers.settings_for(db, tenant_id)
    return bool(eff.kyc_for(service) and eff.kyc_hold)


def check(db: Session, tenant: Tenant, plan_id: str,
          channel: str = "b2b") -> tuple[shops.Offer, str]:  # fmt: skip
    """The plan, if this account may order it. The same checks in both environments."""
    on_sale = shelf(db, tenant, channel)
    o = on_sale.offer(plan_id)
    if o is None or not on_sale.currency:
        raise NO_PLAN
    if channel == "b2b":
        if own_price(db, tenant, o, on_sale.currency) is None:
            raise NO_PLAN
        if not wallets.on_wallet(db, tenant.id):
            raise OrderError("wallet_needed", "Orders are paid from the prepaid wallet: this"
                             " account isn't on wallet billing.")  # fmt: skip
    if needs_identity(db, tenant.id, o.bundle.service):
        raise IDENTITY
    return o, on_sale.currency


def by_reference(db: Session, tenant_id: uuid.UUID, reference: str) -> StoreOrder | None:
    return db.scalar(select(StoreOrder).where(StoreOrder.tenant_id == tenant_id,
                                              StoreOrder.api_reference == reference))  # fmt: skip


def _same(old: StoreOrder, plan_id: str, channel: str, email: str) -> StoreOrder:
    if plan_id_of(old) != plan_id or old.channel != channel:
        raise REUSED
    if channel == "b2c" and old.email != email:  # never one subscriber's eSIM for another
        raise REUSED
    return old


def plan_id_of(o: StoreOrder) -> str:
    return f"{o.bundle_id}.{o.area}" if o.area else o.bundle_id


def today(
    db: Session, key_ids: list[uuid.UUID], *, lock: bool = False
) -> dict[uuid.UUID, tuple[int, Decimal]]:
    """Orders and money each key has used of its daily limits (UTC day; cancelled ones don't
    count). `lock`: read what is saved right now, not this transaction's older view."""
    start = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    q = (
        select(StoreOrder.api_credential_id, func.count(), func.sum(StoreOrder.total))
        .where(StoreOrder.api_credential_id.in_(key_ids), StoreOrder.status == "paid",
               StoreOrder.created_at >= start)
        .group_by(StoreOrder.api_credential_id)
    )  # fmt: skip
    rows = db.execute(q.with_for_update(read=True) if lock else q)
    return {k: (n, Decimal(total or 0)) for k, n, total in rows if k is not None}


def _within_limits(db: Session, key: ApiCredential, price: Decimal) -> None:
    """Stop a leaked key or a loop in the caller's code from emptying the wallet. The key's row
    is locked until the order is saved, so orders sent together can't slip past."""
    if key.daily_orders is None and key.daily_spend is None:
        return
    db.refresh(key, with_for_update=True)
    count, spent = today(db, [key.id], lock=True).get(key.id, (0, Decimal(0)))
    if key.daily_orders is not None and count >= key.daily_orders:
        raise OrderError("daily_limit_reached", "This key has reached its number of orders for"
                         " today (UTC).", 429)  # fmt: skip
    if key.daily_spend is not None and spent + price > key.daily_spend:
        raise OrderError("daily_limit_reached", "This order would go over the key's spending"
                         " limit for today (UTC).", 429)  # fmt: skip


def place(
    db: Session, tenant: Tenant, key: ApiCredential, *, plan_id: str, reference: str, email: str,
    first_name: str | None, last_name: str | None, country: str | None, email_customer: bool,
    phone: str | None = None, iccid: str | None = None, channel: str = "b2b",
) -> StoreOrder:  # fmt: skip
    """Make the order and pay it from the wallet, in one transaction (the caller commits, then
    has it fulfilled). `iccid` (b2c): add the plan to this eSIM of the same customer. Raises
    OrderError with nothing kept but the wallet's note of a refusal."""
    email = email.strip().lower()
    old = by_reference(db, tenant.id, reference)
    if old is not None:
        return _same(old, plan_id, channel, email)
    o, currency = check(db, tenant, plan_id, channel)
    target = _checked_customer(db, tenant.id, o, email, iccid) if channel == "b2c" else None
    cost = own_price(db, tenant, o, currency) or Decimal(0)
    _within_limits(db, key, cost)
    try:
        charges = wallets.charges_for(db, tenant, o.catalogue, o.bundle, currency, o.countries)
        locked = wallets.reserve(db, charges)
    except wallets.Refused as refused:
        db.rollback()
        wallets.note_refusal(db, refused)
        db.commit()
        if refused.tenant_id == tenant.id and refused.balance:
            raise NO_BALANCE from None
        # An account above it: not this caller's business.
        raise OrderError("plan_unavailable", wallets.UNAVAILABLE) from None
    # Not on wallet billing (b2c only): nothing is taken now, the price is kept for reports.
    paid = next((c.amount for c in charges if c.tenant_id == tenant.id), None)
    price = cost if paid is None else paid
    iso = country_of({"countries": o.countries}, country)
    said = (("first_name", first_name), ("last_name", last_name), ("phone", phone))
    details = {k: v.strip() for k, v in said if v and v.strip()}
    order = StoreOrder(
        id=str(uuid.uuid4()), number=payments.new_number(db, tenant), tenant_id=tenant.id,
        access_key=secrets.token_urlsafe(24), status="pending", email=email,
        country_iso2=iso, bundle_id=o.bundle.id, catalogue_id=o.catalogue.id, area=o.area or None,
        plan_name=o.bundle.name or shops.data_label(o.bundle),
        data_label=shops.data_label(o.bundle),
        validity_days=o.bundle.validity_days, currency=currency, price=price, discount=Decimal(0),
        total=price, provider="partner" if paid is None else "wallet", mode="live", channel=channel,
        api_reference=reference, api_credential_id=key.id, target_sim_id=target,
        email_customer=email_customer, customer_data={"details": details},
    )  # fmt: skip
    db.add(order)
    try:
        db.flush()
    except IntegrityError:  # the same reference sent twice at the same moment
        db.rollback()
        old = by_reference(db, tenant.id, reference)
        if old is None:
            raise
        return _same(old, plan_id, channel, email)
    finance.snapshot(db, order)
    wallets.hold(db, locked, charges, order)
    payments.mark_paid(db, order, None)
    return order


def _checked_customer(db: Session, tenant_id: uuid.UUID, o: shops.Offer, email: str,
                      iccid: str | None) -> str | None:  # fmt: skip
    """The eSIM (its id) the plan goes on, if the customer holds it and it can take the plan."""
    known = db.scalar(select(Customer).where(Customer.tenant_id == tenant_id,
                                             Customer.email == email))  # fmt: skip
    if known is not None and known.status == "blocked":
        raise OrderError("customer_blocked", "This customer is blocked.")
    if iccid is None:
        return None
    held = known and db.scalar(select(CustomerSim.sim_id).where(
        CustomerSim.iccid == iccid, CustomerSim.customer_id == known.id))  # fmt: skip
    if not held:
        raise OrderError("esim_not_found", "This customer has no eSIM with this ICCID.", 404)
    fits = fulfilment.reusable(db, tenant_id, email, o.catalogue.supplier_id, o.bundle.service,
                               o.catalogue.supply_type)  # fmt: skip
    if held not in {x.id for x in fits}:
        raise OrderError("esim_cannot_take_plan", "This eSIM can't take this plan: it has ended,"
                         " or the plan is from another network. Assign a new eSIM.")  # fmt: skip
    return str(held)


def recent(db: Session, tenant_id: uuid.UUID, reference: str | None, limit: int,
           offset: int) -> list[StoreOrder]:  # fmt: skip
    q = select(StoreOrder).where(StoreOrder.tenant_id == tenant_id, StoreOrder.channel == "b2b")
    if reference:
        q = q.where(StoreOrder.api_reference == reference)
    return list(db.scalars(q.order_by(StoreOrder.created_at.desc(), StoreOrder.id)
                           .limit(limit).offset(offset)))  # fmt: skip


def get(db: Session, tenant_id: uuid.UUID, order_id: str,
        channel: str = "b2b") -> StoreOrder | None:  # fmt: skip
    o = db.get(StoreOrder, order_id[:36])
    return o if o is not None and o.tenant_id == tenant_id and o.channel == channel else None


def cancel(db: Session, tenant_id: uuid.UUID, order_id: str,
           channel: str = "b2b") -> StoreOrder | None:  # fmt: skip
    o = get(db, tenant_id, order_id, channel)
    if o is None:
        return None
    # The service first, as `fulfilment.issue` does, so the two can't cross.
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == o.id)
                  .with_for_update().execution_options(populate_existing=True))  # fmt: skip
    db.refresh(o, with_for_update=True)
    if o.status == "refunded":
        return o
    if o.status != "paid" or o.fulfilment != "awaiting_stock" or s is None or s.sim_id:
        raise ISSUED if s is not None and s.sim_id else OrderError(
            "cannot_cancel", "This order can't be cancelled now. Try again shortly.")  # fmt: skip
    wallets.refund(db, o)
    o.status = "refunded"
    o.fulfilment = "cancelled"
    o.fulfilment_note = f"Cancelled through the {API_NAME[channel]}."
    s.status = "cancelled"
    s.status_note = "Order cancelled."
    s.ended_at = utcnow()
    db.flush()
    return o


# ---------------------------------------------------------------- what the API shows


def install(settings: Settings, sim: SimCard) -> dict[str, str] | None:
    v = fulfilment.esim_values(settings, sim)
    if not v["activation_code"]:
        return None
    return {"activation_code": v["activation_code"], "smdp_address": v["smdp_address"],
            "matching_id": v["matching_id"], "ios_install_url": v["install_url"]}  # fmt: skip


def state(o: StoreOrder) -> str:
    if o.status == "refunded" or o.fulfilment == "cancelled":
        return "cancelled"
    if o.fulfilment in ("delivered", "awaiting_stock"):
        return o.fulfilment
    return "processing"


def sim_of(db: Session, o: StoreOrder) -> SimCard | None:
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == o.id))
    return db.get(SimCard, s.sim_id) if s is not None and s.sim_id else None


def out(db: Session, settings: Settings, o: StoreOrder, show_esim: bool) -> dict[str, Any]:
    sim = sim_of(db, o)
    return {
        "id": o.id, "number": o.number, "reference": o.api_reference, "status": state(o),
        "plan_id": plan_id_of(o), "plan_name": o.plan_name, "data": o.data_label,
        "validity_days": o.validity_days, "country": o.country_iso2, "price": float(o.total),
        "currency": o.currency, "customer_email": o.email, "created_at": o.created_at,
        "iccid": sim.iccid if sim is not None else None,
        "install": install(settings, sim) if sim is not None and show_esim else None,
    }  # fmt: skip


def plan_use(db: Session, services: list[CustomerService]) -> list[dict[str, Any]]:
    """Plans with their usage, as both APIs show them."""
    used = {u.service_id: u for cid in {s.customer_id for s in services}
            for u in rating.customer_usage(db, cid)}  # fmt: skip
    numbers = {o.id: o.number for o in db.scalars(select(StoreOrder).where(
        StoreOrder.id.in_([s.order_id for s in services if s.order_id] or [""])))}  # fmt: skip
    rows = []
    for s in services:
        u = used.get(s.id)
        seen = u if u is not None and u.records else None
        mb = float(seen.mb) if seen else (
            float(s.data_used_mb) if s.data_used_mb is not None else None)  # fmt: skip
        rows.append({
            "order_number": numbers.get(s.order_id or ""), "plan_name": s.plan_name,
            "status": s.status, "data_mb": float(s.data_mb) if s.data_mb is not None else None,
            "data_used_mb": mb, "validity_days": s.validity_days, "activated_at": s.activated_at,
            "expires_at": s.expires_at, "last_used_at": seen.last_used_at if seen else None,
        })  # fmt: skip
    return rows


def esim(db: Session, settings: Settings, tenant_id: uuid.UUID,
         iccid: str) -> dict[str, Any] | None:  # fmt: skip
    sim = db.scalar(
        select(SimCard).join(CustomerSim, CustomerSim.sim_id == SimCard.id)
        .where(SimCard.iccid == iccid, CustomerSim.tenant_id == tenant_id,
               SimCard.form_factor == "esim")
    )  # fmt: skip
    if sim is None:
        return None
    return {"iccid": sim.iccid, "status": sim.status, "install": install(settings, sim),
            "plans": plan_use(db, fulfilment.plans_on(db, sim.id))}  # fmt: skip
