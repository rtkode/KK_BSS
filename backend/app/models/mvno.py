"""The MVNO market: monthly plans with a permanent number, sold as subscriptions.

A chain of its own, next to the travel eSIM one (which it never touches):

  supplier packages (`MvnoPackage`: data, voice and SMS a month at a cost per term) and what
  roaming costs per destination (`MvnoRoamingRate`)
    -> a partner's rate card (`MvnoRateCard` + `MvnoRateLine`), built by the account above it
    -> the partner's own plans (`MvnoCatalogue` + `MvnoPlan`) with its own margins
    -> its shop -> a customer's subscription (`MvnoSubscription`), billed each term
       (`MvnoCharge`), with roaming used on top (`MvnoUsageCharge`)

A subscription holds a permanent SIM (`MvnoSim`: ICCID, phone number, PIN and PUK codes, eSIM or
physical). That stock is separate from the travel eSIM stock (`sim_cards`). Numbers move in and
out with a `MvnoPortRequest`. `MvnoSettings` says when customers are reminded, told before a
payment, and how often a failed payment is tried again. `MvnoEvent` is each subscription's history.

Allowances (data, minutes, SMS) are per month, whatever the term.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Date,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# Months a customer can subscribe for at once.
MVNO_TERMS = (1, 3, 6, 12)
# percent or amount added to the cost, or "price": the selling price itself.
MARGIN_TYPES = ("percent", "amount", "price")
SIM_FORMS = ("esim", "psim")
MVNO_SIM_STATUSES = (
    "available", "assigned", "active", "suspended", "ported_out", "terminated",
)  # fmt: skip
CATALOGUE_STATUSES = ("draft", "live", "off")
# pending_payment  the first payment page is open
# pending_kyc      paid, waiting for the identity check
# awaiting_sim     paid, no SIM in stock yet
# shipping         a physical SIM is on its way; the first period starts when it is activated
# active           in use, paid until period_end
# past_due         the renewal wasn't paid; still working during the days of grace
# suspended        not paid after the days of grace; the number is kept
# ended            cancelled at the end of the paid period, or given up
# ported_out       the customer took the number to another operator
# cancelled        never paid
SUBSCRIPTION_STATUSES = (
    "pending_payment", "pending_kyc", "awaiting_sim", "shipping", "active", "past_due",
    "suspended", "ended", "ported_out", "cancelled",
)  # fmt: skip
SUBSCRIPTION_OPEN = (
    "pending_kyc", "awaiting_sim", "shipping", "active", "past_due", "suspended",
)  # fmt: skip
# final: roaming still to pay when the subscription ended.
CHARGE_KINDS = ("first", "renewal", "final")
CHARGE_STATUSES = ("open", "paid", "refunded", "void")
PORT_KINDS = ("in", "out")
PORT_STATUSES = ("requested", "submitted", "scheduled", "completed", "rejected", "cancelled")
PORT_OPEN = ("requested", "submitted", "scheduled")
PORT_SOURCES = ("portal", "customer_profile", "customer_care")

MONEY = Numeric(12, 2)
UNIT = Numeric(12, 4)


def _tenant_fk(**kw: Any) -> Any:
    return mapped_column(UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), **kw)


class MvnoPackage(Base, TimestampMixin):
    """What a supplier sells: an allowance a month, for a country or region, at a cost a term."""

    __tablename__ = "mvno_packages"
    __table_args__ = (UniqueConstraint("supplier_id", "code", name="uq_mvno_packages_code"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False
    )
    code: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # One country, or several with the region's name.
    countries: Mapped[list[str]] = mapped_column(JSON, nullable=False)
    region_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    data_mb: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data_unlimited: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    voice_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    voice_unlimited: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sms_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sms_unlimited: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # {"1": "4.00", "12": "44.00"}: the cost of the whole term; only the terms listed are sold.
    costs: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class MvnoRoamingRate(Base, TimestampMixin):
    """What a supplier charges for use abroad, on top of the plan. Null: not offered there."""

    __tablename__ = "mvno_roaming_rates"
    __table_args__ = (
        UniqueConstraint("supplier_id", "country_iso2", name="uq_mvno_roaming_rates_country"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False
    )
    country_iso2: Mapped[str] = mapped_column(String(2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    data_mb: Mapped[Decimal | None] = mapped_column(UNIT, nullable=True)
    call_out: Mapped[Decimal | None] = mapped_column(UNIT, nullable=True)
    call_in: Mapped[Decimal | None] = mapped_column(UNIT, nullable=True)
    sms: Mapped[Decimal | None] = mapped_column(UNIT, nullable=True)


class MvnoRateCard(Base, TimestampMixin):
    """What a partner pays for MVNO packages. Kept by the account above it, one per partner."""

    __tablename__ = "mvno_rate_cards"

    tenant_id: Mapped[uuid.UUID] = _tenant_fk(primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft")
    # Added to what roaming costs the account above.
    roaming_margin: Mapped[Decimal] = mapped_column(Numeric(7, 2), nullable=False, default=0)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class MvnoRateLine(Base):
    __tablename__ = "mvno_rate_lines"
    __table_args__ = (
        UniqueConstraint("tenant_id", "package_id", "term", name="uq_mvno_rate_lines_line"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = _tenant_fk(nullable=False)
    package_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_packages.id", ondelete="CASCADE"), nullable=False, index=True
    )
    term: Mapped[int] = mapped_column(Integer, nullable=False)
    # The cost to the account above when the price was set: a change since is flagged, never
    # passed on silently.
    cost: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    margin_type: Mapped[str] = mapped_column(String(10), nullable=False, default="percent")
    margin_value: Mapped[Decimal] = mapped_column(MONEY, nullable=False, default=0)
    price: Mapped[Decimal] = mapped_column(MONEY, nullable=False)


class MvnoCatalogue(Base, TimestampMixin):
    """An account's own MVNO shop shelf: one per account, its plans in `MvnoPlan`."""

    __tablename__ = "mvno_catalogues"

    tenant_id: Mapped[uuid.UUID] = _tenant_fk(primary_key=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft")
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    title: Mapped[str | None] = mapped_column(String(120), nullable=True)
    intro: Mapped[str | None] = mapped_column(String(400), nullable=True)
    roaming_margin: Mapped[Decimal] = mapped_column(Numeric(7, 2), nullable=False, default=0)
    show_roaming: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    allow_esim: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    allow_psim: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    allow_port_in: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class MvnoPlan(Base, TimestampMixin):
    __tablename__ = "mvno_plans"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = _tenant_fk(nullable=False, index=True)
    package_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_packages.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    tagline: Mapped[str | None] = mapped_column(String(160), nullable=True)
    popular: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # {"1": {"cost": "5.00", "type": "percent", "value": "40", "price": "7.00"}}
    prices: Mapped[dict[str, dict[str, str]]] = mapped_column(JSON, nullable=False)


class MvnoSim(Base, TimestampMixin):
    """A permanent SIM with its phone number. Never mixed with the travel eSIM stock."""

    __tablename__ = "mvno_sims"
    __table_args__ = (Index("ix_mvno_sims_pick", "supplier_id", "form", "status", "partner_id"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False
    )
    # The account whose stock it is; null: the platform's.
    partner_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="SET NULL"), nullable=True, index=True
    )
    iccid: Mapped[str] = mapped_column(String(22), nullable=False, unique=True)
    msisdn: Mapped[str | None] = mapped_column(String(20), nullable=True, unique=True)
    imsi: Mapped[str | None] = mapped_column(String(20), nullable=True)
    form: Mapped[str] = mapped_column(String(5), nullable=False, default="esim")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="available")
    # Encrypted JSON: pin1, puk1, pin2, puk2, activation_code.
    secrets_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    secret_fields: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    batch: Mapped[str | None] = mapped_column(String(80), nullable=True)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class MvnoSubscription(Base, TimestampMixin):
    __tablename__ = "mvno_subscriptions"
    __table_args__ = (
        Index("ix_mvno_subscriptions_due", "status", "period_end"),
        Index("ix_mvno_subscriptions_customer", "tenant_id", "customer_id"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    number: Mapped[str] = mapped_column(String(24), nullable=False, unique=True)
    # The customer's way to the subscription's page without signing in, right after paying.
    access_key: Mapped[str] = mapped_column(String(64), nullable=False)
    tenant_id: Mapped[uuid.UUID] = _tenant_fk(nullable=False)
    customer_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False
    )
    plan_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("mvno_plans.id", ondelete="SET NULL"), nullable=True
    )
    package_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("mvno_packages.id", ondelete="SET NULL"), nullable=True
    )
    supplier_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True
    )
    # The plan as sold: name, countries, data, voice and SMS.
    plan: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    term: Mapped[int] = mapped_column(Integer, nullable=False)
    price: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # What each account in the chain pays and gets for one term (see services/mvno.chain).
    chain: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    mode: Mapped[str] = mapped_column(String(4), nullable=False, default="live")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending_payment")
    form: Mapped[str] = mapped_column(String(5), nullable=False, default="esim")
    sim_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("mvno_sims.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Kept here too, so history stays readable after the SIM is gone.
    iccid: Mapped[str | None] = mapped_column(String(22), nullable=True, index=True)
    msisdn: Mapped[str | None] = mapped_column(String(20), nullable=True, index=True)
    delivery: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    tracking: Mapped[str | None] = mapped_column(String(120), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    period_start: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    period_end: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The day of the month the subscription renews on (31 stays 31 after a short month).
    anchor_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    end_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    cancel_at_end: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The customer agreed to be charged each term on their saved card.
    auto_debit: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    auto_debit_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    gateway_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    provider_customer: Mapped[str | None] = mapped_column(String(80), nullable=True)
    provider_method: Mapped[str | None] = mapped_column(String(80), nullable=True)
    method_mode: Mapped[str | None] = mapped_column(String(4), nullable=True)
    card_brand: Mapped[str | None] = mapped_column(String(30), nullable=True)
    card_last4: Mapped[str | None] = mapped_column(String(4), nullable=True)
    card_expires: Mapped[str | None] = mapped_column(String(7), nullable=True)
    setup_session: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Which messages went out for the period that ends at period_end: {"remind_7": "<iso>"}.
    marks: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)


class MvnoCharge(Base, TimestampMixin):
    """One bill of a subscription: a term, plus the roaming used before it."""

    __tablename__ = "mvno_charges"
    __table_args__ = (
        UniqueConstraint("subscription_id", "period_key", name="uq_mvno_charges_period"),
        Index("ix_mvno_charges_account", "tenant_id", "status", "paid_at"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    number: Mapped[str] = mapped_column(String(24), nullable=False, unique=True)
    subscription_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_subscriptions.id", ondelete="CASCADE"), nullable=False
    )
    tenant_id: Mapped[uuid.UUID] = _tenant_fk(nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False, default="renewal")
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open")
    # "first", or the end of the period it renews: one live bill per period.
    period_key: Mapped[str] = mapped_column(String(40), nullable=False)
    plan_amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    roaming_amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False, default=0)
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    mode: Mapped[str] = mapped_column(String(4), nullable=False, default="live")
    chain: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    # card (payment page), auto (saved card), manual (recorded by a person)
    method: Mapped[str | None] = mapped_column(String(10), nullable=True)
    gateway_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    session_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    checkout_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    session_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    payment_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    # Automatic payment tries: how many were refused, and when the next one is due.
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_try_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    failure: Mapped[str | None] = mapped_column(String(500), nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # When what the payment is for was done (the SIM given, the period moved on).
    handled_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    period_start: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    period_end: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    recorded_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class MvnoUsageCharge(Base):
    """Roaming used, priced from the roaming rates; goes on the next bill."""

    __tablename__ = "mvno_usage_charges"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    subscription_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_subscriptions.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    charge_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("mvno_charges.id", ondelete="SET NULL"), nullable=True, index=True
    )
    country_iso2: Mapped[str] = mapped_column(String(2), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # data_mb|call_out|call_in|sms
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(UNIT, nullable=False)
    amount: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # What the use costs each account in the chain, like MvnoSubscription.chain.
    chain: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    used_on: Mapped[date] = mapped_column(Date, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Made from supplier CDRs: more use is added to it until it is billed.
    from_cdr: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class MvnoUsage(Base):
    """One supplier CDR (usage_records.id) of a permanent SIM, and the subscription it is for."""

    __tablename__ = "mvno_usage"
    __table_args__ = (
        Index("ix_mvno_usage_subscription", "subscription_id", "used_at"),
        Index("ix_mvno_usage_waiting", "supplier_id", "roaming", "usage_charge_id"),
    )

    usage_id: Mapped[str] = mapped_column(SupplierId, primary_key=True)
    subscription_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_subscriptions.id", ondelete="CASCADE"), nullable=False
    )
    supplier_id: Mapped[str] = mapped_column(SupplierId, nullable=False)
    used_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)  # data_mb|call_out|call_in|sms
    quantity: Mapped[Decimal] = mapped_column(Numeric(16, 6), nullable=False)
    # Used outside the plan's countries: billed apart, not taken from the monthly allowance.
    roaming: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # The roaming line it was priced on (kept when that line is removed: it stays unbilled).
    usage_charge_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)


