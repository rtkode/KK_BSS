"""Prepaid wallets at work: who pays by wallet, holding a sale's cost, charging it, top-ups.

See app/models/wallet.py for the idea. The rules:

**Who is charged.** For a sale in a shop, every account in the chain from the shop up to (not
including) the platform that is on wallet billing is charged what it pays the account above for
the plan, at its active rate card now (the same figure the financial reports freeze on the
order, rounded to the cent). A sub-partner on wallet billing under a partner on wallet billing
means both wallets pay their own part: the sub-partner pays its partner, the partner pays the
platform.

**Before the sale is accepted** (`reserve`), the wallets in the chain are locked (SELECT ... FOR
UPDATE, always in the same order, so two checkouts can never deadlock or spend the same money)
and each must have what the sale costs it available (balance less what other customers' payments
are holding). If one hasn't, or the cost can't be worked out from its rate card, the sale is
turned away (`Refused`) and the customer only ever sees a neutral "temporarily unavailable".
Otherwise the cost is held for the order (`hold`).

**When the payment succeeds** (`capture`), each hold becomes a sale on the ledger. A failed or
expired payment lets the hold go (`release`); a hold whose payment is still open long after the
payment page closed is let go too, so stuck holds never block a partner. If such a payment comes
through anyway, it is charged then. A refunded sale is paid back to the wallet (`refund`).

**MVNO bills** go through the same wallets. A new subscription's first bill is held and turned
away like any other sale. Renewals and roaming of customers a shop already has are always taken
when they are paid (`debit`), even below zero: running out stops new sales, never a customer's
service.

**The shop hides what can't be paid for** (`Cover`): a plan that costs an account in the chain more
than its balance is not shown, and with nothing left no plan is.

**Only live sales** touch wallets; test-mode payments are neither checked nor charged (unless
WALLET_CHARGE_TEST_ORDERS is set, to try wallets out with a provider's test keys).

**Warnings.** When what is available drops below the wallet's alert level, the account's billing
contact and its users who can see the wallet get an email, and the admin app shows a notice. When
it is not enough for the next sale (sales are being turned away), they are told again, and so is
the account above, which tops it up. Each warning goes out once until a top-up clears it.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    MvnoRateCard,
    PartnerCatalogue,
    Storefront,
    StoreOrder,
    Tenant,
    TenantProfile,
    TenantType,
    Wallet,
    WalletEntry,
    WalletHold,
)
from app.models.base import utcnow
from app.models.wallet import SERVICES
from app.services import catalogues as cat
from app.services import finance
from app.services import partner_rates as pr

log = logging.getLogger(__name__)
CENT = Decimal("0.01")
ZERO = Decimal("0.00")
# A hold whose payment is still open this long after the order was made is let go. The payment
# page lives 31 minutes; this leaves room for a slow bank.
HOLD_MINUTES = 90
# What the customer sees when a sale is turned away: never why.
UNAVAILABLE = "This plan is temporarily unavailable. Please try again later."
ALERTS_KEY = "wallet_alerts"


class Refused(Exception):
    """A sale turned away by a wallet. The reason is for the logs and the admins, never for the
    customer."""

    def __init__(self, tenant_id: uuid.UUID, reason: str, *, balance: bool = False) -> None:
        super().__init__(reason)
        self.tenant_id = tenant_id
        self.reason = reason
        self.balance = balance  # turned away for want of balance (else: it couldn't be priced)


class WalletError(ValueError):
    pass


def cents(v: Decimal | float | int | str) -> Decimal:
    return Decimal(v).quantize(CENT, rounding=ROUND_HALF_UP)


# ---------------------------------------------------------------- who is on wallet billing


def on_wallet(db: Session, tenant_id: uuid.UUID) -> bool:
    p = db.get(TenantProfile, tenant_id)
    return p is not None and p.billing_model == "wallet"


def wallet_currency(db: Session, tenant_id: uuid.UUID) -> str:
    """A new wallet's currency: the rate card the account buys at, else its profile's, else USD."""
    card = pr.active_card(db, tenant_id)
    if card is not None:
        return card.currency
    mobile = db.get(MvnoRateCard, tenant_id)
    if mobile is not None:
        return mobile.currency
    p = db.get(TenantProfile, tenant_id)
    return (p.currency if p is not None and p.currency else None) or "USD"


def ensure(db: Session, tenant_id: uuid.UUID, by: str | None = None) -> Wallet:
    """The account's wallet, opened (empty) if it has none yet."""
    w = db.get(Wallet, tenant_id)
    if w is None:
        w = Wallet(tenant_id=tenant_id, currency=wallet_currency(db, tenant_id), balance=ZERO,
                   reserved=ZERO, alert_state="ok", updated_by=by)  # fmt: skip
        db.add(w)
        db.flush()
    elif w.last_top_up_at is None and not w.balance and not w.reserved:
        # Opened with the billing details, before the partner had a rate card: sales are priced
        # in the card's currency, so a wallet nobody has used yet moves to it.
        card = pr.active_card(db, tenant_id)
        if card is not None and card.currency != w.currency and db.scalar(
                select(WalletEntry.id).where(WalletEntry.tenant_id == tenant_id).limit(1)) is None:
            w.currency = card.currency
            db.flush()
    return w


