"""Subscriber tokens: settings, prices in tokens, customer token wallets, top-ups and reports.

See `app/models/tokens.py` for what each table holds. The rules:

- Tokens work in a shop when its account switched them on, has the module "Payments and billing"
  with its part "Subscriber tokens", and the token was priced in the shop's currency (the
  currency of the account's active rate card). Changing rate card currency switches them off
  in the shop until the value is set again.
- A plan's **price in tokens** is its price divided by the token's value, rounded **up** (to
  whole tokens or to 0.01), so paying with tokens is never cheaper than the money price by
  accident. Promotions apply to the money price first.
- Tokens enter a wallet only when a top-up is **paid** (or by a correction); they leave it when
  a plan is bought with them. Every move is a ledger line with the balance after it, under a
  row lock on the wallet, so two purchases can never spend the same tokens.
- A plan paid with tokens is an ordinary shop order (provider `tokens`): it is costed, held and
  charged to prepaid partner wallets, counted in the reports and delivered like any other.
- **Wallet + card** (a part payment): when the wallet holds some tokens but not enough, the
  customer can use them all and pay the rest by card. The tokens are **held** on the card order
  (`StoreOrder.token_hold`) while the customer is on the payment page: they count against what
  can be spent, but stay in the wallet. They leave it when the card payment succeeds (a ledger
  purchase line for the part they cover) and are let go when it fails or expires. The card pays
  at least `MIN_CARD`, the providers' smallest charge.
"""

from __future__ import annotations

import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    Customer,
    CustomerWallet,
    CustomerWalletEntry,
    StoreOrder,
    Tenant,
    TenantPaymentGateway,
    TokenSettings,
    TokenTopUp,
)
from app.models.base import utcnow
from app.services import payment_providers as providers
from app.services import stripe_api
from app.services.tenants import module_enabled

log = logging.getLogger(__name__)

ZERO = Decimal(0)
CENT = Decimal("0.01")
MODULE, PART = "billing", "billing.tokens"
MAX_PACKS = 6
TOP_UP_MINUTES = 30
# Tokens held for a card payment count for this long (the payment page lives 30 minutes): a hold
# older than this no longer keeps the tokens aside. A payment that still comes through later takes
# them then, if the wallet has them.
HOLD_MINUTES = 45
MIN_CARD = Decimal("0.50")
NAME_DEFAULT, SYMBOL_DEFAULT = "Tokens", "TK"
DEFAULT_PACKS: list[dict[str, Any]] = [
    {"tokens": 10, "bonus": 0}, {"tokens": 25, "bonus": 0},
    {"tokens": 50, "bonus": 3}, {"tokens": 100, "bonus": 10},
]  # fmt: skip


class TokenError(ValueError):
    """A sentence to show the person (admin or customer)."""


def q2(v: Decimal | float | int | str | None) -> Decimal:
    return Decimal(str(v or 0)).quantize(CENT, rounding=ROUND_HALF_UP)


# ---------------------------------------------------------------- settings


def part_on(db: Session, tenant_id: uuid.UUID) -> bool:
    return module_enabled(db, tenant_id, MODULE, PART)


def settings_of(db: Session, tenant_id: uuid.UUID) -> TokenSettings | None:
    return db.get(TokenSettings, tenant_id)


# The built-in token icons (drawn by the admin and the shop kit); "image" is an uploaded one.
ICONS = (
    "coin",
    "star",
    "gem",
    "bolt",
    "crown",
    "heart",
    "leaf",
    "flame",
    "rocket",
    "gift",
    "image",
)


def icon_url(ts: TokenSettings, api_base: str | None) -> str | None:
    """Where a shop page loads the token's uploaded picture (None: a built-in icon)."""
    if ts.icon != "image" or not ts.icon_file or not api_base:
        return None
    return f"{api_base}/token-icon?v={ts.icon_file[:8]}"


def defaults(tenant_id: uuid.UUID, currency: str | None) -> TokenSettings:
    """What a new account starts from (not saved)."""
    return TokenSettings(
        tenant_id=tenant_id, enabled=False, name=NAME_DEFAULT, symbol=SYMBOL_DEFAULT,
        value=Decimal(1), currency=currency or "USD", decimals=2, icon="coin", pay_with_tokens=True,
        show_prices=True, packs=[dict(p) for p in DEFAULT_PACKS], custom_amount=True,
        min_top_up=Decimal(5), max_top_up=Decimal(500), max_balance=None,
    )  # fmt: skip


