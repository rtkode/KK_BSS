"""Payment gateways at work: an account's keys, checking them, webhooks, and paying for orders.

The flow for an account (see app/models/payment.py):
  assign a gateway -> enter keys -> verify with the provider -> connect the webhook -> activate.

The shop's checkout then makes a `StoreOrder` and a payment page at the provider (Stripe
Checkout), and sends the customer there. The order is marked paid when the provider's webhook
says so, or when the customer comes back and we ask the provider ourselves (so a shop still
works while the webhook can't reach us, e.g. on a laptop).
"""

from __future__ import annotations

import contextlib
import json
import logging
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, object_session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.models import (
    PaymentGateway,
    PromoCode,
    Promotion,
    StoreOrder,
    Tenant,
    TenantPaymentGateway,
)
from app.models.base import utcnow
from app.services import finance, stripe_api, tokens, wallets
from app.services import payment_providers as providers
from app.services import promotions as promos
from app.services.stripe_api import StripeError
from app.services.tenants import module_enabled

log = logging.getLogger(__name__)
WEBHOOK_PATH = "/store-api/v1/payments/webhooks"
CHECKOUT_MINUTES = 30  # Stripe's shortest allowed life for a Checkout Session
ORDER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"


class PaymentError(ValueError):
    pass


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "payment-secrets")


def hint(secret: str) -> str | None:
    return secret[-4:] if len(secret) >= 12 else None


# ---------------------------------------------------------------- an account's keys


def read_secrets(settings: Settings, tg: TenantPaymentGateway) -> dict[str, str]:
    if not tg.secrets_enc:
        return {}
    return json.loads(crypto(settings).decrypt(tg.secrets_enc))  # type: ignore[no-any-return]


def write_secrets(settings: Settings, tg: TenantPaymentGateway, values: dict[str, str]) -> None:
    clean = {k: v for k, v in values.items() if v}
    tg.secrets_enc = crypto(settings).encrypt(json.dumps(clean)) if clean else None
    tg.secret_hints = {k: h for k, v in clean.items() if (h := hint(v))}


def provider_of(tg: TenantPaymentGateway) -> providers.ProviderDef:
    p = providers.get(tg.gateway.provider)
    if p is None:
        raise PaymentError("This gateway's provider is not known.")
    return p


def save_credentials(
    settings: Settings, tg: TenantPaymentGateway, mode: str, values: dict[str, str | None]
) -> bool:
    """Store new keys (None or "" keeps a stored secret). Returns True when anything changed,
    which means the keys must be verified again."""
    p = provider_of(tg)
    g = tg.gateway
    if mode not in providers.MODES:
        raise PaymentError("Pick test or live mode.")
    if mode == "test" and not g.allow_test:
        raise PaymentError("This gateway does not allow test mode.")
    if mode == "live" and not g.allow_live:
        raise PaymentError("This gateway does not allow live mode.")
    stored = read_secrets(settings, tg)
    public = dict(tg.public or {})
    changed = mode != tg.mode
    if changed:
        # Another mode is another set of keys and another webhook at the provider: forget the
        # old mode's ones rather than mixing them.
        for f in p.credentials:
            old = stored.get(f.key) if f.secret else public.get(f.key)
            if f.automatic or (old and providers.check_value(f, mode, old) is not None):
                stored.pop(f.key, None)
                public.pop(f.key, None)
        public.pop("webhook_id", None)
        public.pop("webhook_url", None)
    for f in p.credentials:
        raw = values.get(f.key)
        new = raw.strip() if isinstance(raw, str) else None
        if f.secret:
            if new:
                if (why := providers.check_value(f, mode, new)) is not None:
                    raise PaymentError(why)
                changed |= stored.get(f.key) != new
                stored[f.key] = new
            elif raw == "" and f.key in stored and not f.required:
                # Cleared on purpose (only optional secrets can be cleared).
                stored.pop(f.key)
                changed = True
        else:
            if new and (why := providers.check_value(f, mode, new)) is not None:
                raise PaymentError(why)
            if raw is not None:
                changed |= (public.get(f.key) or None) != (new or None)
                public[f.key] = new or None
    # A key from the other mode left behind would fail later: say so now.
    for f in p.credentials:
        v = stored.get(f.key) if f.secret else public.get(f.key)
        if v and (why := providers.check_value(f, mode, v)) is not None:
            raise PaymentError(why)
    tg.mode = mode
    tg.public = public
    write_secrets(settings, tg, stored)
    if changed:
        # New keys: whatever was checked before no longer counts.
        for k in ("account_id", "account_name", "account_country", "default_currency",
                  "charges_enabled", "details_submitted"):  # fmt: skip
            tg.public.pop(k, None)
        tg.verified_at = None
        if tg.status in ("verified", "active"):
            tg.status = "setup"
    return changed