def threshold_of(db: Session, tenant_id: uuid.UUID) -> Decimal | None:
    """The balance the account is warned at (required for an account on wallet billing)."""
    w = db.get(Wallet, tenant_id)
    return w.low_balance_threshold if w is not None else None


def currency_of(db: Session, t: Tenant) -> str:
    """The currency of the account's wallet, or the one it would open in."""
    w = db.get(Wallet, t.id)
    return w.currency if w is not None else wallet_currency(db, t.id)


def set_threshold(db: Session, tenant_id: uuid.UUID, amount: Decimal, by: str) -> None:
    """Set with the billing details: no warning goes out now, the next sale looks at it."""
    w = lock(db, [ensure(db, tenant_id, by).tenant_id])[tenant_id]
    w.low_balance_threshold, w.updated_by = cents(amount), by
    db.flush()


def available(w: Wallet) -> Decimal:
    return cents(w.balance) - cents(w.reserved)


def state(w: Wallet) -> str:
    """ok, low or paused (nothing left: the next sale will be turned away, or one was)."""
    left = available(w)
    if left <= 0 or (w.paused_since is not None and w.refused_sales > 0):
        return "paused"
    if w.low_balance_threshold is not None and left < cents(w.low_balance_threshold):
        return "low"
    return "ok"


def holder(db: Session, tenant_id: uuid.UUID) -> Tenant | None:
    """The account a wallet is held with (the one above, which tops it up)."""
    t = db.get(Tenant, tenant_id)
    return db.get(Tenant, t.parent_id) if t is not None and t.parent_id else None


# ---------------------------------------------------------------- warnings


@dataclass
class Alert:
    tenant_id: uuid.UUID
    state: str  # low, paused, topped_up
    amount: Decimal | None = None  # for topped_up: how much came in


def _queue(db: Session, alert: Alert) -> None:
    db.info.setdefault(ALERTS_KEY, []).append(alert)


def review(db: Session, w: Wallet) -> None:
    """Queue a warning when the wallet has newly gone low or run out; clear it once it's fine."""
    now = state(w)
    rank = {"ok": 0, "low": 1, "paused": 2}
    if rank[now] > rank.get(w.alert_state, 0):
        _queue(db, Alert(w.tenant_id, now))
        w.alert_sent_at = utcnow()
        w.alert_state = now
    elif rank[now] < rank.get(w.alert_state, 0):
        w.alert_state = now  # better now: the next drop warns again


def take_alerts(db: Session) -> list[Alert]:
    alerts: list[Alert] = db.info.pop(ALERTS_KEY, [])
    return alerts


# ---------------------------------------------------------------- the ledger


def _entry(db: Session, w: Wallet, kind: str, amount: Decimal, **kw: Any) -> WalletEntry:
    w.balance = cents(w.balance) + cents(amount)
    e = WalletEntry(tenant_id=w.tenant_id, kind=kind, currency=w.currency, amount=cents(amount),
                    balance_after=cents(w.balance), created_at=utcnow(), **kw)  # fmt: skip
    db.add(e)
    return e


def lock(db: Session, tenant_ids: list[uuid.UUID]) -> dict[uuid.UUID, Wallet]:
    """Lock these wallets for the rest of the transaction, always in the same order."""
    if not tenant_ids:
        return {}
    rows = db.scalars(
        select(Wallet).where(Wallet.tenant_id.in_(tenant_ids))
        .order_by(Wallet.tenant_id).with_for_update().execution_options(populate_existing=True)
    )  # fmt: skip
    return {w.tenant_id: w for w in rows}


