"""Partner invoices: what an account bills a partner below it for a month.

An invoice is worked out from the partner's rate card in force when each thing happened (the
plans' data / voice / SMS at the card's rates) and the card's fixed charges (eSIM and pSIM
activation, pSIM delivery, plan charge, monthly recharge charge, network fees). It covers what
the partner and every account below it sold, since the partner answers for its whole network.

A draft can be worked out again at any time. Issuing freezes it (lines and totals are kept as
issued); it can then be marked paid, or voided (and a new one made for the same month).

Usage basis (migration 0071, services/invoicing.py): the invoice adds up the rated charges
(models/billing.py) where the partner is the payer and the account above is the payee, one line
per charge, place and rate (partner_invoice_lines, with the rate card version), plus tax. Life
cycle: draft -> generated -> approved -> issued -> partially_paid / paid, overdue once the due
date passes with money owed, cancelled (its charges are freed for a new invoice). Payments are
recorded in invoice_payments. The same table holds what the platform owes a supplier
(issuer_supplier_id set; tenant_id and partner_id are then the platform).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Date, ForeignKey, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin
from app.models.supplier import SupplierId, new_id

INVOICE_STATUSES = (
    "draft", "generated", "approved", "issued", "partially_paid", "paid", "overdue", "cancelled",
)  # fmt: skip
OPEN_STATUSES = ("issued", "partially_paid", "overdue")  # money can still be paid
BASES = ("usage", "allowance")
Money = Numeric(14, 4)


class PartnerInvoice(TimestampMixin, Base):
    __tablename__ = "partner_invoices"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The account billing (the partner's parent, the platform for partners straight below it).
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The partner billed.
    partner_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    number: Mapped[str | None] = mapped_column(String(30), nullable=True)  # set when issued
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)  # last day, inclusive
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft", index=True)
    # usage (rated charges) or allowance (plans x card rates, invoices made before 0071)
    basis: Mapped[str] = mapped_column(String(10), nullable=False, default="usage")
    # Set on what the platform owes a supplier (supplier -> platform).
    issuer_supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    tax_pct: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, default=Decimal(0))
    subtotal: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    tax_total: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    adjustment_total: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    paid_total: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    missing_rates: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    generated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    approved_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Approved with rates missing: why (audited).
    accepted_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # [{kind, label, supplier_id, supply_type, quantity, amount, cost}] and the items behind
    # them [{kind, at, service_id, iccid, plan, account, amount, cost}].
    lines: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    warnings: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    total: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    cost_total: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    due_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    issued_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    issued_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)


class PartnerInvoiceLine(Base):
    """One line of a usage-basis invoice: a charge kind at one place and rate."""

    __tablename__ = "partner_invoice_lines"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    invoice_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_invoices.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="usage")
    supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    unit: Mapped[str] = mapped_column(String(8), nullable=False)
    unit_rate: Mapped[Decimal | None] = mapped_column(Numeric(16, 8), nullable=True)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False, default=Decimal(0))
    cost: Mapped[Decimal | None] = mapped_column(Money, nullable=True)  # the issuer's own cost
    rate_card_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    rate_card_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)
    records: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    missing: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class InvoicePayment(TimestampMixin, Base):
    """Money received against an invoice (part or all of it)."""

    __tablename__ = "invoice_payments"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    invoice_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_invoices.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    paid_on: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    method: Mapped[str | None] = mapped_column(String(30), nullable=True)
    reference: Mapped[str | None] = mapped_column(String(120), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    recorded_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
