"""Subscriber tokens: a shop's own prepaid currency for its customers.

A partner (any account with a shop) can switch tokens on (`TokenSettings`). It sets what **one
token is worth** in the shop's currency (1 token = 1.00 USD, or 0.10, or 2.50 ...), what the
token is called (Tokens, Coins, Credits ...) and its short symbol, the **top-up packs** it sells
(each with optional bonus tokens), whether customers may also type their own amount, and whether
plans can be **paid for with tokens**. Every plan price is then also shown in tokens: the price
divided by the token's value, rounded up to whole tokens or to two decimals.

Each signed-in customer of the shop has a **token wallet** (`CustomerWallet`). It is a different
thing from the prepaid wallets of partners (`app/models/wallet.py`): those hold money a partner
paid to the account above it; this holds tokens a customer bought from the shop.

Tokens move only through the wallet's **ledger** (`CustomerWalletEntry`), which keeps the balance
after each line: top-ups (bought at the token's value), bonus tokens that came with a pack,
purchases of plans, refunds of those purchases, and corrections by the shop's people.

A **top-up** (`TokenTopUp`) is one purchase of tokens at the shop's payment page (Stripe). The
tokens go into the wallet when the payment succeeds, never before. Top-ups are not plan sales:
the financial reports count a plan when it is bought, whether paid by card or with tokens, so the
money paid for tokens that are not spent yet is still owed to customers (shown on the Tokens
page as tokens outstanding).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, ForeignKey, Index, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# top_up   tokens bought at the shop's payment page
# bonus    free tokens that came with a top-up pack
# purchase a plan paid with tokens (negative)
# refund   a plan paid with tokens was refunded (tokens back)
# reversal a top-up was refunded at the payment provider (its tokens taken back)
# adjustment a correction by the shop's people, in or out, with a reason
ENTRY_KINDS = ("top_up", "bonus", "purchase", "refund", "reversal", "adjustment")
TOP_UP_STATUSES = ("pending", "paid", "failed", "expired", "refunded")
TOKENS = Numeric(14, 2)


class TokenSettings(Base):
    __tablename__ = "token_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # What customers see: "Tokens" and "TK", or "Coins" and "C" ...
    name: Mapped[str] = mapped_column(String(30), nullable=False, default="Tokens")
    symbol: Mapped[str] = mapped_column(String(6), nullable=False, default="TK")
    # The token's picture: one of the built-in icons (services/tokens.ICONS), or "image" for
    # the partner's own upload (icon_file, a media file name).
    icon: Mapped[str] = mapped_column(String(20), nullable=False, default="coin")
    icon_file: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # What one token is worth in `currency` (the shop's currency when it was set).
    value: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False, default=1)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    # Token prices are rounded up to this many decimals: 0 (whole tokens) or 2.
    decimals: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    # Plans can be bought with tokens (else tokens are shown only).
    pay_with_tokens: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Plan prices in the shop also show the price in tokens.
    show_prices: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Top-up packs: [{"tokens": 20, "bonus": 0}, {"tokens": 50, "bonus": 5}, ...]
    packs: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    # Customers may also type how many tokens they want, between these.
    custom_amount: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    min_top_up: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=5)
    max_top_up: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=500)
    # A wallet can't be topped up above this (None: no limit).
    max_balance: Mapped[Decimal | None] = mapped_column(TOKENS, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class CustomerWallet(TimestampMixin, Base):
    __tablename__ = "customer_wallets"

    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), primary_key=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    balance: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=0)
    # Lifetime totals, for the customer's page and the reports.
    topped_up: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=0)
    spent: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=0)
    # A frozen wallet can't be spent or topped up (fraud, a dispute ...).
    frozen: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    last_activity_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class CustomerWalletEntry(Base):
    """One line of a customer's token ledger. Tokens are signed: in positive, out negative."""

    __tablename__ = "customer_wallet_entries"
    __table_args__ = (
        Index("ix_customer_wallet_entries_customer", "customer_id", "id"),
        Index("ix_customer_wallet_entries_tenant_created", "tenant_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)  # see ENTRY_KINDS
    tokens: Mapped[Decimal] = mapped_column(TOKENS, nullable=False)
    balance_after: Mapped[Decimal] = mapped_column(TOKENS, nullable=False)
    # The money behind the line, when there is some: paid for a top-up, the plan's price for a
    # purchase, at the token value of the moment.
    amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    token_value: Mapped[Decimal | None] = mapped_column(Numeric(12, 4), nullable=True)
    mode: Mapped[str] = mapped_column(String(4), nullable=False, default="live")  # live, test
    order_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    top_up_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    reference: Mapped[str | None] = mapped_column(String(24), nullable=True)  # order/top-up no.
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # A correction's reason (for the shop's people; the customer sees the description).
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class TokenTopUp(TimestampMixin, Base):
    __tablename__ = "token_top_ups"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    number: Mapped[str] = mapped_column(String(24), nullable=False, unique=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="pending", index=True)
    tokens: Mapped[Decimal] = mapped_column(TOKENS, nullable=False)
    bonus: Mapped[Decimal] = mapped_column(TOKENS, nullable=False, default=0)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    token_value: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    gateway_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("tenant_payment_gateways.id", ondelete="SET NULL"), nullable=True
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    mode: Mapped[str] = mapped_column(String(4), nullable=False)
    provider_session_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    checkout_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
    failure_message: Mapped[str | None] = mapped_column(String(500), nullable=True)