def top_up(db: Session, tenant_id: uuid.UUID, amount: Decimal, *, by: str,
           reference: str | None = None, note: str | None = None) -> WalletEntry:  # fmt: skip
    """Money received from the account: add it to the wallet."""
    amount = cents(amount)
    if amount <= 0:
        raise WalletError("A top-up must be more than zero.")
    ensure(db, tenant_id, by)
    w = lock(db, [tenant_id])[tenant_id]
    e = _entry(db, w, "top_up", amount, reference=reference, note=note, created_by=by,
               description="Top-up")  # fmt: skip
    w.last_top_up_at = e.created_at
    w.updated_by = by
    if available(w) > 0:
        w.paused_since, w.refused_sales = None, 0
    review(db, w)
    _queue(db, Alert(tenant_id, "topped_up", amount))
    db.flush()
    return e


def adjust(db: Session, tenant_id: uuid.UUID, amount: Decimal, *, by: str, reason: str
           ) -> WalletEntry:  # fmt: skip
    """A correction, in or out (a top-up entered twice, a goodwill credit ...)."""
    amount = cents(amount)
    if amount == 0:
        raise WalletError("A correction can't be zero.")
    if not reason.strip():
        raise WalletError("Say why the wallet is being corrected.")
    ensure(db, tenant_id, by)
    w = lock(db, [tenant_id])[tenant_id]
    e = _entry(db, w, "adjustment", amount, note=reason.strip(), created_by=by,
               description="Correction")  # fmt: skip
    w.updated_by = by
    if available(w) > 0 and amount > 0:
        w.paused_since, w.refused_sales = None, 0
    review(db, w)
    db.flush()
    return e


# ---------------------------------------------------------------- sales


@dataclass
class Bill:
    """What a wallet needs to know about a sale: a shop order or an MVNO bill."""

    id: str
    number: str
    seller_id: uuid.UUID
    name: str
    service: str = "esim"


def _bill(sale: StoreOrder | Bill) -> Bill:
    if isinstance(sale, Bill):
        return sale
    return Bill(sale.id, sale.number, sale.tenant_id, sale.plan_name)


@dataclass
class Charge:
    tenant_id: uuid.UUID
    amount: Decimal
    currency: str


def charges_for(db: Session, seller: Tenant, catalogue: PartnerCatalogue,
                bundle: CatalogueBundle, currency: str,
                countries: list[str] | None = None) -> list[Charge]:  # fmt: skip
    """What each wallet-billed account in the chain would be charged for this plan now.

    Raises Refused when a wallet-billed account's cost can't be worked out (no active rate card,
    a country it doesn't price, another currency): a sale that can't be charged isn't made."""
    accounts = finance.chain(db, seller)
    billed = [i for i, t in enumerate(accounts) if on_wallet(db, t.id)]
    if not billed:
        return []
    supplier_id = catalogue.supplier_id or cat.NO_SUPPLIER
    pays = finance.chain_pays(db, accounts, catalogue, bundle, currency, supplier_id,
                              countries=countries)  # fmt: skip
    out: list[Charge] = []
    for i in billed:
        t = accounts[i]
        card = pr.active_card(db, t.id)
        if pays[i] is None or card is None or card.currency != currency:
            raise Refused(t.id, f"The cost for {t.name} can't be worked out from its rate card.")
        out.append(Charge(t.id, cents(pays[i] or 0), currency))
    return out


def charged(settings_flag: bool, mode: str) -> bool:
    """Whether a payment in this mode goes through wallets."""
    return mode == "live" or settings_flag


def _release_stale(db: Session, tenant_id: uuid.UUID, w: Wallet) -> None:
    """Let go of holds whose payment has been open far too long."""
    cutoff = utcnow() - timedelta(minutes=HOLD_MINUTES)
    for h in db.scalars(select(WalletHold).where(
            WalletHold.tenant_id == tenant_id, WalletHold.status == "held",
            WalletHold.created_at < cutoff)):  # fmt: skip
        h.status, h.settled_at = "released", utcnow()
        w.reserved = max(ZERO, cents(w.reserved) - cents(h.amount))