def problems(db: Session, ts: TokenSettings | None, currency: str | None) -> list[str]:
    """Why tokens don't work in the shop right now (empty: they do)."""
    out: list[str] = []
    if ts is None or not ts.enabled:
        return ["Tokens are switched off."]
    if not part_on(db, ts.tenant_id):
        out.append("The account above has switched Subscriber tokens off for this account.")
    if not currency:
        out.append("The shop has no currency yet: it needs an active rate card.")
    elif ts.currency != currency:
        out.append(f"The token is priced in {ts.currency} but the shop sells in {currency}."
                   " Set the token's value again.")  # fmt: skip
    return out


def active(db: Session, tenant_id: uuid.UUID, currency: str | None) -> TokenSettings | None:
    """The account's token settings when tokens work in its shop now, else None."""
    ts = settings_of(db, tenant_id)
    return ts if ts is not None and not problems(db, ts, currency) else None


def clean_packs(raw: list[dict[str, Any]], decimals: int) -> list[dict[str, Any]]:
    packs: list[dict[str, Any]] = []
    seen: set[Decimal] = set()
    for p in raw[: MAX_PACKS + 1]:
        tokens = round_tokens(Decimal(str(p.get("tokens") or 0)), decimals, up=False)
        bonus = round_tokens(Decimal(str(p.get("bonus") or 0)), decimals, up=False)
        if tokens <= 0:
            raise TokenError("Each top-up pack needs more than zero tokens.")
        if bonus < 0:
            raise TokenError("Bonus tokens can't be below zero.")
        if bonus > tokens:
            raise TokenError("A pack's bonus can't be more than the tokens it sells.")
        if tokens in seen:
            raise TokenError(f"There are two packs of {num(tokens)} tokens.")
        seen.add(tokens)
        packs.append({"tokens": float(tokens), "bonus": float(bonus)})
    if len(packs) > MAX_PACKS:
        raise TokenError(f"At most {MAX_PACKS} top-up packs.")
    return sorted(packs, key=lambda p: p["tokens"])


def num(v: Decimal | float) -> str:
    d = Decimal(str(v))
    return f"{d:,.0f}" if d == d.to_integral_value() else f"{d:,.2f}"


# ---------------------------------------------------------------- prices in tokens


def round_tokens(v: Decimal, decimals: int, *, up: bool = True) -> Decimal:
    step = Decimal(1) if decimals == 0 else CENT
    return v.quantize(step, rounding=ROUND_CEILING if up else ROUND_HALF_UP)


def to_tokens(ts: TokenSettings, price: Decimal | float | None) -> Decimal | None:
    """A money price in tokens, rounded up."""
    if price is None or ts.value is None or Decimal(ts.value) <= 0:
        return None
    return round_tokens(Decimal(str(price)) / Decimal(ts.value), ts.decimals)


def to_money(ts: TokenSettings, tokens: Decimal | float) -> Decimal:
    return q2(Decimal(str(tokens)) * Decimal(ts.value))


def shop_info(ts: TokenSettings, api_base: str | None = None) -> dict[str, Any]:
    """What a shop page gets about the token (Store API `store.tokens`)."""
    return {
        "name": ts.name, "symbol": ts.symbol, "value": float(ts.value),
        "icon": ts.icon if ts.icon != "image" or ts.icon_file else "coin",
        "icon_url": icon_url(ts, api_base),
        "currency": ts.currency, "decimals": ts.decimals,
        "pay": ts.pay_with_tokens, "show_prices": ts.show_prices,
        "packs": [
            {**p, "price": float(to_money(ts, p["tokens"]))} for p in (ts.packs or [])
        ],
        "custom": {"min": float(ts.min_top_up), "max": float(ts.max_top_up)}
        if ts.custom_amount else None,
        "max_balance": float(ts.max_balance) if ts.max_balance is not None else None,
    }  # fmt: skip


