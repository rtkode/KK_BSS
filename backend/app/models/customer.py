"""Customers: the people who buy from a partner's shop, what the shop asks them, and their eSIMs.

**Customer data settings** (`CustomerDataSettings`) are the base a partner sets for selling a
service, from a telecom point of view: which details the shop asks for (title, names, phone,
date of birth, address ...), each one required, optional or not asked, separately for data-only
plans and full-service plans (data, voice and SMS, which usually need more); where customers may
buy from (the visitor's location and/or the address country); and whether an identity check
(KYC) is needed before the eSIM is issued, for data plans, full-service plans or both. An account
without its own settings uses the nearest account above it that has them, else the defaults.

A **customer** (`Customer`) is one person in one account's shop, known by email. The details
come from checkout; identity document numbers are encrypted at rest and only the last four
characters are kept in clear.

A **customer service** (`CustomerService`) is one plan a customer holds: the eSIM (SIM card)
issued for it, the plan as sold (data, voice, SMS, validity), its life (waiting for the ID check,
waiting for stock, ready to install, active, expired ...) and usage once a supplier feed reports
it. It is built for plans sold once today, and for recurring plans later: `billing_type`,
`billing_period`, `renews_at`, `cycle` and `parent_id` (the service it renews or tops up) hold
what a subscription needs, so billing can be added without reshaping the data.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# Details a shop can ask for. Email is always asked (the eSIM is sent there).
CUSTOMER_FIELDS = (
    "title", "first_name", "last_name", "phone", "date_of_birth", "nationality",
    "address_line1", "address_line2", "city", "state", "postcode", "country",
)  # fmt: skip
FIELD_MODES = ("required", "optional", "hidden")
SERVICES = ("data", "full")
KYC_DOCUMENTS = ("passport", "national_id", "driving_licence", "residence_permit")
KYC_STATUSES = ("none", "submitted", "approved", "rejected")
# pending_kyc   paid, waiting for the identity check before the eSIM is issued
# awaiting_stock paid, no matching eSIM in stock yet (issued as soon as someone retries)
# ready         eSIM issued and emailed, not switched on yet
# active        in use; validity runs from activated_at
# expired       validity ended (or data used up)
# suspended     paused by the account
# cancelled     stopped for good (refund, KYC rejected, by hand)
SERVICE_STATUSES = (
    "pending_kyc", "awaiting_stock", "ready", "active", "expired", "suspended", "cancelled",
)  # fmt: skip
BILLING_TYPES = ("one_time", "recurring")
BILLING_PERIODS = ("month",)


class CustomerDataSettings(Base):
    __tablename__ = "customer_data_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # {field: {"data": mode, "full": mode}}, mode one of FIELD_MODES.
    fields: Mapped[dict[str, dict[str, str]]] = mapped_column(JSON, nullable=False, default=dict)
    titles: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # ISO2 codes customers may buy from; empty means everywhere.
    allowed_countries: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Check where the visitor is (by their internet address) and/or the country of the address
    # they type. With neither on, allowed_countries does nothing.
    check_location: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    check_address: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # When the visitor's location can't be told: allow or block.
    unknown_location: Mapped[str] = mapped_column(String(5), nullable=False, default="allow")
    blocked_message: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Identity check before the eSIM is issued, per kind of plan.
    kyc_data: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    kyc_full: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    kyc_documents: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # True: hold the eSIM until someone approves the check. False: issue it, review later.
    kyc_hold: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    require_terms: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    terms_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    ask_marketing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Emails to the customer: the how-to-use guide after the eSIM (the order and eSIM emails
    # always go; their wording and on/off switch are in Settings > Email > Messages).
    send_how_to: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class Customer(TimestampMixin, Base):
    __tablename__ = "customers"
    __table_args__ = (UniqueConstraint("tenant_id", "email"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The account whose shop the customer bought from.
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    title: Mapped[str | None] = mapped_column(String(20), nullable=True)
    first_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    last_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    date_of_birth: Mapped[date | None] = mapped_column(Date, nullable=True)
    nationality: Mapped[str | None] = mapped_column(String(2), nullable=True)
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    state: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True, index=True)
    # active, blocked (can't buy again)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="active")
    kyc_status: Mapped[str] = mapped_column(String(10), nullable=False, default="none",
                                            index=True)  # fmt: skip
    kyc_document_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    kyc_document_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    kyc_document_expiry: Mapped[date | None] = mapped_column(Date, nullable=True)
    kyc_document_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    kyc_document_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    kyc_submitted_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    kyc_reviewed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    kyc_reviewed_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    kyc_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    marketing_opt_in: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    terms_accepted_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Where the customer last bought from: internet address and the country it maps to.
    last_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    last_ip_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    first_order_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_order_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Signed in to the shop's customer area (email + one-time code).
    last_login_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Answers to fields a later version adds, so nothing a shop asked is lost.
    extra: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    services: Mapped[list[CustomerService]] = relationship(
        back_populates="customer", cascade="all, delete-orphan", lazy="selectin",
        order_by="CustomerService.created_at.desc()",
    )  # fmt: skip

    @property
    def full_name(self) -> str:
        return " ".join(x for x in (self.first_name, self.last_name) if x) or self.email


class CustomerService(TimestampMixin, Base):
    __tablename__ = "customer_services"
    __table_args__ = (Index("ix_customer_services_iccid_addon", "iccid", "supplier_addon_id"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    order_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("store_orders.id", ondelete="SET NULL"), nullable=True,
        unique=True,
    )  # fmt: skip
    sim_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("sim_cards.id", ondelete="SET NULL"), nullable=True, index=True
    )
    iccid: Mapped[str | None] = mapped_column(String(22), nullable=True, index=True)
    msisdn: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # The plan as sold (copied, in case the catalogue changes).
    catalogue_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    bundle_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    supplier_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    plan_name: Mapped[str] = mapped_column(String(200), nullable=False)
    service: Mapped[str] = mapped_column(String(4), nullable=False, default="data")
    data_mb: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    # Unlimited data: no cap, data_mb is None.
    data_unlimited: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    voice_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sms_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    validity_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    countries: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(15), nullable=False, default="pending_kyc",
                                        index=True)  # fmt: skip
    status_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Billing: one-time today; recurring (subscriptions) is designed in for later.
    billing_type: Mapped[str] = mapped_column(String(10), nullable=False, default="one_time")
    billing_period: Mapped[str | None] = mapped_column(String(10), nullable=True)
    auto_renew: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    renews_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
    cycle: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    parent_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customer_services.id", ondelete="SET NULL"), nullable=True
    )
    issued_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The id the supplier gave this plan when it was put on the SIM (ActiveAddonID in its
    # CDRs): ICCID + this is unique, and links usage records to the plan.
    supplier_addon_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # The commercial chain when the plan was sold: the selling account first, then every account
    # above it up to (not including) the platform, as id strings. Usage on the plan is billed
    # along this chain, so moving a partner later never changes who paid whom (services/rating).
    chain: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    # Usage, once a supplier's usage feed reports it.
    data_used_mb: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    voice_used_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sms_used: Mapped[int | None] = mapped_column(Integer, nullable=True)
    usage_updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Emails sent for this service.
    esim_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    how_to_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)

    customer: Mapped[Customer] = relationship(back_populates="services")


class CustomerLoginCode(Base):
    """A one-time code emailed to sign in to a shop's customer area (hash only, short-lived)."""

    __tablename__ = "customer_login_codes"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    code_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)

    __table_args__ = (Index("ix_customer_login_codes_lookup", "tenant_id", "email", "created_at"),)


class CustomerSession(Base):
    """A signed-in customer in one shop. The token is in the shop page only (sent as a Bearer
    header; shop pages can be sandboxed, so no cookies); only its SHA-256 is stored."""

    __tablename__ = "customer_sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(200), nullable=True)


class CustomerSim(Base):
    """Which customer owns an eSIM. The SIM is the primary key, so the database itself refuses
    a second owner for one ICCID, whatever runs at the same time. Renewals and top-ups of the
    same eSIM are more services for the same owner."""

    __tablename__ = "customer_sims"

    sim_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("sim_cards.id", ondelete="CASCADE"), primary_key=True
    )
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    iccid: Mapped[str] = mapped_column(String(22), nullable=False, unique=True)
    assigned_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