def reserve(db: Session, charges: list[Charge]) -> dict[uuid.UUID, Wallet]:
    """Lock the wallets and check each has what the sale costs it. Raises Refused (after
    noting the refusal on the wallet) when one hasn't. The locks last until the transaction
    ends, so call `hold` in the same transaction."""
    if not charges:
        return {}
    for c in charges:
        ensure(db, c.tenant_id)
    wallets = lock(db, [c.tenant_id for c in charges])
    for c in charges:
        w = wallets[c.tenant_id]
        _release_stale(db, c.tenant_id, w)
        if w.currency != c.currency:
            raise Refused(c.tenant_id, f"The wallet is in {w.currency}, the sale in {c.currency}.")
        if available(w) < c.amount:
            raise Refused(c.tenant_id, "Not enough balance for this sale.", balance=True)
    return wallets


def note_refusal(db: Session, refused: Refused) -> None:
    """Count a sale turned away and warn (call after rolling back the sale)."""
    w = ensure(db, refused.tenant_id)
    now = utcnow()
    w.refused_sales += 1
    w.last_refused_at = now
    w.last_refusal_reason = refused.reason[:200]
    if refused.balance and w.paused_since is None:
        w.paused_since = now
    review(db, w)
    db.flush()


def hold(db: Session, wallets: dict[uuid.UUID, Wallet], charges: list[Charge],
         sale: StoreOrder | Bill) -> None:  # fmt: skip
    """Hold each charge for the order (after `reserve`)."""
    order = _bill(sale)
    for c in charges:
        w = wallets[c.tenant_id]
        w.reserved = cents(w.reserved) + c.amount
        db.add(WalletHold(order_id=order.id, tenant_id=c.tenant_id, amount=c.amount,
                          currency=c.currency, status="held", service=order.service,
                          created_at=utcnow()))  # fmt: skip
        review(db, w)
    db.flush()


def _holds(db: Session, order: StoreOrder | Bill, statuses: tuple[str, ...]) -> list[WalletHold]:
    return list(db.scalars(select(WalletHold).where(
        WalletHold.order_id == order.id, WalletHold.status.in_(statuses)
    ).order_by(WalletHold.tenant_id)))  # fmt: skip


def _sold(db: Session, w: Wallet, amount: Decimal, order: Bill) -> None:
    _entry(db, w, "sale", -cents(amount), order_id=order.id, order_number=order.number,
           seller_id=order.seller_id, description=order.name[:200],
           service=order.service)  # fmt: skip


def capture(db: Session, sale: StoreOrder | Bill) -> None:
    """The order was paid: each of its holds becomes a sale on the ledger."""
    order = _bill(sale)
    holds = _holds(db, order, ("held", "released"))
    if not holds:
        return
    wallets = lock(db, [h.tenant_id for h in holds])
    for h in holds:
        w = wallets.get(h.tenant_id)
        if w is None:
            continue
        if h.status == "held":
            w.reserved = max(ZERO, cents(w.reserved) - cents(h.amount))
        _sold(db, w, h.amount, order)
        h.status, h.settled_at = "captured", utcnow()
        review(db, w)
    db.flush()


def debit(db: Session, order: Bill, charges: list[Charge]) -> list[Charge]:
    """A paid bill that was never held (a renewal, roaming): take its cost now, whatever is left.
    Once per order and wallet. Returns the charges that couldn't be taken (another currency)."""
    for c in charges:
        ensure(db, c.tenant_id)
    wallets = lock(db, [c.tenant_id for c in charges])
    missed = []
    for c in charges:
        w = wallets[c.tenant_id]
        if w.currency != c.currency:
            missed.append(c)
            continue
        if c.amount <= 0 or db.get(WalletHold, (order.id, c.tenant_id)) is not None:
            continue
        now = utcnow()
        db.add(WalletHold(order_id=order.id, tenant_id=c.tenant_id, amount=c.amount,
                          currency=c.currency, status="captured", service=order.service,
                          created_at=now, settled_at=now))  # fmt: skip
        _sold(db, w, c.amount, order)
        review(db, w)
    db.flush()
    return missed


def release(db: Session, order: StoreOrder | Bill) -> None:
    """The payment failed or expired: let the holds go."""
    holds = _holds(db, order, ("held",))
    if not holds:
        return
    wallets = lock(db, [h.tenant_id for h in holds])
    for h in holds:
        w = wallets.get(h.tenant_id)
        if w is not None:
            w.reserved = max(ZERO, cents(w.reserved) - cents(h.amount))
            review(db, w)
        h.status, h.settled_at = "released", utcnow()
    db.flush()