# ---------------------------------------------------------------- wallets


def wallet_of(db: Session, customer_id: str) -> CustomerWallet | None:
    return db.get(CustomerWallet, customer_id)


def ensure(db: Session, customer: Customer) -> CustomerWallet:
    w = db.get(CustomerWallet, customer.id)
    if w is None:
        w = CustomerWallet(customer_id=customer.id, tenant_id=customer.tenant_id,
                           balance=ZERO, topped_up=ZERO, spent=ZERO, frozen=False)  # fmt: skip
        db.add(w)
        db.flush()
    return w


def held(db: Session, customer_id: str) -> Decimal:
    """Tokens kept aside for card payments the customer is making right now."""
    since = utcnow() - timedelta(minutes=HOLD_MINUTES)
    return q2(db.scalar(
        select(func.sum(StoreOrder.tokens)).where(
            StoreOrder.customer_id == customer_id, StoreOrder.token_hold == "held",
            StoreOrder.status == "pending", StoreOrder.created_at >= since,
        )
    ))  # fmt: skip


def available(db: Session, w: CustomerWallet | None) -> Decimal:
    """What the customer can spend now: the balance less the tokens held for card payments."""
    if w is None:
        return ZERO
    return max(ZERO, q2(w.balance) - held(db, w.customer_id))


def lock(db: Session, customer: Customer) -> CustomerWallet:
    ensure(db, customer)
    w = db.scalar(select(CustomerWallet).where(CustomerWallet.customer_id == customer.id)
                  .with_for_update().execution_options(populate_existing=True))  # fmt: skip
    assert w is not None
    return w


def _entry(db: Session, w: CustomerWallet, kind: str, tokens: Decimal, **kw: Any
           ) -> CustomerWalletEntry:  # fmt: skip
    w.balance = q2(w.balance) + q2(tokens)
    now = utcnow()
    w.last_activity_at = now
    e = CustomerWalletEntry(tenant_id=w.tenant_id, customer_id=w.customer_id, kind=kind,
                            tokens=q2(tokens), balance_after=q2(w.balance), created_at=now,
                            **kw)  # fmt: skip
    db.add(e)
    return e


def adjust(db: Session, customer: Customer, tokens: Decimal, *, by: str, reason: str
           ) -> CustomerWalletEntry:  # fmt: skip
    """A correction by the shop's people (goodwill credit, a mistake ...), with a reason."""
    tokens = q2(tokens)
    if tokens == 0:
        raise TokenError("A correction can't be zero.")
    if not reason.strip():
        raise TokenError("Say why the wallet is being corrected.")
    w = lock(db, customer)
    if tokens < 0 and available(db, w) + tokens < 0:
        raise TokenError(f"The wallet only has {num(available(db, w))} tokens free to take"
                         " (the rest is held for a payment).")  # fmt: skip
    e = _entry(
        db,
        w,
        "adjustment",
        tokens,
        note=reason.strip()[:2000],
        created_by=by,
        description="Added by the shop" if tokens > 0 else "Taken off by the shop",
    )
    db.flush()
    return e


def set_frozen(db: Session, customer: Customer, frozen: bool) -> CustomerWallet:
    w = lock(db, customer)
    w.frozen = frozen
    db.flush()
    return w


# ---------------------------------------------------------------- paying for a plan


def spend(db: Session, customer: Customer, ts: TokenSettings, order: StoreOrder) -> None:
    """Take a plan's tokens from the customer's wallet (in the order's transaction)."""
    tokens = to_tokens(ts, order.total)
    if tokens is None or tokens <= 0:
        raise TokenError("This plan can't be paid with tokens.")
    w = lock(db, customer)
    if w.frozen:
        raise TokenError("Your token wallet is on hold. Please contact the shop.")
    free = available(db, w)
    if free < tokens:
        raise TokenError(f"Not enough {ts.name}: this plan needs {num(tokens)}"
                         f" {ts.symbol}, you have {num(free)}.")  # fmt: skip
    w.spent = q2(w.spent) + tokens
    order.tokens = tokens
    _entry(db, w, "purchase", -tokens, amount=q2(order.total), currency=order.currency,
           token_value=ts.value, mode=order.mode, order_id=order.id, reference=order.number,
           description=order.plan_name[:200])  # fmt: skip
    db.flush()


