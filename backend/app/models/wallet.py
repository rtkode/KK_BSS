"""Prepaid wallets: an account that pays the account above it in advance, sale by sale.

An account is on wallet billing when its partner profile says so (`TenantProfile.billing_model
== "wallet"`). Its **wallet** is held with the account straight above it (the platform for a
partner, the partner for its sub-partners and resellers), which tops it up after receiving the
money. Every live sale through the account (in its own shop or further down its branch) takes
what the account pays for the plan at its active rate card, so the balance always shows what is
left of the money paid in.

Money moves only through the **ledger** (`WalletEntry`): top-ups, sales, refunds of sales, and
corrections. Each entry keeps the balance after it, so the ledger reads like a bank statement.

While a customer is on the payment page, the sale's cost is **held** (`WalletHold`): it counts
against what is available, so two customers can never spend the same money, but the balance only
goes down when the payment succeeds. A payment that fails or expires lets the hold go.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import BigInteger, ForeignKey, Index, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow

ENTRY_KINDS = ("top_up", "sale", "refund", "adjustment")
# ok, low (below the alert level), paused (nothing left for the next sale: sales are turned away)
STATES = ("ok", "low", "paused")
# What a sale was for: a travel eSIM plan, or an MVNO (monthly mobile) bill.
SERVICES = ("esim", "mvno")


class Wallet(TimestampMixin, Base):
    __tablename__ = "wallets"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    balance: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0)
    # Held for customers on the payment page right now (see WalletHold).
    reserved: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0)
    # An email and a notice go out when what is available drops below this (None: no warning,
    # only when sales stop).
    low_balance_threshold: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    # The last state the account was told about, so each warning goes out once.
    alert_state: Mapped[str] = mapped_column(String(10), nullable=False, default="ok")
    alert_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Sales turned away for want of balance since it last ran out (reset by a top-up).
    paused_since: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    refused_sales: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_refused_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Why the last sale was turned away (for the admins only, never the customer).
    last_refusal_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    last_top_up_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class WalletEntry(Base):
    """One line of the ledger. Amounts are signed: money in is positive, money out negative."""

    __tablename__ = "wallet_entries"
    __table_args__ = (Index("ix_wallet_entries_tenant_created", "tenant_id", "id"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    kind: Mapped[str] = mapped_column(String(12), nullable=False)  # see ENTRY_KINDS
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    balance_after: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    # For a sale or its refund: what was sold (see SERVICES), the shop order (or MVNO bill), its
    # number, and the shop that sold it.
    service: Mapped[str | None] = mapped_column(String(8), nullable=True)
    order_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    order_number: Mapped[str | None] = mapped_column(String(24), nullable=True)
    seller_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # For a top-up: the payment's reference (bank transfer, receipt number ...).
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class WalletHold(Base):
    """A sale's cost held while the customer pays.

    held -> captured (paid: the ledger has the sale) -> refunded (the sale was refunded)
    held -> released (the payment failed or expired, or it took too long; a payment that still
    comes through later is charged then)."""

    __tablename__ = "wallet_holds"

    # The shop order, or the MVNO bill.
    order_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    service: Mapped[str] = mapped_column(String(8), nullable=False, default="esim")
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="held", index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    settled_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