def refund(db: Session, sale: StoreOrder | Bill) -> None:
    """The sale was refunded to the customer: pay its cost back to each wallet."""
    order = _bill(sale)
    holds = _holds(db, order, ("captured",))
    if not holds:
        return
    wallets = lock(db, [h.tenant_id for h in holds])
    for h in holds:
        w = wallets.get(h.tenant_id)
        if w is None:
            continue
        _entry(db, w, "refund", cents(h.amount), order_id=order.id, order_number=order.number,
               seller_id=order.seller_id, service=order.service,
               description=f"Refund: {order.name}"[:200])  # fmt: skip
        h.status, h.settled_at = "refunded", utcnow()
        if available(w) > 0:
            w.paused_since, w.refused_sales = None, 0
        review(db, w)
    db.flush()


# ---------------------------------------------------------------- what a shop can still sell


class Cover:
    """Which plans the prepaid wallets behind a shop can still pay for.

    Goes by the balance, not by what is free this minute: a plan mustn't vanish and come back
    while somebody is on the payment page (the checkout itself does count what is held)."""

    def __init__(self, db: Session, seller: Tenant) -> None:
        self.db = db
        self.accounts: dict[uuid.UUID, Decimal] = {}
        for t in finance.chain(db, seller):
            if on_wallet(db, t.id):
                w = db.get(Wallet, t.id)
                self.accounts[t.id] = cents(w.balance) if w is not None else ZERO
        self._tables: dict[tuple[uuid.UUID, str], dict[str, cat.CountryRate]] = {}

    @property
    def empty(self) -> bool:
        """Nothing left in one of the wallets: nothing can be sold."""
        return any(left <= 0 for left in self.accounts.values())

    def pays(self, costs: dict[uuid.UUID, Decimal]) -> bool:
        """Whether each wallet has what a sale costs its account."""
        return all(cents(costs[i]) <= left for i, left in self.accounts.items() if i in costs)

    def plan(self, c: PartnerCatalogue, b: CatalogueBundle, countries: list[str]) -> bool:
        """Whether a travel plan can be paid for. One that can't be priced stays: the checkout
        turns it away and tells the admins why."""
        costs = {}
        for tid in self.accounts:
            v = finance.plan_cost(self._table(tid, c.supplier_id or cat.NO_SUPPLIER), c, b,
                                  countries)  # fmt: skip
            if v is not None:
                costs[tid] = v
        return self.pays(costs)

    def _table(self, tenant_id: uuid.UUID, supplier_id: str) -> dict[str, cat.CountryRate]:
        key = (tenant_id, supplier_id)
        if key not in self._tables:
            card = pr.active_card(self.db, tenant_id)
            self._tables[key] = finance.card_table(card, supplier_id) if card else {}
        return self._tables[key]


def cover_for(db: Session, tenant_id: uuid.UUID, test_orders: bool = False, *,
              own_front: bool = False) -> Cover | None:  # fmt: skip
    """What the prepaid wallets behind an open shop can still pay for. None when no wallet is
    involved: also while the shop isn't open to customers yet (its previews show every plan) or
    takes test payments, which never touch wallets (unless `test_orders`, the setting, says so).
    `own_front`: the account sells on its own storefront (B2C API), with or without a shop here."""
    from app.services import payments

    sf, t = db.get(Storefront, tenant_id), db.get(Tenant, tenant_id)
    if t is None or (not own_front and (sf is None or not sf.enabled)):
        return None
    tg = payments.active_gateway(db, tenant_id)
    if not charged(test_orders, "test" if tg is not None and tg.mode == "test" else "live"):
        return None
    cover = Cover(db, t)
    return cover if cover.accounts else None


# ---------------------------------------------------------------- reading


def entries(db: Session, tenant_id: uuid.UUID, *, kind: str | None = None,
            service: str | None = None,
            before: int | None = None, start: datetime | None = None,
            end: datetime | None = None, limit: int = 50) -> list[WalletEntry]:  # fmt: skip
    q = select(WalletEntry).where(WalletEntry.tenant_id == tenant_id)
    if kind:
        q = q.where(WalletEntry.kind == kind)
    if service:
        q = q.where(WalletEntry.service == service)
    if before:
        q = q.where(WalletEntry.id < before)
    if start:
        q = q.where(WalletEntry.created_at >= start)
    if end:
        q = q.where(WalletEntry.created_at < end)
    return list(db.scalars(q.order_by(WalletEntry.id.desc()).limit(limit)))