def paid_from_wallet(order: StoreOrder) -> bool:
    """Tokens left the wallet for this order: all of it (provider tokens), or a part of it."""
    return bool(order.tokens) and (order.provider == "tokens" or order.token_hold == "captured")


def paid_with(order: StoreOrder) -> str:
    """card, tokens (the wallet alone), split (wallet + card), wallet (an API order, from the
    account's own prepaid wallet) or partner (a B2C API order of an account that isn't on wallet
    billing: its subscriber paid it, not us) or promo (given away with a brand), for people and
    reports."""
    if order.provider == "tokens":
        return "tokens"
    if order.provider in ("wallet", "partner", "promo"):
        return order.provider
    if order.token_hold in ("held", "captured") and order.tokens:
        return "split"
    return "card"


def card_part(order: StoreOrder) -> Decimal:
    """The money the card pays (or paid) for an order: its total less what the wallet covers."""
    if order.provider in ("tokens", "wallet", "partner", "promo"):
        return ZERO
    if order.token_hold in ("held", "captured") and order.wallet_amount:
        return q2(order.total) - q2(order.wallet_amount)
    return q2(order.total)


@dataclass
class Part:
    tokens: Decimal
    money: Decimal  # what the tokens cover
    card: Decimal  # what the card pays


def plan_part(ts: TokenSettings, free: Decimal, total: Decimal) -> Part:
    """How much of `total` the wallet covers when it can't cover all of it: every free token,
    leaving the card at least MIN_CARD."""
    total = q2(total)
    needed = to_tokens(ts, total)
    if needed is None or free <= 0:
        raise TokenError(f"You have no {ts.name} to use.")
    if free >= needed:
        raise TokenError(f"You have enough {ts.name} to pay for all of it.")
    value = Decimal(ts.value)
    step = Decimal(1) if ts.decimals == 0 else CENT
    tokens = free.quantize(step, rounding=ROUND_FLOOR)
    money = (tokens * value).quantize(CENT, rounding=ROUND_FLOOR)
    if total - money < MIN_CARD:
        tokens = ((total - MIN_CARD) / value).quantize(step, rounding=ROUND_FLOOR)
        money = (tokens * value).quantize(CENT, rounding=ROUND_FLOOR)
    if tokens <= 0 or money <= 0:
        raise TokenError(f"Too few {ts.name} to use on this plan.")
    return Part(tokens=q2(tokens), money=q2(money), card=q2(total - money))


def hold_part(db: Session, customer: Customer, ts: TokenSettings, order: StoreOrder) -> Part:
    """Keep the wallet's free tokens aside for a card order (wallet + card). The order's total
    stays the plan's price; the card is charged `Part.card`."""
    w = lock(db, customer)
    if w.frozen:
        raise TokenError("Your token wallet is on hold. Please contact the shop.")
    part = plan_part(ts, available(db, w), Decimal(order.total))
    order.customer_id = customer.id
    order.tokens = part.tokens
    order.wallet_amount = part.money
    order.token_hold = "held"
    db.flush()
    return part


def capture_part(db: Session, order: StoreOrder) -> None:
    """The card payment of a part payment succeeded: the held tokens leave the wallet."""
    if order.token_hold != "held" or not order.tokens or not order.customer_id:
        return
    customer = db.get(Customer, order.customer_id)
    if customer is None:
        order.token_hold = "released"
        return
    w = lock(db, customer)
    tokens = q2(order.tokens)
    if q2(w.balance) < tokens:  # a hold that ran out, and the tokens were spent since
        log.warning("Order %s: wallet has %s of the %s tokens held", order.number,
                    w.balance, tokens)  # fmt: skip
        tokens = max(ZERO, q2(w.balance))
        order.tokens = tokens
    w.spent = q2(w.spent) + tokens
    order.token_hold = "captured"
    if tokens > 0:
        _entry(db, w, "purchase", -tokens, amount=q2(order.wallet_amount),
               currency=order.currency, token_value=to_value(order), mode=order.mode,
               order_id=order.id, reference=order.number,
               description=f"{order.plan_name} (with card)"[:200])  # fmt: skip
    db.flush()