def missing_credentials(settings: Settings, tg: TenantPaymentGateway) -> list[str]:
    p = provider_of(tg)
    stored = read_secrets(settings, tg)
    out = []
    for f in p.credentials:
        if f.required and not (stored.get(f.key) if f.secret else (tg.public or {}).get(f.key)):
            out.append(f.label)
    return out


# ---------------------------------------------------------------- verify and webhook


@dataclass
class Check:
    ok: bool
    message: str


def _record_check(tg: TenantPaymentGateway, ok: bool, message: str) -> Check:
    tg.last_check_at = utcnow()
    tg.last_check_ok = ok
    tg.last_check_message = message[:500]
    return Check(ok, message)


def verify(settings: Settings, tg: TenantPaymentGateway) -> Check:
    """Ask the provider who the keys belong to and whether they can take payments."""
    p = provider_of(tg)
    if not p.available:
        return _record_check(tg, False, f"{p.name} can't be used yet: its integration is coming.")
    if missing := missing_credentials(settings, tg):
        return _record_check(tg, False, f"Missing: {', '.join(missing)}.")
    keys = read_secrets(settings, tg)
    try:
        a = stripe_api.account(settings.stripe_api_base, keys["secret_key"])
    except StripeError as e:
        tg.verified_at = None
        if tg.status == "verified":
            tg.status = "setup"
        return _record_check(tg, False, e.message)
    tg.public = {
        **(tg.public or {}),
        "account_id": a.id, "account_name": a.name, "account_country": a.country,
        "default_currency": a.default_currency, "charges_enabled": a.charges_enabled,
        "details_submitted": a.details_submitted,
    }  # fmt: skip
    if tg.mode == "live" and not a.charges_enabled:
        tg.verified_at = None
        if tg.status == "verified":
            tg.status = "setup"
        msg = (
            "The keys work, but this Stripe account can't take live payments yet. Finish "
            "activating it in Stripe."
        )
        return _record_check(tg, False, msg)
    tg.verified_at = utcnow()
    if tg.status == "setup":
        tg.status = "verified"
    who = a.name or a.id
    return _record_check(tg, True, f"Connected to {who} ({tg.mode} mode).")


def webhook_url(settings: Settings, tg: TenantPaymentGateway, fallback: str) -> str:
    base = (settings.payments_webhook_base_url or settings.public_base_url or fallback).rstrip("/")
    return f"{base}{WEBHOOK_PATH}/{tg.gateway.provider}/{tg.id}"


def connect_webhook(settings: Settings, tg: TenantPaymentGateway, fallback: str) -> Check:
    """Create the webhook at the provider with the account's key, and keep its secret."""
    p = provider_of(tg)
    if p.webhook != "auto" or not p.available:
        return Check(False, f"{p.name} webhooks are added by hand in its dashboard.")
    keys = read_secrets(settings, tg)
    if not keys.get("secret_key"):
        return Check(False, "Enter the secret key first.")
    url = webhook_url(settings, tg, fallback)
    old = (tg.public or {}).get("webhook_id")
    try:
        wid, secret = stripe_api.create_webhook(
            settings.stripe_api_base, keys["secret_key"], url, p.webhook_events,
            f"Shop payments ({tg.gateway.code})",
        )  # fmt: skip
    except StripeError as e:
        msg = e.message
        if "url" in msg.lower() and ("https" in msg.lower() or "invalid" in msg.lower()):
            msg += (" Stripe needs an https address it can reach: set PUBLIC_BASE_URL (or "
                    "PAYMENTS_WEBHOOK_BASE_URL) on the server.")  # fmt: skip
        return Check(False, msg)
    if old and old != wid:
        # An old endpoint left behind does no harm: its events fail our signature check.
        with contextlib.suppress(StripeError):
            stripe_api.delete_webhook(settings.stripe_api_base, keys["secret_key"], old)
    keys["webhook_secret"] = secret
    write_secrets(settings, tg, keys)
    tg.public = {**(tg.public or {}), "webhook_id": wid, "webhook_url": url}
    return Check(True, "Webhook created in Stripe. Payment events will reach the platform.")


def has_webhook(settings: Settings, tg: TenantPaymentGateway) -> bool:
    return bool(read_secrets(settings, tg).get("webhook_secret"))


