"""Plans an account gives a reseller below it (app/services/reseller_stock.py)."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import JSON, Boolean, ForeignKey, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id


class ResellerPlan(Base):
    """One plan (a bundle of the giving account's catalogue, in one area) a reseller may sell.

    Its SIMs carry the plan (sim_cards.plan_bundle_id) once bound; the plan starts when the SIM
    is installed. The price is the catalogue's, read when the SIM is activated.
    """

    __tablename__ = "reseller_plans"
    __table_args__ = (UniqueConstraint("tenant_id", "bundle_id", "area", name="uq_reseller_plan"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The account whose catalogue the plan is from (the reseller's parent when given).
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    bundle_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogue_bundles.id", ondelete="CASCADE"), nullable=False
    )
    area: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class ResellerCommission(Base):
    """What a reseller earned on one activated SIM, owed by the account straight above it.

    A SIM sold by a reseller of a reseller gives one line to each reseller on the way up, each
    at its own commission (set by the account above it), so every reseller's net is what it
    earned less what it owes the resellers below it.
    """

    __tablename__ = "reseller_commissions"
    __table_args__ = (UniqueConstraint("reseller_id", "sim_id", name="uq_reseller_commission"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    reseller_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    payer_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sim_id: Mapped[str] = mapped_column(SupplierId, nullable=False, index=True)
    iccid: Mapped[str] = mapped_column(String(22), nullable=False)
    service_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    bundle_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    plan_name: Mapped[str] = mapped_column(String(200), nullable=False)
    price: Mapped[Decimal | None] = mapped_column(Numeric(14, 4), nullable=True)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # percent | fixed
    rate: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 4), nullable=False)
    earned_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="earned")  # | paid
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    paid_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class ResellerOffer(Base):
    """A bonus an account gives on its resellers' SIMs: extra data on the plan when the SIM is
    installed. Targets every reseller below the account or one of them, every plan or one,
    and every SIM or a list of ICCIDs. The biggest bonus that matches applies."""

    __tablename__ = "reseller_offers"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    reseller_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    bundle_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    area: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    iccids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    bonus_pct: Mapped[Decimal] = mapped_column(Numeric(7, 2), nullable=False)
    starts_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    ends_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class ResellerVoucherPrint(Base):
    """One run of printed vouchers (QR codes) for a reseller's SIMs: who, when, which SIMs.

    A SIM's first print sets sim_cards.printed_at; printing it again is a reprint, kept here
    so both the reseller and the accounts above can see every copy that went out.
    """

    __tablename__ = "reseller_voucher_prints"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    reseller_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The account whose user printed (the reseller itself or one above it).
    printed_by_tenant: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    printed_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    template: Mapped[str] = mapped_column(String(20), nullable=False)
    iccids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    count: Mapped[int] = mapped_column(nullable=False, default=0)
    reprints: Mapped[int] = mapped_column(nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