def to_value(order: StoreOrder) -> Decimal | None:
    if order.tokens and order.wallet_amount:
        return (Decimal(order.wallet_amount) / Decimal(order.tokens)).quantize(Decimal("0.0001"))
    return None


def release_part(db: Session, order: StoreOrder) -> None:
    """The card payment failed or expired: the held tokens are free again."""
    if order.token_hold == "held":
        order.token_hold = "released"
        db.flush()


def refund_order(db: Session, order: StoreOrder, *, by: str, reason: str | None = None) -> None:
    """A plan paid with tokens is refunded: its tokens go back into the wallet (for a part
    payment, the tokens part; the card part is refunded at the payment provider)."""
    if not paid_from_wallet(order) or not order.customer_id:
        raise TokenError("Only plans paid with tokens can be refunded to the wallet.")
    customer = db.get(Customer, order.customer_id)
    if customer is None:
        raise TokenError("The customer is gone.")
    already = db.scalar(
        select(CustomerWalletEntry.id).where(
            CustomerWalletEntry.order_id == order.id, CustomerWalletEntry.kind == "refund"
        )
    )
    if already is not None:
        return
    w = lock(db, customer)
    tokens = q2(order.tokens)
    w.spent = max(ZERO, q2(w.spent) - tokens)
    _entry(db, w, "refund", tokens,
           amount=q2(order.total if order.provider == "tokens" else order.wallet_amount),
           currency=order.currency,
           mode=order.mode, order_id=order.id, reference=order.number,
           description=f"Refund: {order.plan_name}"[:200], note=reason, created_by=by)  # fmt: skip
    db.flush()


# ---------------------------------------------------------------- top-ups


def new_number(db: Session, tenant: Tenant) -> str:
    prefix = "".join(c for c in tenant.slug.upper() if c.isalnum())[:4] or "KK"
    alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
    while True:
        number = f"{prefix}-T{''.join(secrets.choice(alphabet) for _ in range(6))}"
        if db.scalar(select(TokenTopUp.id).where(TokenTopUp.number == number)) is None:
            return number


@dataclass
class TopUpChoice:
    tokens: Decimal
    bonus: Decimal
    amount: Decimal


def choose(ts: TokenSettings, w: CustomerWallet | None, *, pack: float | None,
           tokens: float | None) -> TopUpChoice:  # fmt: skip
    """Check what the customer asked to buy against the shop's packs and limits."""
    if pack is not None:
        p = next((x for x in ts.packs or [] if Decimal(str(x["tokens"])) == Decimal(str(pack))),
                 None)  # fmt: skip
        if p is None:
            raise TokenError("That top-up pack isn't offered any more.")
        n, bonus = q2(p["tokens"]), q2(p.get("bonus") or 0)
    elif tokens is not None:
        if not ts.custom_amount:
            raise TokenError("Pick one of the top-up packs.")
        n, bonus = round_tokens(Decimal(str(tokens)), ts.decimals, up=False), ZERO
        if n < q2(ts.min_top_up) or n > q2(ts.max_top_up):
            raise TokenError(f"Top up between {num(q2(ts.min_top_up))} and"
                             f" {num(q2(ts.max_top_up))} {ts.symbol}.")  # fmt: skip
    else:
        raise TokenError("Pick how many tokens to buy.")
    if w is not None and w.frozen:
        raise TokenError("Your token wallet is on hold. Please contact the shop.")
    if ts.max_balance is not None:
        now = q2(w.balance) if w else ZERO
        if now + n + bonus > q2(ts.max_balance):
            raise TokenError(f"A wallet can hold at most {num(q2(ts.max_balance))} {ts.symbol}.")
    amount = to_money(ts, n)
    if amount <= 0:
        raise TokenError("That top-up is too small.")
    return TopUpChoice(n, bonus, amount)


