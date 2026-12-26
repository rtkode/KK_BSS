"""MVNO subscriptions: selling one, renewing it, and what happens when a payment fails.

  subscribe -> the first bill (`MvnoCharge`, kind first) and its payment page
     paid -> identity check when the account asks for one (pending_kyc)
          -> a SIM from the MVNO stock (awaiting_sim until there is one)
               eSIM: active at once, QR code by email
               physical SIM: shipping, active when it is switched on
  before the paid period ends
     auto debit off: reminders (the account's days, e.g. 7, 3 and 1 before) to renew by card
     auto debit on: an alert with the amount and date, then the saved card is charged
  charged -> payment email, the next period starts where the last one ended
  refused -> an email with a way to pay, more tries on the account's days; the service keeps
             working during the days of grace, then it is suspended (the number is kept)
  paid after that -> it works again, with a new period from that day

Money and effects are apart: a payment only marks the bill paid (`mark_paid`, from the webhook, the
customer's return or the worker, whichever is first), and `follow_up` then does what it was for,
once, however often it runs. A saved card is charged through one PaymentIntent per bill: a try
that got no answer is looked up before anything is charged again, so a bill is never paid twice.

`Worker` runs `run` once a minute.
"""

from __future__ import annotations

import calendar
import logging
import secrets
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from functools import partial
from typing import Any
from urllib.parse import quote

from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    Customer,
    MvnoCatalogue,
    MvnoCharge,
    MvnoEvent,
    MvnoPortRequest,
    MvnoRoamingRate,
    MvnoSettings,
    MvnoSim,
    MvnoSubscription,
    MvnoUsageCharge,
    Tenant,
    TenantPaymentGateway,
)
from app.models.base import utcnow
from app.models.mvno import PORT_OPEN, SUBSCRIPTION_OPEN
from app.services import customers as cust
from app.services import fulfilment as ful
from app.services import mvno, mvno_sims, payments, stripe_api, wallets
from app.services import payment_providers as providers
from app.services.mvno import CENT, MvnoError, term_text
from app.services.storefronts import addresses

log = logging.getLogger("app.mvno")
LOCK = "kkbss_mvno"
TICK_S = 60
PAY_MINUTES = 31  # Stripe's shortest life for a payment page is 30 minutes
NOTICE = timedelta(hours=24)  # a saved card is never charged sooner after the alert than this
RETRY_UNKNOWN = timedelta(minutes=15)  # no answer from the provider: look again
RENEW_EARLY = 15  # days before the end a customer may renew by hand
UNPAID_AFTER = timedelta(hours=26)  # a first payment nobody made: the subscription is dropped
WORKING = ("active", "past_due")
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
Send = ful.Send