def open_holds(db: Session, tenant_id: uuid.UUID) -> list[WalletHold]:
    return list(db.scalars(select(WalletHold).where(
        WalletHold.tenant_id == tenant_id, WalletHold.status == "held"
    ).order_by(WalletHold.created_at.desc()).limit(100)))  # fmt: skip


def totals(db: Session, tenant_id: uuid.UUID, since: datetime) -> dict[str, Decimal]:
    """Money in and out by kind since a moment (for the wallet's summary)."""
    out = {k: ZERO for k in ("top_up", "sale", "refund", "adjustment")}
    for e in db.scalars(select(WalletEntry).where(
            WalletEntry.tenant_id == tenant_id, WalletEntry.created_at >= since)):  # fmt: skip
        out[e.kind] = out.get(e.kind, ZERO) + cents(e.amount)
    return out


@dataclass
class Spent:
    """Sales less refunds of one service: how much, and how many sales."""

    amount: Decimal = ZERO
    count: int = 0


def spent(db: Session, tenant_id: uuid.UUID, since: datetime) -> dict[str, Spent]:
    """What sales took since a moment, by service."""
    out = {s: Spent() for s in SERVICES}
    for service, kind, amount, n in db.execute(
        select(WalletEntry.service, WalletEntry.kind, func.sum(WalletEntry.amount), func.count())
        .where(WalletEntry.tenant_id == tenant_id, WalletEntry.created_at >= since,
               WalletEntry.kind.in_(("sale", "refund")))
        .group_by(WalletEntry.service, WalletEntry.kind)
    ):  # fmt: skip
        row = out[service or "esim"]
        row.amount -= cents(amount)
        row.count += n if kind == "sale" else 0
    return out


def platform_tenant(db: Session) -> Tenant | None:
    return db.scalar(select(Tenant).where(Tenant.type == TenantType.PLATFORM))


# ---------------------------------------------------------------- sending the warnings


def fmt(v: Decimal | None, currency: str) -> str:
    return "—" if v is None else f"{cents(v):,.2f} {currency}"


def _people(db: Session, tenant_id: uuid.UUID, permission: str,
            billing: bool) -> list[tuple[str, str]]:  # fmt: skip
    from app.services import mail

    out: dict[str, str] = {}
    p = db.get(TenantProfile, tenant_id)
    t = db.get(Tenant, tenant_id)
    if billing and p is not None and p.billing_email:
        out[p.billing_email.lower()] = t.name if t else p.billing_email
    for email, name in mail.tenant_recipients(db, tenant_id, permission):
        out.setdefault(email.lower(), name)
    return list(out.items())


def send_alerts(db: Session, send: Any) -> int:
    """Email the queued warnings. `send` is Mailer.send (tenant_id, key, recipients, values).
    Returns how many emails will go out."""
    sent = 0
    for a in take_alerts(db):
        w = db.get(Wallet, a.tenant_id)
        t = db.get(Tenant, a.tenant_id)
        if w is None or t is None:
            continue
        values = {
            "available": fmt(available(w), w.currency), "balance": fmt(w.balance, w.currency),
            "threshold": fmt(w.low_balance_threshold, w.currency),
        }  # fmt: skip
        try:
            if a.state in ("low", "paused"):
                key = "wallet_low" if a.state == "low" else "wallet_paused"
                sent += bool(send(t.id, key, _people(db, t.id, "wallet.view", True), values))
                parent = holder(db, t.id)
                if parent is not None:
                    sent += bool(send(parent.id, f"{key}_below",
                                      _people(db, parent.id, "wallet.manage", False),
                                      {**values, "partner_name": t.name}))  # fmt: skip
            elif a.state == "topped_up":
                last = db.scalar(select(WalletEntry).where(
                    WalletEntry.tenant_id == t.id, WalletEntry.kind == "top_up"
                ).order_by(WalletEntry.id.desc()).limit(1))  # fmt: skip
                sent += bool(
                    send(
                        t.id,
                        "wallet_topped_up",
                        _people(db, t.id, "wallet.view", True),
                        {
                            **values,
                            "amount": fmt(a.amount, w.currency),
                            "reference": (last.reference if last else None) or "—",
                        },
                    )
                )
        except Exception:  # a warning that can't be sent never undoes the money
            log.exception("Could not send the wallet email for %s", t.id)
    return sent