def start_top_up(db: Session, settings: Settings, tenant: Tenant, tg: TenantPaymentGateway,
                 customer: Customer, ts: TokenSettings, choice: TopUpChoice, shop_name: str,
                 return_url: str, read_key: Any) -> TokenTopUp:  # fmt: skip
    """Make the top-up and its payment page at the provider."""
    p = providers.get(tg.gateway.provider)
    if p is None:
        raise TokenError("Online payment isn't open right now.")
    t = TokenTopUp(
        id=str(uuid.uuid4()), number=new_number(db, tenant), tenant_id=tenant.id,
        customer_id=customer.id, status="pending", tokens=choice.tokens, bonus=choice.bonus,
        amount=choice.amount, currency=ts.currency, token_value=ts.value, gateway_id=tg.id,
        provider=p.key, mode=tg.mode,
    )  # fmt: skip
    db.add(t)
    db.flush()
    sep = "&" if "?" in return_url else "?"
    back = f"{return_url}{sep}topup={t.id}"
    label = f"{num(choice.tokens)} {ts.name}"
    if choice.bonus > 0:
        label += f" + {num(choice.bonus)} bonus"
    params: dict[str, Any] = {
        "mode": "payment",
        "line_items": [{
            "quantity": 1,
            "price_data": {
                "currency": ts.currency.lower(),
                "unit_amount": providers.minor_units(p, ts.currency, float(choice.amount)),
                "product_data": {"name": label[:250],
                                 "description": f"Top-up for your {shop_name} wallet"[:500]},
            },
        }],
        "customer_email": customer.email,
        "client_reference_id": t.id,
        "metadata": {"top_up_id": t.id, "top_up_number": t.number},
        "payment_intent_data": {
            "description": f"{shop_name} token top-up {t.number}"[:1000],
            "metadata": {"top_up_id": t.id, "top_up_number": t.number},
        },
        "success_url": back,
        "cancel_url": f"{back}&cancelled=1",
        "expires_at": int((utcnow() + timedelta(minutes=TOP_UP_MINUTES + 1)).timestamp()),
    }  # fmt: skip
    if tg.gateway.payment_methods:
        params["payment_method_types"] = list(tg.gateway.payment_methods)
    try:
        s = stripe_api.create_checkout(settings.stripe_api_base, read_key(tg), params,
                                       idempotency_key=f"topup-{t.id}")  # fmt: skip
    except stripe_api.StripeError as e:
        t.status, t.failure_message = "failed", e.message[:500]
        db.flush()
        raise TokenError(f"The payment page couldn't be opened: {e.message}") from None
    t.provider_session_id = s.get("id")
    t.checkout_url = s.get("url")
    db.flush()
    return t


def mark_paid(db: Session, t: TokenTopUp, payment_id: str | None) -> bool:
    """The top-up is paid: its tokens (and bonus) go into the wallet, once."""
    t = db.scalar(select(TokenTopUp).where(TokenTopUp.id == t.id).with_for_update()
                  .execution_options(populate_existing=True)) or t  # fmt: skip
    if t.status == "paid":
        return False
    customer = db.get(Customer, t.customer_id)
    if customer is None:
        return False
    t.status, t.paid_at = "paid", utcnow()
    t.provider_payment_id = payment_id or t.provider_payment_id
    t.failure_message = None
    w = lock(db, customer)
    w.topped_up = q2(w.topped_up) + q2(t.tokens) + q2(t.bonus)
    _entry(db, w, "top_up", q2(t.tokens), amount=q2(t.amount), currency=t.currency,
           token_value=t.token_value, mode=t.mode, top_up_id=t.id, reference=t.number,
           description="Top-up")  # fmt: skip
    if q2(t.bonus) > 0:
        _entry(db, w, "bonus", q2(t.bonus), currency=t.currency, token_value=t.token_value,
               mode=t.mode, top_up_id=t.id, reference=t.number,
               description="Bonus tokens")  # fmt: skip
    db.flush()
    return True


def apply_session(db: Session, t: TokenTopUp, s: dict[str, Any]) -> None:
    if s.get("payment_status") in ("paid", "no_payment_required"):
        pi = s.get("payment_intent")
        mark_paid(db, t, pi if isinstance(pi, str) else (pi or {}).get("id"))
    elif s.get("status") == "expired" and t.status == "pending":
        t.status = "expired"
        db.flush()


