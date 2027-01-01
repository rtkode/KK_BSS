"""Promotional eSIMs: eSIMs a partner gives to a brand as QR coupons
(app/services/promo_esims.py)."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, ForeignKey, Index, Integer, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id


class PromoEsimBatch(Base):
    """One issue: a number of eSIMs, all with the same plan, given to one brand until a day."""

    __tablename__ = "promo_esim_batches"
    __table_args__ = (UniqueConstraint("tenant_id", "number", name="uq_promo_esim_batch_number"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    number: Mapped[str] = mapped_column(String(20), nullable=False)  # PROMO-0001
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    brand_name: Mapped[str] = mapped_column(String(120), nullable=False)
    brand_contact: Mapped[str | None] = mapped_column(String(120), nullable=True)
    brand_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # The plan on every eSIM of the issue. Its name, price and cost are copied as they were.
    catalogue_id: Mapped[str] = mapped_column(SupplierId, nullable=False)
    bundle_id: Mapped[str] = mapped_column(SupplierId, nullable=False, index=True)
    area: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    plan_name: Mapped[str] = mapped_column(String(200), nullable=False)
    data_label: Mapped[str | None] = mapped_column(String(40), nullable=True)
    validity_days: Mapped[int] = mapped_column(Integer, nullable=False)
    price: Mapped[Decimal | None] = mapped_column(Numeric(14, 4), nullable=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # What one activation costs the account at its rate card when issued (plan, then eSIM charges).
    plan_cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 6), nullable=True)
    fees: Mapped[Decimal] = mapped_column(Numeric(14, 6), nullable=False, default=0)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    issued_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    issued_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Unused eSIMs can be taken back from here on, and their QR codes stop working.
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    # The voucher design it was last printed with (no foreign key: designs can be removed).
    design_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)


class PromoEsim(Base):
    """One eSIM of an issue. `status` is issued, activated or returned; an issued one past the
    issue's end is shown as expired, and one whose code was shown to someone as opened."""

    __tablename__ = "promo_esims"
    __table_args__ = (
        Index("ix_promo_esims_batch_status", "batch_id", "status"),
        Index("ix_promo_esims_tenant_status", "tenant_id", "status"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    batch_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("promo_esim_batches.id", ondelete="CASCADE"), nullable=False
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    # No foreign key: an issue's history stays when stock is removed.
    sim_id: Mapped[str] = mapped_column(SupplierId, nullable=False, index=True)
    iccid: Mapped[str] = mapped_column(String(22), nullable=False)
    # The address in the QR code: /store-api/v1/claim/<token>.
    token: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="issued")
    opened_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_how: Mapped[str | None] = mapped_column(String(12), nullable=True)
    returned_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    returned_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    service_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    order_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    # What the activation cost the account: the plan, and the eSIM charges on its rate card.
    plan_cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 6), nullable=True)
    fees: Mapped[Decimal | None] = mapped_column(Numeric(14, 6), nullable=True)


class PromoVoucherDesign(Base):
    """How a partner's printed QR vouchers look: size, bleed, background and every element at its
    place in millimetres (VoucherLayout in app/modules/promo_esims/designs.py)."""

    __tablename__ = "promo_voucher_designs"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    layout: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, nullable=False, default=utcnow, onupdate=utcnow
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