def activation_problems(settings: Settings, tg: TenantPaymentGateway) -> list[str]:
    out = []
    p = providers.get(tg.gateway.provider)
    if p is None or not p.available:
        out.append("This provider's integration isn't available yet.")
    if tg.gateway.status != "active":
        out.append("The gateway is not active in Master data > Payment gateways.")
    if missing := missing_credentials(settings, tg):
        out.append(f"Missing: {', '.join(missing)}.")
    if tg.verified_at is None or tg.status == "setup":
        out.append("Verify the keys first.")
    if not module_enabled(object_session(tg), tg.tenant_id, "billing"):  # type: ignore[arg-type]
        out.append("Switch on the Payments module for the account first.")
    return out


def active_gateway(db: Session, tenant_id: uuid.UUID) -> TenantPaymentGateway | None:
    """The gateway the account's shop takes payments with (at most one is active). None while the
    Payments module is switched off for the account: its shop can't take payments then."""
    if not module_enabled(db, tenant_id, "billing"):
        return None
    tg = db.scalar(
        select(TenantPaymentGateway).where(
            TenantPaymentGateway.tenant_id == tenant_id, TenantPaymentGateway.status == "active"
        )
    )
    if tg is None or tg.gateway.status == "draft":
        return None
    p = providers.get(tg.gateway.provider)
    return tg if p is not None and p.available else None


def can_charge(tg: TenantPaymentGateway, currency: str | None) -> bool:
    allowed = tg.gateway.currencies or []
    return bool(currency) and (not allowed or (currency or "").upper() in allowed)


# ---------------------------------------------------------------- orders


def new_number(db: Session, tenant: Tenant) -> str:
    prefix = "".join(c for c in tenant.slug.upper() if c.isalnum())[:4] or "KK"
    while True:
        tail = "".join(secrets.choice(ORDER_ALPHABET) for _ in range(6))
        number = f"{prefix}-{tail}"
        if db.scalar(select(StoreOrder.id).where(StoreOrder.number == number)) is None:
            return number


def first_purchase(db: Session, tenant_id: uuid.UUID, email: str) -> bool:
    n = db.scalar(
        select(func.count()).select_from(StoreOrder).where(
            StoreOrder.tenant_id == tenant_id, StoreOrder.email == email,
            StoreOrder.status.in_(("paid", "refunded")),
        )
    )  # fmt: skip
    return not n


@dataclass
class Sale:
    """What the shop sells in one checkout, worked out by the Store API."""

    bundle_id: str
    catalogue_id: str
    plan_name: str
    data_label: str | None
    validity_days: int | None
    currency: str
    price: Decimal
    discount: Decimal
    total: Decimal
    promo: promos.Quote | None
    country_iso2: str | None
    area: str | None = None  # the catalogue's country or region sold (None: the whole of it)


