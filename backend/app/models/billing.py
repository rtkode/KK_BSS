"""Usage-based billing: every billable event priced once per commercial relationship.

A usage record (a supplier CDR line) or a fixed-charge event (eSIM activation, plan charge,
monthly recharge charge, ...) on a plan sold by account S is billed up S's chain:

    S -> parent(S) -> ... -> partner under the platform -> platform -> supplier

Each step is one row here, at the rate card of that relationship in force when the event
happened: the card the parent gave the payer (partner levels), or the supplier's own rate card
and charge policy (level 0, the platform paying the supplier). `level` counts from the supplier:
0 = platform -> supplier, 1 = the partner straight under the platform -> platform, and so on, so
the seller's own row has the highest level. Retail prices never come in: no account is billed for
its own sale, and the same usage is never counted twice on the way up (each relationship has
exactly one row per event).

Rows are never edited once on an invoice. `idempotency_key` (unique) makes rating safe to run
again: "u:<usage id>:<level>", "a:<kind>:<sim or plan>:<level>", "m:<sim>:<YYYY-MM>:<level>",
"adj:<row id>". A corrected usage record voids its rows not yet invoiced; rows already invoiced
get an adjustment row (minus the amount) in the current period instead.

Partitioned by month of occurred_at like usage_records (migration 0070), so no foreign keys.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Date, Index, Integer, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

SOURCES = ("usage", "activation", "fixed", "adjustment")
# rated: priced; missing_rate: no rate on the card for it (blocks approving the invoice);
# void: replaced by a corrected usage record before it reached an invoice.
STATUSES = ("rated", "missing_rate", "void")
USAGE_KINDS = ("data", "voice", "sms")
UNITS = {"data": "MB", "voice": "min", "sms": "sms"}  # fixed charges: "each"


class RatedCharge(Base):
    __tablename__ = "rated_charges"
    __table_args__ = (
        UniqueConstraint("idempotency_key", "occurred_at", name="uq_rated_charges_key"),
        Index("ix_rated_charges_payer", "payer_id", "period"),
        Index("ix_rated_charges_payee", "payee_id", "period"),
        Index("ix_rated_charges_supplier", "payee_supplier_id", "period"),
        Index("ix_rated_charges_usage", "usage_id"),
        Index("ix_rated_charges_invoice", "invoice_id"),
        Index("ix_rated_charges_service", "customer_service_id"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    occurred_at: Mapped[datetime] = mapped_column(UTCDateTime, primary_key=True)  # UTC
    period: Mapped[str] = mapped_column(String(7), nullable=False)  # YYYY-MM of occurred_at
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    # data / voice / sms, or a fixed charge (models.supplier_rate.CHARGES)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    usage_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    customer_service_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    sim_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    iccid: Mapped[str | None] = mapped_column(String(22), nullable=True)
    supplier_id: Mapped[str] = mapped_column(SupplierId, nullable=False)
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel")
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # The account that sold the plan (None: usage on a SIM nobody could be matched to).
    seller_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    level: Mapped[int] = mapped_column(Integer, nullable=False)
    payer_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False)
    payee_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)  # an account
    payee_supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)  # level 0
    quantity: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    unit: Mapped[str] = mapped_column(String(8), nullable=False)
    unit_rate: Mapped[Decimal | None] = mapped_column(Numeric(16, 8), nullable=True)
    amount: Mapped[Decimal | None] = mapped_column(Numeric(16, 6), nullable=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    # partner_rate_cards.id (partner levels) or supplier_rate_cards.id / policy id (level 0)
    rate_card_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    rate_card_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="rated")
    invoice_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    adjusts_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(160), nullable=False)
    note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


# Ledger (migration 0072, services/ledger.py): each account's own books with every account and
# supplier it deals with. debit = more owed to the book's owner (or less owed by it), credit =
# the other way round, so sum(debit - credit) per counterparty > 0 means they owe the owner.
LEDGER_KINDS = (
    "invoice_out",  # an invoice the owner issued (receivable)
    "invoice_in",  # an invoice the owner was sent (payable)
    "invoice_cancelled",  # reverses one of the two above
    "payment_in",  # money received against an invoice the owner issued
    "payment_out",  # money paid against an invoice the owner was sent
    "retail_collected",  # retail money one account collected for another's sale (prepaid)
)


class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        UniqueConstraint("tenant_id", "idempotency_key", name="uq_ledger_key"),
        Index("ix_ledger_books", "tenant_id", "entry_on"),
        Index("ix_ledger_party", "tenant_id", "counterparty_id"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False)  # whose books
    entry_on: Mapped[date] = mapped_column(Date, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    counterparty_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    counterparty_supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    invoice_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    payment_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    order_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    debit: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False, default=Decimal(0))
    credit: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False, default=Decimal(0))
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    memo: Mapped[str | None] = mapped_column(String(200), nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(120), nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