class MvnoPortRequest(Base, TimestampMixin):
    __tablename__ = "mvno_port_requests"
    __table_args__ = (Index("ix_mvno_port_requests_account", "tenant_id", "status"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = _tenant_fk(nullable=False)
    subscription_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_subscriptions.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    kind: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="requested")
    msisdn: Mapped[str] = mapped_column(String(20), nullable=False)
    # The operator the number comes from (in) or goes to (out).
    operator: Mapped[str | None] = mapped_column(String(80), nullable=True)
    account_number: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # In: the code the old operator gave. Out: the code we give the customer.
    code_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="portal")
    ticket_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    wanted_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    scheduled_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class MvnoSettings(Base):
    """When customers are reminded and charged. No row: the nearest account above, else defaults."""

    __tablename__ = "mvno_settings"

    tenant_id: Mapped[uuid.UUID] = _tenant_fk(primary_key=True)
    remind_days: Mapped[list[int]] = mapped_column(JSON, nullable=False)
    alert_days: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    retry_days: Mapped[list[int]] = mapped_column(JSON, nullable=False)
    grace_days: Mapped[int] = mapped_column(Integer, nullable=False, default=7)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class MvnoEvent(Base):
    __tablename__ = "mvno_events"
    __table_args__ = (Index("ix_mvno_events_subscription", "subscription_id", "at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    subscription_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("mvno_subscriptions.id", ondelete="CASCADE"), nullable=False
    )
    at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    kind: Mapped[str] = mapped_column(String(30), nullable=False)
    text: Mapped[str] = mapped_column(String(500), nullable=False)
    actor: Mapped[str] = mapped_column(String(254), nullable=False, default="system")