def start_checkout(
    db: Session, settings: Settings, tenant: Tenant, tg: TenantPaymentGateway, sale: Sale,
    email: str, shop_name: str, return_url: str,
    before_payment: Callable[[StoreOrder], None] | None = None,
    wallet: tuple[Any, Any] | None = None,
) -> StoreOrder:  # fmt: skip
    """Make the order and its payment page at the provider. `before_payment` runs once the
    order exists, before the provider is asked for the payment page (wallets hold the sale's
    cost there).

    `wallet` (the signed-in customer and the shop's token settings): pay with the customer's
    free tokens first and the rest by card. The tokens are held now (tokens.TokenError when the
    wallet can't; the caller rolls back) and leave the wallet when the card payment succeeds."""
    p = provider_of(tg)
    keys = read_secrets(settings, tg)
    q = sale.promo if sale.promo and sale.promo.ok else None
    order = StoreOrder(
        id=str(uuid.uuid4()), number=new_number(db, tenant), tenant_id=tenant.id,
        access_key=secrets.token_urlsafe(24), status="pending", email=email,
        country_iso2=sale.country_iso2, bundle_id=sale.bundle_id, catalogue_id=sale.catalogue_id,
        area=sale.area,
        plan_name=sale.plan_name, data_label=sale.data_label, validity_days=sale.validity_days,
        currency=sale.currency, price=sale.price, discount=sale.discount, total=sale.total,
        promo_code=q.code.code if q and q.code else None,
        promotion_id=q.promotion.id if q and q.promotion else None,
        promo_code_id=q.code.id if q and q.code else None,
        gateway_id=tg.id, provider=p.key, mode=tg.mode,
    )  # fmt: skip
    db.add(order)
    db.flush()
    try:  # costs as they are at the sale, for the financial reports
        with db.begin_nested():
            finance.snapshot(db, order)
    except Exception:  # never stop a sale over reporting; it is costed later instead
        log.exception("Could not cost order %s", order.number)
    if before_payment is not None:
        before_payment(order)
    part = tokens.hold_part(db, wallet[0], wallet[1], order) if wallet is not None else None
    charge = part.card if part is not None else sale.total
    sep = "&" if "?" in return_url else "?"
    back = f"{return_url}{sep}order={order.id}&key={order.access_key}"
    paid_part = (f"{tokens.num(part.tokens)} {wallet[1].symbol} from your wallet"
                 if part is not None and wallet is not None else None)  # fmt: skip
    desc = " · ".join(x for x in (sale.data_label, f"{sale.validity_days} days"
                                  if sale.validity_days else None, paid_part) if x)  # fmt: skip
    params: dict[str, Any] = {
        "mode": "payment",
        "line_items": [{
            "quantity": 1,
            "price_data": {
                "currency": sale.currency.lower(),
                "unit_amount": providers.minor_units(p, sale.currency, float(charge)),
                "product_data": {"name": f"{sale.plan_name} eSIM"[:250],
                                 **({"description": desc} if desc else {})},
            },
        }],
        "customer_email": email,
        "client_reference_id": order.id,
        "metadata": {"order_id": order.id, "order_number": order.number},
        "payment_intent_data": {
            "description": f"{shop_name} order {order.number}"[:1000],
            "metadata": {"order_id": order.id, "order_number": order.number},
        },
        "success_url": back,
        "cancel_url": f"{back}&cancelled=1",
        "expires_at": int((utcnow() + timedelta(minutes=CHECKOUT_MINUTES + 1)).timestamp()),
    }  # fmt: skip
    if tg.gateway.payment_methods:
        params["payment_method_types"] = list(tg.gateway.payment_methods)
    try:
        s = stripe_api.create_checkout(settings.stripe_api_base, keys.get("secret_key", ""),
                                       params, idempotency_key=f"order-{order.id}")  # fmt: skip
    except StripeError as e:
        order.status = "failed"
        order.failure_message = e.message[:500]
        wallets.release(db, order)
        tokens.release_part(db, order)
        db.flush()
        raise PaymentError(e.message) from None
    order.provider_session_id = s.get("id")
    order.checkout_url = s.get("url")
    db.flush()
    return order


def pay_with_tokens(
    db: Session, tenant: Tenant, sale: Sale, customer: Any, ts: Any, mode: str,
    before_payment: Callable[[StoreOrder], None] | None = None,
) -> StoreOrder:  # fmt: skip
    """Make the order and pay it at once from the customer's token wallet (no payment page).
    Raises tokens.TokenError (nothing is kept: the caller rolls back) when the wallet can't."""
    q = sale.promo if sale.promo and sale.promo.ok else None
    order = StoreOrder(
        id=str(uuid.uuid4()), number=new_number(db, tenant), tenant_id=tenant.id,
        access_key=secrets.token_urlsafe(24), status="pending", email=customer.email,
        customer_id=customer.id,
        country_iso2=sale.country_iso2, bundle_id=sale.bundle_id, catalogue_id=sale.catalogue_id,
        area=sale.area,
        plan_name=sale.plan_name, data_label=sale.data_label, validity_days=sale.validity_days,
        currency=sale.currency, price=sale.price, discount=sale.discount, total=sale.total,
        promo_code=q.code.code if q and q.code else None,
        promotion_id=q.promotion.id if q and q.promotion else None,
        promo_code_id=q.code.id if q and q.code else None,
        gateway_id=None, provider="tokens", mode=mode,
    )  # fmt: skip
    db.add(order)
    db.flush()
    try:  # costs as they are at the sale, for the financial reports
        with db.begin_nested():
            finance.snapshot(db, order)
    except Exception:
        log.exception("Could not cost order %s", order.number)
    if before_payment is not None:
        before_payment(order)
    tokens.spend(db, customer, ts, order)
    mark_paid(db, order, None)
    return order