def sync(db: Session, settings: Settings, t: TokenTopUp, read_key: Any) -> None:
    """Ask the provider about a pending top-up (the customer is back from the payment page)."""
    if t.status != "pending" or not t.provider_session_id or not t.gateway_id:
        return
    tg = db.get(TenantPaymentGateway, t.gateway_id)
    key = read_key(tg) if tg is not None else None
    if not key:
        return
    try:
        s = stripe_api.get_checkout(settings.stripe_api_base, key, t.provider_session_id)
    except stripe_api.StripeError:
        return
    apply_session(db, t, s)


def reverse(db: Session, t: TokenTopUp) -> None:
    """The top-up's payment was refunded at the provider: take its tokens back. The balance can
    go below zero when they were spent already; the customer then tops up before buying."""
    if t.status == "refunded":
        return
    was_paid = t.status == "paid"
    t.status = "refunded"
    customer = db.get(Customer, t.customer_id)
    if not was_paid or customer is None:
        db.flush()
        return
    w = lock(db, customer)
    back = q2(t.tokens) + q2(t.bonus)
    w.topped_up = max(ZERO, q2(w.topped_up) - back)
    _entry(db, w, "reversal", -back, amount=-q2(t.amount), currency=t.currency,
           token_value=t.token_value, mode=t.mode, top_up_id=t.id, reference=t.number,
           description="Top-up refunded")  # fmt: skip
    db.flush()


def handle_event(db: Session, tg: TenantPaymentGateway, kind: str,
                 obj: dict[str, Any]) -> str | None:  # fmt: skip
    """A provider event about a top-up (None when it isn't about one)."""
    if kind.startswith("checkout.session."):
        tid = (obj.get("metadata") or {}).get("top_up_id")
        if not tid:
            return None
        t = db.get(TokenTopUp, tid)
        if t is None or t.tenant_id != tg.tenant_id:
            return "unknown top-up"
        if kind == "checkout.session.async_payment_failed":
            if t.status == "pending":
                t.status, t.failure_message = "failed", "The payment did not go through."
                db.flush()
            return "top-up failed"
        apply_session(db, t, obj)
        return f"top-up {t.status}"
    if kind == "charge.refunded":
        pi = obj.get("payment_intent")
        t = db.scalar(select(TokenTopUp).where(TokenTopUp.tenant_id == tg.tenant_id,
                                               TokenTopUp.provider_payment_id == pi)
                      ) if pi else None  # fmt: skip
        if t is None:
            return None
        if obj.get("refunded"):
            reverse(db, t)
            return "top-up refunded"
        return "ignored"
    return None


# ---------------------------------------------------------------- reports


@dataclass
class Summary:
    wallets: int
    with_balance: int
    outstanding: Decimal  # tokens held by customers now
    topped_up_tokens: Decimal
    bonus_tokens: Decimal
    top_up_money: Decimal
    top_ups: int
    spent_tokens: Decimal
    spent_money: Decimal  # the plans' prices
    purchases: int
    refunded_tokens: Decimal
    reversed_tokens: Decimal
    adjusted_tokens: Decimal


def summary(db: Session, tenant_id: uuid.UUID, start: datetime, end: datetime,
            mode: str | None = "live") -> Summary:  # fmt: skip
    wallets = db.execute(select(func.count(), func.sum(CustomerWallet.balance),
                                func.sum(case((CustomerWallet.balance > 0, 1), else_=0)))
                         .where(CustomerWallet.tenant_id == tenant_id)).one()  # fmt: skip
    q = (select(CustomerWalletEntry.kind, func.sum(CustomerWalletEntry.tokens),
                func.sum(CustomerWalletEntry.amount), func.count())
         .where(CustomerWalletEntry.tenant_id == tenant_id,
                CustomerWalletEntry.created_at >= start, CustomerWalletEntry.created_at < end)
         .group_by(CustomerWalletEntry.kind))  # fmt: skip
    if mode:
        q = q.where(CustomerWalletEntry.mode == mode)
    by = {k: (q2(t), q2(a), int(n)) for k, t, a, n in db.execute(q).tuples()}
    z = (ZERO, ZERO, 0)
    return Summary(
        wallets=int(wallets[0] or 0), with_balance=int(wallets[2] or 0),
        outstanding=q2(wallets[1]),
        topped_up_tokens=by.get("top_up", z)[0], bonus_tokens=by.get("bonus", z)[0],
        top_up_money=by.get("top_up", z)[1], top_ups=by.get("top_up", z)[2],
        spent_tokens=-by.get("purchase", z)[0], spent_money=by.get("purchase", z)[1],
        purchases=by.get("purchase", z)[2], refunded_tokens=by.get("refund", z)[0],
        reversed_tokens=-by.get("reversal", z)[0], adjusted_tokens=by.get("adjustment", z)[0],
    )  # fmt: skip


