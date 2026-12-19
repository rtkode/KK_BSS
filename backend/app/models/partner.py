"""Partner profile: the business details behind a partner, sub-partner or reseller account.

An account (tenant) is the place in the network: parent, users, modules, branding. The profile
holds what a telecom needs to know to do business with it: where it operates from and which
markets it sells in, its currency, legal details, commercial terms and contacts, plus how far
its onboarding has got. A new partner is created in "onboarding" status, with nobody able to
sign in, until every step is done and someone above activates it.

Suppliers are assigned per partner (a child can only be given suppliers its parent has), and
SIM stock is allocated from those suppliers (sim_cards.partner_id).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Boolean, Date, ForeignKey, Integer, Numeric, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow

# What kind of business the partner is. Telecom wording; the account type (partner/reseller)
# says where it sits in the network, the segment says what it does.
SEGMENTS = (
    "mvno", "mvne", "wholesale", "distributor", "retail", "travel", "enterprise", "affiliate",
)  # fmt: skip
BILLING_MODELS = ("prepaid", "postpaid", "wallet")
# How the account above bills the partner: "usage" (the default) rates its customers' actual
# usage (CDRs) on the partner's rate card; "fixed" (packages) is kept for later and bills like
# usage for now.
BILLING_TYPES = ("usage", "fixed")
CONTACT_ROLES = ("commercial", "billing", "technical", "support", "escalation")


class TenantProfile(TimestampMixin, Base):
    __tablename__ = "tenant_profiles"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    code: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    legal_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    segment: Mapped[str] = mapped_column(String(20), nullable=False, default="retail")
    # Business types in three layers (services/business_types.py); segment follows them.
    business_types: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Screens the account above switched off for this account and everything below it.
    hidden_screens: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)

    # Where it operates from, and the markets (countries) it sells in.
    country_iso2: Mapped[str | None] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="RESTRICT"), nullable=True
    )
    markets: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    timezone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    language: Mapped[str | None] = mapped_column(String(10), nullable=True)

    registration_number: Mapped[str | None] = mapped_column(String(60), nullable=True)
    tax_id: Mapped[str | None] = mapped_column(String(60), nullable=True)
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    state: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postal_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    website: Mapped[str | None] = mapped_column(String(255), nullable=True)
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    support_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    support_phone: Mapped[str | None] = mapped_column(String(40), nullable=True)

    billing_model: Mapped[str] = mapped_column(String(20), nullable=False, default="prepaid")
    billing_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    credit_limit: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    payment_terms_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    commission_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    # Resellers: what they earn per activated SIM. percent (of the plan's price, commission_pct)
    # or fixed (commission_amount, in the account's currency). None: no commission.
    commission_type: Mapped[str | None] = mapped_column(String(10), nullable=True)
    commission_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 4), nullable=True)
    contract_start: Mapped[date | None] = mapped_column(Date, nullable=True)
    contract_end: Mapped[date | None] = mapped_column(Date, nullable=True)

    # [{role, name, job_title, email, phone}]
    contacts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    # The first admin: created (and emailed) when the partner is activated, not before.
    admin_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    admin_name: Mapped[str | None] = mapped_column(String(200), nullable=True)

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    setup_step: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)

    # The screen this account's people land on: "full" (menu on the left) or "simple" (big
    # module tiles, no menu). Set by the account above. Locked: nobody can switch it.
    home_view: Mapped[str] = mapped_column(
        String(10), nullable=False, default="full", server_default="full"
    )
    home_view_locked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("0")
    )
    # BILLING_TYPES: usage (default) or fixed (stored, not used for billing yet).
    billing_type: Mapped[str] = mapped_column(
        String(10), nullable=False, default="usage", server_default="usage"
    )


class TenantSupplier(Base):
    """A supplier a partner may sell (and receive SIM stock) from."""

    __tablename__ = "tenant_suppliers"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    supplier_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("suppliers.id", ondelete="CASCADE"), primary_key=True
    )
    # This partner's own reseller id at the supplier, when it differs from the one above it
    # (services/supplier_reseller.py). Empty = inherited; the supplier master is never changed.
    reseller_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