def mark_paid(db: Session, order: StoreOrder, payment_id: str | None) -> bool:
    """Returns True the first time (so a repeated webhook does nothing twice)."""
    if order.status == "paid":
        return False
    order.status = "paid"
    order.paid_at = utcnow()
    order.provider_payment_id = payment_id or order.provider_payment_id
    order.fulfilment = "waiting"
    order.failure_message = None
    wallets.capture(db, order)  # the sale's cost leaves the prepaid wallets, if any
    tokens.capture_part(db, order)  # wallet + card: the held tokens leave the token wallet
    if order.promotion_id:
        p = db.get(Promotion, order.promotion_id)
        code = db.get(PromoCode, order.promo_code_id) if order.promo_code_id else None
        if p is not None:
            promos.record_use(db, p, code, customer_ref=order.email, order_ref=order.number,
                              bundle_id=order.bundle_id, price=order.price,
                              discount=order.discount)  # fmt: skip
    db.flush()
    return True


def apply_session(db: Session, order: StoreOrder, s: dict[str, Any]) -> None:
    """Bring an order in line with its Checkout Session at Stripe."""
    if s.get("payment_status") in ("paid", "no_payment_required"):
        mark_paid(db, order, s.get("payment_intent") if isinstance(s.get("payment_intent"), str)
                  else (s.get("payment_intent") or {}).get("id"))  # fmt: skip
    elif s.get("status") == "expired" and order.status == "pending":
        order.status = "expired"
        wallets.release(db, order)
        tokens.release_part(db, order)
        db.flush()


def sync_order(db: Session, settings: Settings, order: StoreOrder) -> None:
    """Ask the provider about a pending order (the customer is back from the payment page)."""
    if order.status != "pending" or not order.provider_session_id or not order.gateway_id:
        return
    tg = db.get(TenantPaymentGateway, order.gateway_id)
    if tg is None:
        return
    key = read_secrets(settings, tg).get("secret_key")
    if not key:
        return
    try:
        s = stripe_api.get_checkout(settings.stripe_api_base, key, order.provider_session_id)
    except StripeError:
        return  # the webhook will still tell us
    apply_session(db, order, s)


def handle_event(db: Session, tg: TenantPaymentGateway, event: dict[str, Any]) -> str:
    """A verified Stripe event for this account. Returns what was done, for the log."""
    kind = str(event.get("type") or "")
    obj = (event.get("data") or {}).get("object") or {}
    done = tokens.handle_event(db, tg, kind, obj)  # a customer buying tokens, not a plan
    if done is not None:
        return done
    from app.services import mvno_billing

    done = mvno_billing.handle_event(db, tg, kind, obj)  # an MVNO subscription's bill or card
    if done is not None:
        return done
    if kind.startswith("checkout.session."):
        order_id = (obj.get("metadata") or {}).get("order_id") or obj.get("client_reference_id")
        order = db.get(StoreOrder, order_id) if order_id else None
        if order is None or order.tenant_id != tg.tenant_id:
            return "unknown order"
        if kind == "checkout.session.async_payment_failed":
            if order.status == "pending":
                order.status = "failed"
                order.failure_message = "The payment did not go through."
                wallets.release(db, order)
                tokens.release_part(db, order)
                db.flush()
            return "failed"
        apply_session(db, order, obj)
        return order.status
    if kind == "charge.refunded":
        pi = obj.get("payment_intent")
        order = db.scalar(select(StoreOrder).where(
            StoreOrder.tenant_id == tg.tenant_id, StoreOrder.provider_payment_id == pi
        )) if pi else None  # fmt: skip
        if order is not None and obj.get("refunded"):
            if order.status != "refunded":
                wallets.refund(db, order)
                if order.token_hold == "captured" and order.tokens:
                    # The card part went back at the provider; the wallet's part comes back too.
                    tokens.refund_order(db, order, by="payment provider",
                                        reason="The card payment was refunded.")  # fmt: skip
            order.status = "refunded"
            db.flush()
            return "refunded"
        return "ignored"
    return "ignored"


def gateways_in_use(db: Session, gateway_id: str) -> int:
    return int(db.scalar(
        select(func.count()).select_from(TenantPaymentGateway)
        .where(TenantPaymentGateway.gateway_id == gateway_id)
    ) or 0)  # fmt: skip


def gateway_usage(db: Session) -> dict[str, int]:
    rows = db.execute(
        select(TenantPaymentGateway.gateway_id, func.count())
        .group_by(TenantPaymentGateway.gateway_id)
    ).tuples()  # fmt: skip
    return dict(rows.all())


def offered(db: Session) -> list[PaymentGateway]:
    return list(db.scalars(select(PaymentGateway).where(PaymentGateway.status == "active")
                           .order_by(PaymentGateway.name)))  # fmt: skip