def as_utc(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def add_months(start: datetime, months: int, day: int | None = None) -> datetime:
    """The same time `months` later on `day` of the month (its last day when it is shorter)."""
    m = start.month - 1 + months
    y, m = start.year + m // 12, m % 12 + 1
    return start.replace(year=y, month=m,
                         day=min(day or start.day, calendar.monthrange(y, m)[1]))  # fmt: skip


def event(db: Session, s: MvnoSubscription, kind: str, msg: str, actor: str = "system") -> None:
    db.add(MvnoEvent(subscription_id=s.id, kind=kind, text=msg[:500], actor=actor, at=utcnow()))


def cash(amount: Any, currency: str) -> str:
    return f"{Decimal(amount):.2f} {currency}"


def day_text(d: datetime | None) -> str:
    return d.strftime("%-d %b %Y") if d else ""


def _new(db: Session, column: Any, prefix: str) -> str:
    while True:
        n = f"{prefix}-{''.join(secrets.choice(ALPHABET) for _ in range(8))}"
        if db.scalar(select(column).where(column == n)) is None:
            return n


def lock(db: Session, sub_id: str) -> MvnoSubscription | None:
    return db.scalar(select(MvnoSubscription).where(MvnoSubscription.id == sub_id)
                     .with_for_update().execution_options(populate_existing=True))  # fmt: skip


def mark(s: MvnoSubscription, **values: str | None) -> None:
    m = {**(s.marks or {}), **values}
    s.marks = {k: v for k, v in m.items() if v is not None}


# ---------------------------------------------------------------- the payment gateway


def gateway_for(db: Session, s: MvnoSubscription) -> TenantPaymentGateway | None:
    """The gateway the subscription can be paid with now. Not one in the other mode: a test
    subscription never costs real money, and a live one is never "paid" with a test card."""
    tg = payments.active_gateway(db, s.tenant_id)
    if tg is None or tg.mode != s.mode or not payments.can_charge(tg, s.currency):
        return None
    return tg


def _key(settings: Settings, tg: TenantPaymentGateway) -> str:
    return payments.read_secrets(settings, tg).get("secret_key", "")


def card_ready(db: Session, s: MvnoSubscription) -> TenantPaymentGateway | None:
    """The gateway holding the subscription's saved card, when that card can be charged."""
    tg = gateway_for(db, s)
    ok = (tg is not None and s.provider_method and s.provider_customer
          and s.gateway_id == tg.id and s.method_mode == tg.mode)  # fmt: skip
    return tg if ok else None


def debits(db: Session, s: MvnoSubscription) -> bool:
    return s.auto_debit and not s.cancel_at_end and card_ready(db, s) is not None


def _minor(tg: TenantPaymentGateway, currency: str, amount: Decimal) -> int:
    return providers.minor_units(payments.provider_of(tg), currency, float(amount))


# ---------------------------------------------------------------- emails


def shop_url(db: Session, settings: Settings, s: MvnoSubscription, fallback_url: str = "",
             ) -> str:  # fmt: skip
    """The customer's own page for the subscription ("" when the account has no shop)."""
    _, shop = ful._shop(db, s.tenant_id)
    if shop is None:
        return ""
    base = addresses(settings, shop, fallback_url or settings.public_base_url or "")[0]
    return f"{base.rstrip('/')}/account?subscription={s.id}"


def mail_to(db: Session, settings: Settings, send: Send, s: MvnoSubscription, key: str,
            base_url: str = "", **more: str) -> bool:  # fmt: skip
    c = db.get(Customer, s.customer_id)
    if c is None:
        return False
    shop_name, _ = ful._shop(db, s.tenant_id)
    values = {
        "shop_name": shop_name,
        "subscription_number": s.number,
        "plan_name": str(s.plan.get("name") or ""),
        "allowance": mvno.allowance_text(s.plan),
        "term": term_text(s.term),
        "phone_number": s.msisdn or "",
        "iccid": s.iccid or "",
        "amount": cash(s.price, s.currency),
        "end_date": day_text(s.period_end),
        "card": f"{(s.card_brand or 'card').title()} ending {s.card_last4}" if s.card_last4 else "",
        "account_url": shop_url(db, settings, s, base_url),
        **more,
    }
    return ful._send(send, c, key, values)


# ---------------------------------------------------------------- bills


def usage_waiting(db: Session, s: MvnoSubscription) -> list[MvnoUsageCharge]:
    return list(db.scalars(select(MvnoUsageCharge).where(
        MvnoUsageCharge.subscription_id == s.id, MvnoUsageCharge.charge_id.is_(None))))  # fmt: skip


def _bill(db: Session, s: MvnoSubscription, kind: str, period_key: str,
          plan_amount: Decimal) -> MvnoCharge:  # fmt: skip
    """A new bill: the term's price (if any) and the roaming not billed yet."""
    if kind != "first":
        from app.services import mvno_usage

        mvno_usage.price_roaming(db, s)
    usage = usage_waiting(db, s) if kind != "first" else []
    roaming = sum((Decimal(u.amount) for u in usage), Decimal(0))
    chain = [{**x, "cost": "0", "gets": "0"} for x in s.chain or []]
    if plan_amount:
        chain = _chain_now(db, s)
    for u in usage:
        chain = mvno.add_chains(chain, u.chain or [])
    ch = MvnoCharge(
        id=str(uuid.uuid4()), number=_new(db, MvnoCharge.number, "MB"), subscription_id=s.id,
        tenant_id=s.tenant_id, kind=kind, status="open", period_key=period_key,
        plan_amount=plan_amount, roaming_amount=roaming, amount=plan_amount + roaming,
        currency=s.currency, mode=s.mode, chain=chain, attempts=0,
    )  # fmt: skip
    db.add(ch)
    db.flush()
    for u in usage:
        u.charge_id = ch.id
    db.flush()
    return ch


def _chain_now(db: Session, s: MvnoSubscription) -> list[dict[str, Any]]:
    """What each account pays for the next term: today's costs, else the ones it was sold on."""
    tenant = db.get(Tenant, s.tenant_id)
    if tenant is not None and s.package_id:
        now = mvno.Book(db, tenant).chain(s.package_id, s.term, Decimal(s.price))
        if now is not None:
            return now
    return list(s.chain or [])


def open_charge(db: Session, s: MvnoSubscription) -> MvnoCharge | None:
    return db.scalar(select(MvnoCharge).where(MvnoCharge.subscription_id == s.id,
                                              MvnoCharge.status == "open")
                     .order_by(MvnoCharge.created_at.desc()).limit(1))  # fmt: skip


def renewal(db: Session, s: MvnoSubscription) -> MvnoCharge:
    """The bill for the period after the current one: made once, then the same one."""
    if s.period_end is None:
        raise MvnoError("This subscription hasn't started yet.")
    key = as_utc(s.period_end).isoformat()
    ch = db.scalar(select(MvnoCharge).where(MvnoCharge.subscription_id == s.id,
                                            MvnoCharge.period_key == key))  # fmt: skip
    return ch or _bill(db, s, "renewal", key, Decimal(s.price))


def can_renew(s: MvnoSubscription) -> bool:
    """The customer can pay for the next period now: close to the end, or after it."""
    if s.status in ("past_due", "suspended"):
        return True
    return bool(s.status == "active" and s.period_end
                and as_utc(s.period_end) - utcnow() <= timedelta(days=RENEW_EARLY))  # fmt: skip


# ---------------------------------------------------------------- the prepaid wallets


def _wallet_bill(s: MvnoSubscription, ch: MvnoCharge) -> wallets.Bill:
    what = term_text(s.term) if ch.plan_amount else "roaming"
    return wallets.Bill(ch.id, ch.number, s.tenant_id, f"{s.plan.get('name')}, {what}", "mvno")


def wallet_charges(db: Session, settings: Settings, ch: MvnoCharge) -> list[wallets.Charge]:
    """What the bill costs each account that pays by wallet: its own MVNO rate card's price."""
    if not wallets.charged(settings.wallet_charge_test_orders, ch.mode):
        return []
    return [wallets.Charge(tid, wallets.cents(x["cost"]), ch.currency)
            for x in ch.chain or [] if wallets.on_wallet(db, tid := uuid.UUID(x["tenant_id"]))
            ]  # fmt: skip


def hold(db: Session, settings: Settings, s: MvnoSubscription, ch: MvnoCharge) -> None:
    """Hold a new subscription's cost while the customer pays. Raises wallets.Refused."""
    charges = wallet_charges(db, settings, ch)
    wallets.hold(db, wallets.reserve(db, charges), charges, _wallet_bill(s, ch))


def _take(db: Session, settings: Settings, s: MvnoSubscription, ch: MvnoCharge) -> None:
    """The bill is paid: its cost leaves the wallets, held before or not. A customer's service
    never stops for the shop's wallet, so this may take it below zero."""
    bill = _wallet_bill(s, ch)
    wallets.capture(db, bill)
    for c in wallets.debit(db, bill, wallet_charges(db, settings, ch)):
        event(db, s, "attention", f"Bill {ch.number}: {cash(c.amount, c.currency)} couldn't be"
              " taken from the prepaid wallet, which is in another currency.")  # fmt: skip


# ---------------------------------------------------------------- selling


def subscribe(db: Session, tenant: Tenant, tg: TenantPaymentGateway, customer: Customer,
              offer: mvno.Offer, term: int, *, form: str, auto_debit: bool,
              delivery: dict[str, Any] | None = None,
              ) -> tuple[MvnoSubscription, MvnoCharge]:  # fmt: skip
    price = offer.prices.get(term)
    if price is None:
        raise MvnoError("That plan isn't sold for that time. Pick another term.")
    chain = mvno.Book(db, tenant).chain(offer.package.id, term, price)
    if chain is None:
        raise MvnoError("This plan isn't available right now.")
    s = MvnoSubscription(
        id=str(uuid.uuid4()), number=_new(db, MvnoSubscription.number, "MS"),
        access_key=secrets.token_urlsafe(24), tenant_id=tenant.id, customer_id=customer.id,
        plan_id=offer.plan.id, package_id=offer.package.id, supplier_id=offer.package.supplier_id,
        plan={"name": offer.plan.name, **mvno.plan_facts(offer.package)}, term=term, price=price,
        currency=offer.package.currency, chain=chain, mode=tg.mode, status="pending_payment",
        form=form, delivery=delivery, auto_debit=auto_debit,
        auto_debit_at=utcnow() if auto_debit else None, marks={},
    )  # fmt: skip
    db.add(s)
    db.flush()
    event(db, s, "created", f"{offer.plan.name}, {term_text(term)}, {cash(price, s.currency)}.",
          customer.email)  # fmt: skip
    if auto_debit:
        event(db, s, "auto_debit", "Agreed to automatic payments with the saved card.",
              customer.email)  # fmt: skip
    return s, _bill(db, s, "first", "first", price)


def _customer_params(db: Session, s: MvnoSubscription, tg: TenantPaymentGateway) -> dict[str, Any]:
    if s.provider_customer and s.gateway_id == tg.id and s.method_mode == tg.mode:
        return {"customer": s.provider_customer}
    c = db.get(Customer, s.customer_id)
    return {"customer_email": c.email if c else None, "customer_creation": "always"}


def pay_page(db: Session, settings: Settings, s: MvnoSubscription, ch: MvnoCharge,
             return_url: str) -> str:  # fmt: skip
    """A payment page for a bill; the address to send the customer to. The bill has one page at
    a time: an older one is closed first, so it can't be paid twice."""
    tg = gateway_for(db, s)
    if tg is None:
        raise MvnoError("Online payment isn't open right now.")
    if ch.status != "open":
        raise MvnoError("This is paid already." if ch.status == "paid" else "Nothing to pay.")
    if close_page(db, settings, ch):
        raise MvnoError("This is paid already.")
    state = charge_state(settings, tg, ch)
    if state == "succeeded":
        mark_paid(db, ch, "auto", ch.payment_id)
        raise MvnoError("This is paid already.")
    if state in ("processing", "unknown"):
        raise MvnoError("Your card is being charged for this right now. Look again in a minute.")
    shop_name, _ = ful._shop(db, s.tenant_id)
    keep = s.auto_debit
    sep = "&" if "?" in return_url else "?"
    back = f"{return_url}{sep}subscription={s.id}&skey={quote(s.access_key)}&charge={ch.id}"
    label = f"{s.plan.get('name')}, {term_text(s.term)}" if ch.plan_amount else "Roaming used"
    meta = {"mvno_charge_id": ch.id, "mvno_subscription": s.number}
    expires = utcnow() + timedelta(minutes=PAY_MINUTES)
    detail = mvno.allowance_text(s.plan) + " a month"
    if Decimal(ch.roaming_amount) and ch.plan_amount:
        detail += f". Includes {cash(ch.roaming_amount, ch.currency)} roaming"
    intent: dict[str, Any] = {"description": f"{shop_name} subscription {s.number}"[:1000],
                              "metadata": meta}  # fmt: skip
    if keep:
        intent["setup_future_usage"] = "off_session"
    params: dict[str, Any] = {
        "mode": "payment",
        "line_items": [{
            "quantity": 1,
            "price_data": {
                "currency": ch.currency.lower(),
                "unit_amount": _minor(tg, ch.currency, Decimal(ch.amount)),
                "product_data": {"name": label[:250], "description": detail[:500]},
            },
        }],
        **_customer_params(db, s, tg),
        "client_reference_id": ch.id,
        "metadata": meta,
        "payment_intent_data": intent,
        "success_url": back,
        "cancel_url": f"{back}&cancelled=1",
        "expires_at": int(expires.timestamp()),
    }  # fmt: skip
    if keep:
        params["payment_method_types"] = ["card"]  # what can be charged later without them
    elif tg.gateway.payment_methods:
        params["payment_method_types"] = list(tg.gateway.payment_methods)
    try:
        page = stripe_api.create_checkout(settings.stripe_api_base, _key(settings, tg), params,
                                          idempotency_key=f"mvno-{uuid.uuid4()}")  # fmt: skip
    except stripe_api.StripeError as e:
        log.warning("MVNO bill %s: the payment page couldn't be opened: %s", ch.number, e.message)
        raise MvnoError("The payment page couldn't be opened. Please try again shortly.") from None
    ch.gateway_id, ch.session_id, ch.checkout_url = tg.id, page.get("id"), page.get("url")
    ch.session_expires_at = expires
    db.flush()
    return str(page.get("url") or "")


def close_page(db: Session, settings: Settings, ch: MvnoCharge) -> bool:
    """Close the bill's open payment page. True when it turns out to be paid."""
    if not ch.session_id or ch.status != "open":
        return ch.status == "paid"
    tg = db.get(TenantPaymentGateway, ch.gateway_id) if ch.gateway_id else None
    if tg is None or tg.mode != ch.mode:
        return False
    base, key = settings.stripe_api_base, _key(settings, tg)
    try:
        page = stripe_api.expire_checkout(base, key, ch.session_id)
    except stripe_api.StripeError as e:
        if e.status is None:
            raise MvnoError("The payment provider can't be reached. Please try again.") from None
        try:  # already finished: see how
            page = stripe_api.get_checkout(base, key, ch.session_id)
        except stripe_api.StripeError:
            raise MvnoError("The payment provider can't be reached. Please try again.") from None
    if page.get("payment_status") == "paid":
        apply_page(db, ch, page)
        return True
    if page.get("status") == "complete":  # paid by a way that takes days to arrive
        raise MvnoError("A payment for this is on its way. We'll email you when it arrives.")
    ch.session_id = ch.checkout_url = ch.session_expires_at = None
    db.flush()
    return False


def look(db: Session, settings: Settings, ch: MvnoCharge) -> None:
    """Ask the provider how the bill's payment page stands (the customer just came back from it)."""
    tg = db.get(TenantPaymentGateway, ch.gateway_id) if ch.gateway_id else None
    if ch.status != "open" or not ch.session_id or tg is None or tg.mode != ch.mode:
        return
    try:
        page = stripe_api.get_checkout(settings.stripe_api_base, _key(settings, tg), ch.session_id)
    except stripe_api.StripeError:
        return  # the webhook or the next look will tell
    apply_page(db, ch, page)


def apply_page(db: Session, ch: MvnoCharge, page: dict[str, Any]) -> str:
    """What a payment page's state means for its bill."""
    if page.get("payment_status") == "paid":
        return "paid" if mark_paid(db, ch, "card", str(page.get("payment_intent") or "") or None,
                                   customer=page.get("customer")) else ch.status  # fmt: skip
    if ch.status == "open" and page.get("status") == "expired" and ch.session_id == page.get("id"):
        ch.session_id = ch.checkout_url = ch.session_expires_at = None
        if ch.kind == "first":
            drop_unpaid(db, ch)
        db.flush()
        return "expired"
    return ch.status


def drop_unpaid(db: Session, ch: MvnoCharge) -> None:
    """The first payment was never made: nothing was sold."""
    s = lock(db, ch.subscription_id)
    if s is None or s.status != "pending_payment":
        return
    ch.status, ch.failure = "void", ch.failure or "Not paid."
    wallets.release(db, _wallet_bill(s, ch))
    s.status, s.ended_at, s.end_reason = "cancelled", utcnow(), "The first payment wasn't made."
    close_ports(db, s, "The subscription wasn't paid.")
    event(db, s, "cancelled", "The first payment wasn't made.")


def close_ports(db: Session, s: MvnoSubscription, why: str) -> None:
    for p in db.scalars(select(MvnoPortRequest).where(
        MvnoPortRequest.subscription_id == s.id, MvnoPortRequest.status.in_(PORT_OPEN))
    ):  # fmt: skip
        p.status, p.closed_at, p.note = "cancelled", utcnow(), why


def mark_paid(db: Session, ch: MvnoCharge, method: str, payment_id: str | None, *,
              customer: str | None = None, by: str | None = None,
              note: str | None = None) -> bool:  # fmt: skip
    """The bill is paid (once). What it was for is done by `follow_up`."""
    ch = db.scalar(select(MvnoCharge).where(MvnoCharge.id == ch.id).with_for_update()
                   .execution_options(populate_existing=True)) or ch  # fmt: skip
    if ch.status == "paid":
        if payment_id and ch.payment_id and payment_id != ch.payment_id:
            s = db.get(MvnoSubscription, ch.subscription_id)
            if s is not None:
                event(db, s, "attention", f"Bill {ch.number} was paid a second time"
                      f" ({payment_id}). Refund it at the payment provider.")  # fmt: skip
        return False
    if ch.status == "refunded":
        return False
    ch.status, ch.method, ch.paid_at = "paid", method, utcnow()
    ch.payment_id = payment_id or ch.payment_id
    ch.failure = ch.next_try_at = ch.handled_at = None
    ch.recorded_by, ch.note = by, note
    s = db.get(MvnoSubscription, ch.subscription_id)
    if s is not None and customer and method == "card" and s.auto_debit:
        # The card itself is read by follow_up, which has the keys.
        mark(s, save_customer=str(customer), save_payment=payment_id)
    db.flush()
    return True


# ---------------------------------------------------------------- a saved card


def _keep_card(db: Session, s: MvnoSubscription, tg: TenantPaymentGateway, customer: str,
               method: dict[str, Any]) -> None:  # fmt: skip
    card = method.get("card") or {}
    s.gateway_id, s.method_mode = tg.id, tg.mode
    s.provider_customer, s.provider_method = customer, str(method["id"])
    s.card_brand = str(card.get("brand") or "card")[:30]
    s.card_last4 = str(card.get("last4") or "")[:4] or None
    if card.get("exp_month") and card.get("exp_year"):
        s.card_expires = f"{int(card['exp_month']):02d}/{card['exp_year']}"
    event(db, s, "card", f"Card saved: {(s.card_brand or '').title()} ending {s.card_last4}.")
    db.flush()


def read_paid_card(db: Session, settings: Settings, s: MvnoSubscription) -> None:
    """Keep the card the customer just paid with, when they agreed to automatic payments."""
    m = s.marks or {}
    customer, payment = m.get("save_customer"), m.get("save_payment")
    tg = gateway_for(db, s)
    if not customer or not payment or tg is None:
        return
    key = _key(settings, tg)
    try:
        pi = stripe_api.get_payment(settings.stripe_api_base, key, payment)
        if pi.get("payment_method"):
            method = stripe_api.get_method(settings.stripe_api_base, key,
                                           str(pi["payment_method"]))  # fmt: skip
            _keep_card(db, s, tg, customer, method)
    except stripe_api.StripeError as e:
        if e.status is None:
            return  # tried again on the next round
        event(db, s, "attention", "The card couldn't be saved, so the next payment is by hand.")
    mark(s, save_customer=None, save_payment=None)
    db.flush()


def card_page(db: Session, settings: Settings, s: MvnoSubscription, return_url: str) -> str:
    """A page where the customer saves a card (or another one) for automatic payments."""
    tg = gateway_for(db, s)
    if tg is None:
        raise MvnoError("Saving a card isn't open right now.")
    if s.status not in SUBSCRIPTION_OPEN:
        raise MvnoError("This subscription has ended.")
    sep = "&" if "?" in return_url else "?"
    back = f"{return_url}{sep}subscription={s.id}&skey={quote(s.access_key)}&card=1"
    try:
        page = stripe_api.create_checkout(settings.stripe_api_base, _key(settings, tg), {
            "mode": "setup", "payment_method_types": ["card"], **_customer_params(db, s, tg),
            "client_reference_id": s.id, "metadata": {"mvno_card_for": s.id},
            "success_url": back, "cancel_url": f"{back}&cancelled=1",
        }, idempotency_key=f"mvno-card-{uuid.uuid4()}")  # fmt: skip
    except stripe_api.StripeError as e:
        log.warning("MVNO %s: the card page couldn't be opened: %s", s.number, e.message)
        raise MvnoError("The page couldn't be opened. Please try again shortly.") from None
    s.setup_session = page.get("id")
    db.flush()
    return str(page.get("url") or "")


def finish_card(db: Session, settings: Settings, s: MvnoSubscription) -> bool:
    """Take over the card saved on the last card page, if it was finished. Automatic payments
    go on with it: that page is where the customer agrees to them."""
    tg = gateway_for(db, s)
    if not s.setup_session or tg is None:
        return False
    base, key = settings.stripe_api_base, _key(settings, tg)
    try:
        page = stripe_api.get_checkout(base, key, s.setup_session)
        if page.get("status") != "complete" or not page.get("setup_intent"):
            if page.get("status") == "expired":
                s.setup_session = None
            mark(s, card_done=None)
            return False
        si = stripe_api.get_setup(base, key, str(page["setup_intent"]))
        method = stripe_api.get_method(base, key, str(si["payment_method"]))
    except (stripe_api.StripeError, KeyError):
        return False
    _keep_card(db, s, tg, str(page.get("customer") or si.get("customer") or ""), method)
    s.setup_session = None
    mark(s, card_done=None)
    set_auto_debit(db, s, True, actor="customer")
    ch = open_charge(db, s)
    if ch is not None and s.status in WORKING and ch.attempts:
        ch.next_try_at = utcnow()  # the last card was refused: try the new one now
    db.flush()
    return True


def set_auto_debit(db: Session, s: MvnoSubscription, on: bool, actor: str) -> None:
    if on and not s.provider_method:
        raise MvnoError("Save a card first.")
    if on and s.cancel_at_end:
        s.cancel_at_end = False
        event(db, s, "keeps", "Keeps going: automatic payments were switched on.", actor)
    if s.auto_debit != on:
        s.auto_debit = on
        event(db, s, "auto_debit", f"Automatic payments switched {'on' if on else 'off'}.", actor)
    if on:
        s.auto_debit_at = utcnow()
    db.flush()


def charge_state(settings: Settings, tg: TenantPaymentGateway, ch: MvnoCharge) -> str:
    """How the bill's charge on a saved card stands at the provider ("unknown": no answer)."""
    if not ch.payment_id:
        return "none"
    try:
        pi = stripe_api.get_payment(settings.stripe_api_base, _key(settings, tg), ch.payment_id)
    except stripe_api.StripeError:
        return "unknown"
    return str(pi.get("status") or "unknown")


def debit(db: Session, settings: Settings, s: MvnoSubscription, ch: MvnoCharge) -> str:
    """Charge a bill to the saved card: paid, refused, waiting (no answer yet) or skipped."""
    tg = card_ready(db, s)
    if tg is None or ch.status != "open" or not s.auto_debit:
        return "skipped"
    now = utcnow()
    try:
        if close_page(db, settings, ch):
            return "paid"
    except MvnoError:
        ch.next_try_at = now + RETRY_UNKNOWN
        return "waiting"
    base, key = settings.stripe_api_base, _key(settings, tg)
    try:
        if not ch.payment_id:
            pi = stripe_api.create_payment(base, key, {
                "amount": _minor(tg, ch.currency, Decimal(ch.amount)),
                "currency": ch.currency.lower(), "customer": s.provider_customer,
                "payment_method_types": ["card"],
                "description": f"Subscription {s.number}, bill {ch.number}",
                "metadata": {"mvno_charge_id": ch.id, "mvno_subscription": s.number},
            }, idempotency_key=f"mvno-debit-{ch.id}")  # fmt: skip
            ch.payment_id, ch.gateway_id = str(pi["id"]), tg.id
            db.commit()  # known before any money moves: a crash can't lead to a second charge
            lock(db, s.id)
            db.refresh(ch, with_for_update=True)
            if ch.status != "open" or ch.session_id or not s.auto_debit:
                return "waiting"  # the customer did something else in between
        else:
            pi = stripe_api.get_payment(base, key, ch.payment_id)
        if pi.get("status") not in ("succeeded", "processing"):
            pi = stripe_api.confirm_payment(base, key, ch.payment_id, {
                "payment_method": s.provider_method, "off_session": True,
            })  # fmt: skip
    except stripe_api.StripeError as e:
        if e.status is None or e.status >= 500 or e.status in (409, 429):
            ch.next_try_at = now + RETRY_UNKNOWN  # no answer: look again before anything else
            return "waiting"
        return _refused(db, s, ch, e.message)
    st = pi.get("status")
    if st == "succeeded":
        mark_paid(db, ch, "auto", ch.payment_id)
        return "paid"
    if st == "processing":
        ch.next_try_at = now + timedelta(hours=1)
        return "waiting"
    return _refused(db, s, ch, "The bank wants the customer to approve this payment.")


def _refused(db: Session, s: MvnoSubscription, ch: MvnoCharge, why: str) -> str:
    rules = mvno.rules_for(db, s.tenant_id)
    ch.attempts += 1
    ch.failure = why[:500]
    left = [d for d in rules.retry_days if as_utc(_due(s)) + timedelta(days=d) > utcnow()]
    ch.next_try_at = _due(s) + timedelta(days=left[0]) if left else None
    event(db, s, "payment_failed", f"{cash(ch.amount, ch.currency)} was refused: {why}")
    db.flush()
    return "refused"


def _due(s: MvnoSubscription) -> datetime:
    return as_utc(s.period_end) if s.period_end else utcnow()


# ---------------------------------------------------------------- after a payment


def follow_up(db: Session, settings: Settings, send: Send, base_url: str = "", *,
              tenant_id: uuid.UUID | None = None, charge_id: str | None = None) -> int:  # fmt: skip
    """Do what paid bills were for, and take over saved cards. Returns how many bills."""
    stmt = select(MvnoCharge.id).where(MvnoCharge.status == "paid", MvnoCharge.handled_at.is_(None))
    cards = select(MvnoSubscription.id).where(or_(
        func.json_extract(MvnoSubscription.marks, "$.card_done").is_not(None),
        func.json_extract(MvnoSubscription.marks, "$.save_payment").is_not(None),
    ))  # fmt: skip
    if tenant_id:
        stmt = stmt.where(MvnoCharge.tenant_id == tenant_id)
        cards = cards.where(MvnoSubscription.tenant_id == tenant_id)
    if charge_id:
        stmt = stmt.where(MvnoCharge.id == charge_id)
    n = 0
    for cid in list(db.scalars(stmt.order_by(MvnoCharge.paid_at).limit(100))):
        n += _handle(db, settings, send, cid, base_url)
    for sid in list(db.scalars(cards.limit(100))):
        s = lock(db, sid)
        if s is None:
            continue
        if (s.marks or {}).get("save_payment"):
            read_paid_card(db, settings, s)
        if (s.marks or {}).get("card_done"):
            finish_card(db, settings, s)
    db.flush()
    wallets.send_alerts(db, send)
    return n


def _handle(db: Session, settings: Settings, send: Send, charge_id: str, base_url: str) -> int:
    sub_id = db.scalar(select(MvnoCharge.subscription_id).where(MvnoCharge.id == charge_id))
    s = lock(db, sub_id) if sub_id else None
    ch = db.scalar(select(MvnoCharge).where(MvnoCharge.id == charge_id).with_for_update()
                   .execution_options(populate_existing=True))  # fmt: skip
    if s is None or ch is None or ch.status != "paid" or ch.handled_at is not None:
        return 0
    ch.handled_at = utcnow()
    how = {"card": "by card", "auto": "with the saved card", "manual": "recorded by hand"}
    event(db, s, "paid", f"{cash(ch.amount, ch.currency)} paid {how.get(ch.method or '', '')}."
          f" Bill {ch.number}.", ch.recorded_by or "system")  # fmt: skip
    if ch.kind == "renewal":
        if s.status not in ("active", "past_due", "suspended"):
            event(db, s, "attention", f"Bill {ch.number} was paid after the subscription ended."
                  " Refund it at the payment provider.")  # fmt: skip
            return 1
        extend(db, s, ch)
    _take(db, settings, s, ch)
    mail_to(db, settings, send, s, "customer_mvno_paid", base_url,
            amount=cash(ch.amount, ch.currency), bill_number=ch.number,
            paid_on=day_text(ch.paid_at))  # fmt: skip
    if ch.kind == "first" and s.status in ("pending_payment", "cancelled"):
        if s.status == "cancelled":  # the money came after we gave up on it: it is a sale
            s.ended_at = s.end_reason = None
        s.status = "awaiting_sim"
        start(db, settings, send, s, base_url)
    return 1


def start(db: Session, settings: Settings, send: Send, s: MvnoSubscription,
          base_url: str = "") -> bool:  # fmt: skip
    """Give a paid subscription its SIM, once the identity check (if any) is passed. True when it
    has one."""
    if s.status not in ("awaiting_sim", "pending_kyc") or s.sim_id:
        return bool(s.sim_id)
    c = db.get(Customer, s.customer_id)
    eff = cust.settings_for(db, s.tenant_id)
    if c is not None and eff.kyc_for("full") and eff.kyc_hold and c.kyc_status != "approved":
        if s.status != "pending_kyc":
            s.status = "pending_kyc"
            event(db, s, "kyc", "Waiting for the identity check.")
        db.flush()
        return False
    if s.status == "pending_kyc":
        s.status = "awaiting_sim"
    sim = mvno_sims.pick(db, s.tenant_id, s.supplier_id, s.form)
    if sim is None:
        if not (s.marks or {}).get("no_sim"):
            mark(s, no_sim=utcnow().isoformat())
            event(db, s, "attention", "Paid, but no matching SIM is in stock."
                  " Load or allocate one; it goes out by itself.")  # fmt: skip
        db.flush()
        return False
    sim.status = "assigned"
    s.sim_id, s.iccid, s.msisdn = sim.id, sim.iccid, sim.msisdn
    mark(s, no_sim=None)
    event(db, s, "sim", f"SIM {sim.iccid} with number {sim.msisdn} given.")
    if s.form == "esim":
        activate(db, settings, send, s, base_url=base_url)
    else:
        s.status = "shipping"
        mail_to(db, settings, send, s, "customer_mvno_shipping", base_url)
    db.flush()
    return True


def kyc_reviewed(db: Session, settings: Settings, send: Send, customer: Customer, *,
                 approve: bool, actor: str) -> int:  # fmt: skip
    """The customer's identity check was approved or refused: go on with what waited for it.
    Refused: it waits for a person, who refunds the payment or asks for another document."""
    ids = list(db.scalars(select(MvnoSubscription.id).where(
        MvnoSubscription.customer_id == customer.id, MvnoSubscription.status == "pending_kyc"
    )))  # fmt: skip
    for sid in ids:
        s = lock(db, sid)
        if s is None:
            continue
        if approve:
            event(db, s, "kyc", "Identity check passed.", actor)
            start(db, settings, send, s)
        else:
            event(db, s, "attention", "Identity check not passed. Refund the payment, or ask for"
                  " another document.", actor)  # fmt: skip
            mail_to(db, settings, send, s, "customer_kyc_rejected", order_number=s.number,
                    data=mvno.allowance_text(s.plan), validity_days="", service="",
                    reason=customer.kyc_note or "")  # fmt: skip
    return len(ids)


def activate(db: Session, settings: Settings, send: Send, s: MvnoSubscription, *,
             actor: str = "system", base_url: str = "") -> None:  # fmt: skip
    """The SIM works from now: the first paid period starts."""
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is None:
        raise MvnoError("This subscription has no SIM yet.")
    if s.period_start is not None:
        raise MvnoError("This subscription is active already.")
    now = utcnow()
    s.status, s.started_at, s.period_start = "active", now, now
    s.anchor_day = now.day
    s.period_end = add_months(now, s.term, s.anchor_day)
    sim.status = "active"
    first = db.scalar(select(MvnoCharge).where(MvnoCharge.subscription_id == s.id,
                                               MvnoCharge.kind == "first"))  # fmt: skip
    if first is not None:
        first.period_start, first.period_end = s.period_start, s.period_end
    event(db, s, "active", f"Active until {day_text(s.period_end)}.", actor)
    send_welcome(db, settings, send, s, base_url)
    db.flush()


def send_welcome(db: Session, settings: Settings, send: Send, s: MvnoSubscription,
                 base_url: str = "") -> bool:  # fmt: skip
    """The number and, for an eSIM, the QR code."""
    if s.form != "esim":
        return mail_to(db, settings, send, s, "customer_mvno_active", base_url)
    code = mvno_sims.secrets_of(settings, db.get(MvnoSim, s.sim_id)).get("activation_code", "")
    smdp, matching = ful.split_code(code)
    return mail_to(db, settings, send, s, "customer_mvno_esim", base_url, activation_code=code,
                   smdp_address=smdp, matching_id=matching,
                   install_url="https://esimsetup.apple.com/esim_qrcode_provisioning?carddata="
                   + quote(code, safe=""))  # fmt: skip


def extend(db: Session, s: MvnoSubscription, ch: MvnoCharge) -> None:
    """The next period: straight after the last one, or from today when the service had already
    been suspended (the days without service aren't charged)."""
    if s.status == "suspended" or s.period_end is None:
        begin = utcnow()
        s.anchor_day = begin.day
    else:
        begin = as_utc(s.period_end)
    s.period_start, s.period_end = begin, add_months(begin, s.term, s.anchor_day)
    ch.period_start, ch.period_end = s.period_start, s.period_end
    if s.status == "suspended":
        event(db, s, "active", "Working again.")
    s.status = "active"
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is not None and sim.status == "suspended":
        sim.status = "active"
    s.marks = {k: v for k, v in (s.marks or {}).items() if k in ("save_customer", "save_payment",
                                                                 "card_done")}  # fmt: skip
    event(db, s, "renewed", f"Renewed until {day_text(s.period_end)}.")
    db.flush()


# ---------------------------------------------------------------- ending


def end(db: Session, s: MvnoSubscription, status: str, why: str, actor: str = "system") -> None:
    """Close the subscription for good. Its open bill is dropped; roaming not billed yet goes on
    a last one."""
    if s.status not in SUBSCRIPTION_OPEN:
        raise MvnoError("This subscription has ended already.")
    ch = open_charge(db, s)
    if ch is not None:
        ch.status, ch.next_try_at, ch.failure = "void", None, why[:500]
        wallets.release(db, _wallet_bill(s, ch))
        for u in db.scalars(select(MvnoUsageCharge).where(MvnoUsageCharge.charge_id == ch.id)):
            u.charge_id = None
        db.flush()
    s.status, s.ended_at, s.end_reason, s.auto_debit = status, utcnow(), why[:200], False
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is not None:
        # A number that worked for a customer never goes back into stock.
        used = s.started_at is not None
        sim.status = ("ported_out" if status == "ported_out" else
                      "terminated" if used else "available")  # fmt: skip
        if not used:
            s.sim_id = None
    if status != "ported_out":
        close_ports(db, s, "The subscription ended.")
    if usage_waiting(db, s):
        _bill(db, s, "final", "final", Decimal(0))
    event(db, s, status, why, actor)
    db.flush()


def set_cancel(db: Session, s: MvnoSubscription, on: bool, actor: str) -> None:
    """Stop at the end of the paid period, or keep going after all."""
    if s.status not in ("active", "past_due", "suspended"):
        raise MvnoError("Only a running subscription can be cancelled this way.")
    if on and s.status in ("past_due", "suspended"):
        end(db, s, "ended", "Cancelled after the paid period.", actor)
        return
    if s.cancel_at_end != on:
        s.cancel_at_end = on
        event(db, s, "cancel" if on else "keeps",
              f"Cancelled: ends on {day_text(s.period_end)}." if on else "Keeps going after all.",
              actor)  # fmt: skip
    db.flush()


def just_paid(db: Session, settings: Settings, s: MvnoSubscription) -> bool:
    """Before a subscription ends: close its payment page, so nobody pays for it afterwards.
    True when it was paid just now, so it shouldn't end."""
    ch = open_charge(db, s)
    return ch is not None and bool(ch.session_id) and close_page(db, settings, ch)


# ---------------------------------------------------------------- roaming used


def add_usage(db: Session, s: MvnoSubscription, *, country: str, kind: str, quantity: Any,
              used_on: Any, actor: str) -> MvnoUsageCharge:  # fmt: skip
    """Bill use abroad: priced from today's roaming rates and margins, on the next bill."""
    if s.status not in ("active", "past_due", "suspended"):
        raise MvnoError("This subscription isn't running.")
    if kind not in mvno.ROAMING_KINDS:
        raise MvnoError("Pick data, a call made, a call received or SMS.")
    try:
        qty = Decimal(str(quantity)).quantize(Decimal("0.001"))
    except ArithmeticError:
        raise MvnoError("Enter how much was used.") from None
    if not 0 < qty <= 10_000_000:
        raise MvnoError("Enter how much was used.")
    iso = country.strip().upper()
    use = price_use(db, s, iso, kind, qty)
    if use is None:
        raise MvnoError("There is no roaming rate for that country. Ask the platform to add it.")
    price, amount, chain = use
    if amount <= 0:
        raise MvnoError("That comes to less than 0.01, so there is nothing to bill.")
    u = MvnoUsageCharge(
        subscription_id=s.id, country_iso2=iso, kind=kind, quantity=qty, unit_price=price,
        amount=amount, currency=s.currency, used_on=used_on, created_by=actor, chain=chain,
    )  # fmt: skip
    db.add(u)
    event(db, s, "roaming", f"Roaming in {iso}: {cash(amount, s.currency)}, on the next bill.",
          actor)  # fmt: skip
    db.flush()
    return u


def price_use(db: Session, s: MvnoSubscription, iso: str, kind: str, qty: Decimal,
              ) -> tuple[Decimal, Decimal, list[dict[str, Any]]] | None:  # fmt: skip
    """(price of one, amount, what each account pays) for use abroad at today's roaming rates;
    None when the country or that kind of use has no rate."""
    tenant = db.get(Tenant, s.tenant_id)
    assert tenant is not None
    cat = db.get(MvnoCatalogue, tenant.id)
    book = mvno.Book(db, tenant)
    prices = mvno.roaming_prices(db, tenant, s.supplier_id or "", s.currency,
                                 cat.roaming_margin if cat else 0, book)  # fmt: skip
    price = prices.get(iso, {}).get(kind)
    rate = db.scalar(select(MvnoRoamingRate).where(
        MvnoRoamingRate.supplier_id == s.supplier_id, MvnoRoamingRate.country_iso2 == iso
    ))  # fmt: skip
    if price is None or rate is None:
        return None
    amount = (price * qty).quantize(CENT, ROUND_HALF_UP)
    return price, amount, book.roaming_chain(Decimal(getattr(rate, kind)) * qty, amount)


# ---------------------------------------------------------------- events from the provider


def handle_event(db: Session, tg: TenantPaymentGateway, kind: str,
                 obj: dict[str, Any]) -> str | None:  # fmt: skip
    """A provider event about an MVNO bill or card (None when it isn't about one). The effects
    are done by `follow_up`, which the webhook runs right after."""
    meta = obj.get("metadata") or {}
    if kind.startswith("checkout.session."):
        if sid := meta.get("mvno_card_for"):
            s = db.get(MvnoSubscription, sid)
            if s is None or s.tenant_id != tg.tenant_id:
                return "unknown subscription"
            if kind == "checkout.session.completed" and s.setup_session == obj.get("id"):
                mark(s, card_done="1")
                db.flush()
            return "mvno card"
        cid = meta.get("mvno_charge_id")
        if not cid:
            return None
        ch = db.get(MvnoCharge, cid)
        if ch is None or ch.tenant_id != tg.tenant_id:
            return "unknown mvno bill"
        if kind == "checkout.session.async_payment_failed":
            ch.failure = "The payment did not go through."
            ch.session_id = ch.checkout_url = ch.session_expires_at = None
            if ch.kind == "first" and ch.status == "open":
                drop_unpaid(db, ch)
            db.flush()
            return "mvno bill failed"
        return f"mvno bill {apply_page(db, ch, obj)}"
    if kind == "charge.refunded":
        pi = obj.get("payment_intent")
        ch = db.scalar(select(MvnoCharge).where(
            MvnoCharge.tenant_id == tg.tenant_id, MvnoCharge.payment_id == pi
        )) if pi else None  # fmt: skip
        if ch is None:
            return None
        if not obj.get("refunded"):
            return "ignored"
        return refunded(db, ch)
    return None


def refunded(db: Session, ch: MvnoCharge) -> str:
    if ch.status == "refunded":
        return "mvno bill refunded"
    ch.status = "refunded"
    ch.handled_at = ch.handled_at or utcnow()
    s = lock(db, ch.subscription_id)
    if s is not None:
        event(db, s, "refunded", f"{cash(ch.amount, ch.currency)} refunded. Bill {ch.number}.")
        bill = _wallet_bill(s, ch)
        wallets.release(db, bill)
        wallets.refund(db, bill)
        if ch.kind == "first" and s.status in ("pending_payment", "pending_kyc", "awaiting_sim"):
            if s.status == "pending_payment":
                s.status = "awaiting_sim"
            end(db, s, "cancelled", "Refunded before it started.")
    db.flush()
    return "mvno bill refunded"


# ---------------------------------------------------------------- the clock


def tick(db: Session, settings: Settings, send: Send, s: MvnoSubscription,
         base_url: str = "") -> None:  # fmt: skip
    """Everything a subscription needs at this moment. The row is locked by the caller."""
    now = utcnow()
    if s.status in ("awaiting_sim", "pending_kyc"):
        start(db, settings, send, s, base_url)
        return
    if s.status not in WORKING or s.period_end is None:
        return
    end_at = as_utc(s.period_end)
    rules = mvno.rules_for(db, s.tenant_id)
    if s.cancel_at_end:
        if now >= end_at and not just_paid(db, settings, s):
            end(db, s, "ended", "Cancelled by the customer; the paid period is over.")
        return
    auto = debits(db, s)
    m = s.marks or {}
    if auto and now >= end_at - timedelta(days=rules.alert_days) and "alert" not in m:
        ch = renewal(db, s)
        when = max(end_at, now + NOTICE)
        sent = mail_to(db, settings, send, s, "customer_mvno_debit_soon", base_url,
                       amount=cash(ch.amount, ch.currency), debit_date=day_text(when))  # fmt: skip
        mark(s, alert=now.isoformat())
        event(db, s, "alert", f"{cash(ch.amount, ch.currency)} will be charged to the saved card on"
              f" {day_text(when)}." + ("" if sent else " The email couldn't be sent; it shows in"
                                       " the customer's account."))  # fmt: skip
        return
    if not auto and s.status == "active" and now < end_at:
        due = [d for d in rules.remind_days
               if now >= end_at - timedelta(days=d) and f"remind_{d}" not in m]  # fmt: skip
        if due:  # after a pause several may be due: one email, not a pile
            left = max(1, (end_at - now + timedelta(hours=12)).days)
            total = Decimal(s.price) + sum(Decimal(u.amount) for u in usage_waiting(db, s))
            mail_to(db, settings, send, s, "customer_mvno_expiring", base_url,
                    amount=cash(total, s.currency),
                    days_left=f"{left} day{'s' if left != 1 else ''}")  # fmt: skip
            mark(s, **{f"remind_{d}": now.isoformat() for d in due})
            event(db, s, "reminder", f"Reminded to renew: {left} day{'s' if left != 1 else ''}"
                  " left.")  # fmt: skip
        return
    if now < end_at:
        return
    ch = renewal(db, s)
    if ch.status == "paid":
        return  # follow_up moves the period on
    if now >= end_at + timedelta(days=rules.grace_days) and (s.status == "past_due" or not auto):
        tg = card_ready(db, s)
        state = charge_state(settings, tg, ch) if tg is not None else "none"
        if state == "succeeded":  # the bank's answer came late
            mark_paid(db, ch, "auto", ch.payment_id)
            follow_up(db, settings, send, base_url, charge_id=ch.id)
            return
        if state in ("processing", "unknown"):
            return
        suspend(db, settings, send, s, ch, base_url)
        return
    if auto:
        told = datetime.fromisoformat(m["alert"]) if "alert" in m else now
        ready = now >= told + NOTICE and (ch.next_try_at is None or now >= as_utc(ch.next_try_at))
        if not ready or (ch.attempts and ch.next_try_at is None):
            return
        got = debit(db, settings, s, ch)
        if got == "paid":
            follow_up(db, settings, send, base_url, charge_id=ch.id)
        elif got == "refused":
            s.status = "past_due"
            _tell_failed(db, settings, send, s, ch, rules, base_url)
        return
    if s.status != "past_due":
        s.status = "past_due"
        event(db, s, "past_due", "The paid period is over and the renewal isn't paid.")
        mark(s, overdue_0=now.isoformat())
        _tell_overdue(db, settings, send, s, ch, rules, base_url)
        return
    due = [d for d in rules.retry_days
           if now >= end_at + timedelta(days=d) and f"overdue_{d}" not in m]  # fmt: skip
    if due:
        mark(s, **{f"overdue_{d}": now.isoformat() for d in due})
        _tell_overdue(db, settings, send, s, ch, rules, base_url)
        event(db, s, "reminder", "Reminded that the renewal isn't paid.")


def _stops(s: MvnoSubscription, rules: mvno.Rules) -> str:
    return day_text(_due(s) + timedelta(days=rules.grace_days))


def _tell_failed(db: Session, settings: Settings, send: Send, s: MvnoSubscription, ch: MvnoCharge,
                 rules: mvno.Rules, base_url: str) -> None:  # fmt: skip
    again = (f"We'll try again on {day_text(ch.next_try_at)}." if ch.next_try_at
             else "We won't try this card again.")  # fmt: skip
    mail_to(db, settings, send, s, "customer_mvno_payment_failed", base_url,
            amount=cash(ch.amount, ch.currency), reason=ch.failure or "", next_try=again,
            stop_date=_stops(s, rules))  # fmt: skip


def _tell_overdue(db: Session, settings: Settings, send: Send, s: MvnoSubscription,
                  ch: MvnoCharge, rules: mvno.Rules, base_url: str) -> None:  # fmt: skip
    mail_to(db, settings, send, s, "customer_mvno_overdue", base_url,
            amount=cash(ch.amount, ch.currency), stop_date=_stops(s, rules))  # fmt: skip


def suspend(db: Session, settings: Settings, send: Send, s: MvnoSubscription, ch: MvnoCharge,
            base_url: str = "") -> None:  # fmt: skip
    s.status = "suspended"
    ch.next_try_at = None
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is not None:
        sim.status = "suspended"
    event(db, s, "suspended", "Not paid after the days of grace. The number is kept.")
    mail_to(db, settings, send, s, "customer_mvno_suspended", base_url,
            amount=cash(ch.amount, ch.currency))  # fmt: skip
    db.flush()


def run(db: Session, settings: Settings, send: Send, base_url: str = "") -> int:
    """One round over every subscription that may need something. Each is committed on its own,
    so one that goes wrong doesn't hold up the rest."""
    guard(db, "follow-up", lambda: follow_up(db, settings, send, base_url))
    now = utcnow()
    stale = select(MvnoCharge.id).join(
        MvnoSubscription, MvnoSubscription.id == MvnoCharge.subscription_id
    ).where(MvnoCharge.kind == "first", MvnoCharge.status == "open",
            MvnoSubscription.status == "pending_payment",
            MvnoCharge.created_at < now - UNPAID_AFTER)  # fmt: skip
    for cid in list(db.scalars(stale.limit(200))):
        guard(db, f"unpaid bill {cid}", partial(_give_up, db, settings, cid))
    ahead = mvno.DEFAULTS.remind_days[0]
    for row in db.scalars(select(MvnoSettings)):
        ahead = max(ahead, row.alert_days, *row.remind_days)
    ids = db.scalars(select(MvnoSubscription.id).where(or_(
        MvnoSubscription.status.in_(("awaiting_sim", "pending_kyc", "past_due")),
        (MvnoSubscription.status == "active")
        & (MvnoSubscription.period_end < now + timedelta(days=ahead, hours=1)),
    )).order_by(MvnoSubscription.period_end))  # fmt: skip
    n = 0

    def one(sid: str) -> None:
        s = lock(db, sid)
        if s is not None:
            tick(db, settings, send, s, base_url)

    for sid in list(ids):
        n += guard(db, f"subscription {sid}", partial(one, sid))
    return n


def _give_up(db: Session, settings: Settings, charge_id: str) -> None:
    ch = db.get(MvnoCharge, charge_id)
    if ch is not None and not close_page(db, settings, ch):
        drop_unpaid(db, ch)


def guard(db: Session, what: str, fn: Callable[[], Any]) -> int:
    try:
        fn()
        db.commit()
        return 1
    except Exception:
        db.rollback()
        log.exception("MVNO round: %s failed", what)
        return 0


class Worker:
    """Runs a round every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="mvno", daemon=True)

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
                log.exception("MVNO round failed")

    def round(self) -> None:
        from app.services.esim_rescue import worker_send

        database: Database = self.state.database
        if not database.configured:
            return
        # The lock lives on a connection of its own: a round commits after each subscription,
        # which can hand the work session another connection.
        with database.session() as held, database.session() as db:
            if not held.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                run(db, self.settings, worker_send(db, self.settings, database),
                    self.settings.public_base_url or "")  # fmt: skip
            finally:
                held.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})
