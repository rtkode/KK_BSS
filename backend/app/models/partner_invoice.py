"""Partner invoices: what an account bills a partner below it for a month.

An invoice is worked out from the partner's rate card in force when each thing happened (the
plans' data / voice / SMS at the card's rates) and the card's fixed charges (eSIM and pSIM
activation, pSIM delivery, plan charge, monthly recharge charge, network fees). It covers what
the partner and every account below it sold, since the partner answers for its whole network.

A draft can be worked out again at any time. Issuing freezes it (lines and totals are kept as
issued); it can then be marked paid, or voided (and a new one made for the same month).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Date, ForeignKey, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin
from app.models.supplier import SupplierId, new_id

INVOICE_STATUSES = ("draft", "issued", "paid", "void")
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
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="draft", index=True)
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
