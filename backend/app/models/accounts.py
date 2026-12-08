"""Accounts > Transactions: money an account books by hand, outside the shop's sales.

A partner sells plans at its catalogue prices and pays the account above at its rate card; the
financial reports work that out from the orders. Everything else that moves its profit is booked
here: an **expense** (promotion, printed brochures, staff, rent ...) or extra **income** (a
corporate client paying for a customised plan, consulting, anything that does not go through the
shop). The profit and loss report counts these below the gross profit, so the net profit is right.

Each transaction belongs to one account's books (`tenant_id`). It is booked by that account, or
for it by an account above (`entered_by_tenant_id`), and only ever counts in that account's own
reports. Categories keep them in groups: the shared ones every account gets (`tenant_id` None,
kept by the platform) and an account's own.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import Boolean, Date, ForeignKey, Index, Integer, Numeric, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDBin

KINDS = ("expense", "income")  # expense: debit (money out); income: credit (money in)


class TransactionCategory(TimestampMixin, Base):
    __tablename__ = "transaction_categories"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    # None: shared by every account (kept by the platform); else the account's own category.
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # see KINDS
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    # Hidden categories stay on the transactions booked under them but can't be picked any more.
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class AccountTransaction(TimestampMixin, Base):
    """One expense or income. The amount is always positive; `kind` says which way it went."""

    __tablename__ = "account_transactions"
    __table_args__ = (Index("ix_account_transactions_tenant_booked", "tenant_id", "booked_on"),)

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # see KINDS
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("transaction_categories.id", ondelete="SET NULL"), nullable=True,
        index=True,
    )  # fmt: skip
    booked_on: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    # Who was paid, or who paid (a supplier, a printer, the corporate client ...).
    counterparty: Mapped[str | None] = mapped_column(String(120), nullable=True)
    # The invoice or receipt number.
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    note: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # The account whose user booked it: the account itself, or one above it.
    entered_by_tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    category: Mapped[TransactionCategory | None] = relationship(lazy="joined")


__all__ = ["KINDS", "AccountTransaction", "TransactionCategory"]