def by_month(db: Session, tenant_id: uuid.UUID, start: datetime, end: datetime,
             mode: str | None = "live") -> list[dict[str, Any]]:  # fmt: skip
    month = func.date_format(CustomerWalletEntry.created_at, "%Y-%m")
    q = (select(month, CustomerWalletEntry.kind, func.sum(CustomerWalletEntry.tokens),
                func.sum(CustomerWalletEntry.amount))
         .where(CustomerWalletEntry.tenant_id == tenant_id,
                CustomerWalletEntry.created_at >= start, CustomerWalletEntry.created_at < end)
         .group_by(month, CustomerWalletEntry.kind).order_by(month))  # fmt: skip
    if mode:
        q = q.where(CustomerWalletEntry.mode == mode)
    rows: dict[str, dict[str, Any]] = {}
    for m, kind, tokens, amount in db.execute(q).tuples():
        r = rows.setdefault(m, {"month": m, "top_up_tokens": ZERO, "bonus_tokens": ZERO,
                                "top_up_money": ZERO, "spent_tokens": ZERO,
                                "spent_money": ZERO, "refunded_tokens": ZERO,
                                "other_tokens": ZERO})  # fmt: skip
        tokens, amount = q2(tokens), q2(amount)
        if kind == "top_up":
            r["top_up_tokens"] += tokens
            r["top_up_money"] += amount
        elif kind == "bonus":
            r["bonus_tokens"] += tokens
        elif kind == "purchase":
            r["spent_tokens"] += -tokens
            r["spent_money"] += amount
        elif kind == "refund":
            r["refunded_tokens"] += tokens
        else:
            r["other_tokens"] += tokens
    return list(rows.values())


def top_ups_in(db: Session, tenant_id: uuid.UUID, start: datetime, end: datetime,
               mode: str | None = "live", q: str | None = None
               ) -> list[tuple[TokenTopUp, str | None]]:  # fmt: skip
    """Top-ups paid (or refunded since) in the period, newest first, with the buyer's email."""
    stmt = (
        select(TokenTopUp, Customer.email)
        .join(Customer, Customer.id == TokenTopUp.customer_id, isouter=True)
        .where(TokenTopUp.tenant_id == tenant_id, TokenTopUp.status.in_(("paid", "refunded")),
               TokenTopUp.paid_at >= start, TokenTopUp.paid_at < end)
        .order_by(TokenTopUp.paid_at.desc())
    )  # fmt: skip
    if mode:
        stmt = stmt.where(TokenTopUp.mode == mode)
    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(TokenTopUp.number.like(like) | Customer.email.like(like))
    return [(t, e) for t, e in db.execute(stmt).tuples()]


def money_moves(db: Session, tenant_id: uuid.UUID, start: datetime, end: datetime,
                mode: str | None = "live") -> list[tuple[str, datetime, int, Decimal]]:  # fmt: skip
    """Ledger lines with money behind them (top-ups and plans paid), one per line: kind, when,
    1, money (positive)."""
    stmt = (
        select(CustomerWalletEntry.kind, CustomerWalletEntry.created_at,
               CustomerWalletEntry.amount)
        .where(CustomerWalletEntry.tenant_id == tenant_id,
               CustomerWalletEntry.kind.in_(("top_up", "purchase")),
               CustomerWalletEntry.created_at >= start, CustomerWalletEntry.created_at < end)
    )  # fmt: skip
    if mode:
        stmt = stmt.where(CustomerWalletEntry.mode == mode)
    return [(k, at, 1, abs(q2(a))) for k, at, a in db.execute(stmt).tuples()]
