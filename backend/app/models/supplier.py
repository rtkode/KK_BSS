"""Supplier master: the network providers whose eSIM / pSIM services the platform resells.

A supplier is set up step by step (company, contacts, services, coverage, API connections,
portals) and stays a draft until it is activated. The platform's own admins manage suppliers;
partners never see them.

Countries point at geo_countries by ISO2, like every other module. Secrets (API keys,
passwords, client secrets, webhook signing keys) are encrypted at rest and only ever sent back
masked; showing one in full needs its own permission and is written to the audit log.

Ids follow the previous system (tele2): a lowercase UUID as text, VARCHAR(36), e.g.
"3f2b9c1e-8d4a-4c6b-9e1f-2a7b5c9d0e14". A supplier imported from tele2 keeps its old id, so
records from both systems line up without a mapping table.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, Date, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, utcnow


def new_id() -> str:
    return str(uuid.uuid4())


SupplierId = String(36)

# What a supplier's SIMs are sold for (a supplier can be more than one):
#   travel  roaming hub / travel eSIMs: data plans abroad (what the platform was built for)
#   local   MVNO: monthly plans on local SIMs for people living in the country
#   iot     IoT / M2M connectivity
# Stock (sim_cards), supplier rate cards and catalogues carry one of these, so 100 eSIMs can be
# loaded as travel and 100 as local from the same supplier. Everything before types existed is
# travel.
SUPPLY_TYPES = ("travel", "local", "iot")
DEFAULT_SUPPLY_TYPE = "travel"


class Supplier(TimestampMixin, Base):
    __tablename__ = "suppliers"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # Short unique code used everywhere else (packages, stock, reports): "PCCW", "TELNA".
    code: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)  # trading name
    legal_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    short_name: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Other names the supplier appears under (invoices, usage files, the old system).
    aliases: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # mno, mvno, ... for network suppliers; "s2p" for a SIM service provider and
    # "s2p_profile" for one of its profiles (see app/models/s2p.py).
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="mvno")
    # A profile's S2P.
    parent_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    # draft (being set up), active, suspended (temporarily not used), inactive (ended)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft", index=True)
    # Furthest wizard step saved, so an unfinished setup opens where it was left.
    setup_step: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    # Company
    website: Mapped[str | None] = mapped_column(String(255), nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="SET NULL"), nullable=True,
        index=True,
    )  # fmt: skip
    address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    state: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postal_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    registration_number: Mapped[str | None] = mapped_column(String(60), nullable=True)
    tax_id: Mapped[str | None] = mapped_column(String(60), nullable=True)

    # Main ways to reach them (people are in supplier_contacts).
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    support_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    support_phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    support_hours: Mapped[str | None] = mapped_column(String(120), nullable=True)

    # What the network carries: data, voice, sms (voice and SMS only with full-service plans).
    services: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # The plans it offers: "data" (data only), "full" (data, voice and SMS), or both. Carried
    # through to SIM stock (service type D / F), catalogue bundles and the shop.
    plan_types: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    sim_types: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)  # esim, psim
    # One or more of SUPPLY_TYPES (travel, local, iot), in that order.
    supply_types: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=lambda: [DEFAULT_SUPPLY_TYPE]
    )
    # MVNO suppliers operate in one country: every MVNO package of theirs is for it.
    mvno_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    technologies: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    smdp_address: Mapped[str | None] = mapped_column(String(255), nullable=True)  # eSIM SM-DP+
    default_apn: Mapped[str | None] = mapped_column(String(100), nullable=True)

    # Commercial
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    billing_model: Mapped[str | None] = mapped_column(String(20), nullable=True)  # prepaid...
    payment_terms_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    contract_start: Mapped[date | None] = mapped_column(Date, nullable=True)
    contract_end: Mapped[date | None] = mapped_column(Date, nullable=True)

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)

    parent: Mapped[Supplier | None] = relationship(remote_side=[id], lazy="select")
    contacts: Mapped[list[SupplierContact]] = relationship(
        back_populates="supplier", cascade="all, delete-orphan", lazy="selectin",
        order_by="SupplierContact.sort_order",
    )  # fmt: skip
    coverage: Mapped[list[SupplierCountry]] = relationship(
        back_populates="supplier", cascade="all, delete-orphan", lazy="selectin",
        order_by="SupplierCountry.country_iso2",
    )  # fmt: skip
    connections: Mapped[list[SupplierConnection]] = relationship(
        back_populates="supplier", cascade="all, delete-orphan", lazy="selectin",
        order_by="SupplierConnection.sort_order",
    )  # fmt: skip
    portals: Mapped[list[SupplierPortal]] = relationship(
        back_populates="supplier", cascade="all, delete-orphan", lazy="selectin",
        order_by="SupplierPortal.sort_order",
    )  # fmt: skip


class SupplierContact(TimestampMixin, Base):
    __tablename__ = "supplier_contacts"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # commercial, technical, support, billing, escalation, other
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="commercial")
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    job_title: Mapped[str | None] = mapped_column(String(120), nullable=True)
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    mobile: Mapped[str | None] = mapped_column(String(40), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    supplier: Mapped[Supplier] = relationship(back_populates="contacts")


class SupplierCountry(TimestampMixin, Base):
    """A country the supplier has service in, with what works there and on which networks."""

    __tablename__ = "supplier_countries"

    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), primary_key=True
    )
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), primary_key=True,
        index=True,
    )  # fmt: skip
    data: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    voice: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sms: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    technologies: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Partner networks there: [{"name": "Vodafone", "mccmnc": "26202"}]
    networks: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)

    supplier: Mapped[Supplier] = relationship(back_populates="coverage")


class SupplierConnection(TimestampMixin, Base):
    """One API the platform calls at the supplier (per environment), and how to sign in to it."""

    __tablename__ = "supplier_connections"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    # provisioning, usage, billing, esim, other
    purpose: Mapped[str] = mapped_column(String(20), nullable=False, default="provisioning")
    environment: Mapped[str] = mapped_column(String(20), nullable=False, default="production")
    protocol: Mapped[str] = mapped_column(String(20), nullable=False, default="rest")
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    api_version: Mapped[str | None] = mapped_column(String(40), nullable=True)
    docs_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # none, api_key, basic, bearer, oauth2, hmac, mtls
    auth_type: Mapped[str] = mapped_column(String(20), nullable=False, default="api_key")
    username: Mapped[str | None] = mapped_column(String(200), nullable=True)  # or client id
    header_name: Mapped[str | None] = mapped_column(String(80), nullable=True)  # api_key header
    token_url: Mapped[str | None] = mapped_column(String(500), nullable=True)  # oauth2
    scope: Mapped[str | None] = mapped_column(String(255), nullable=True)  # oauth2
    secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    secret_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # Where the supplier sends notifications to us, and the key that signs them.
    callback_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    callback_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    callback_secret_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # Addresses the supplier calls us from (their side), and ours they must allow.
    their_ips: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    timeout_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    notes: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # The integration that speaks this supplier's API (app/integrations/suppliers), e.g.
    # "roamability". Empty for a connection that is only recorded, not called.
    adapter: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # The adapter's own settings that are not secret: reseller id, default zone, entity id...
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # sFTP: a private key to sign in with (the secret then holds its passphrase, if any).
    private_key_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    private_key_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # Credentials kept in the server's .env: the variable NAMES only (e.g. ROAM_PASSWORD), read
    # when a call is made (app/services/supplier_env.py). When set they replace the columns above.
    username_env: Mapped[str | None] = mapped_column(String(80), nullable=True)
    secret_env: Mapped[str | None] = mapped_column(String(80), nullable=True)
    private_key_env: Mapped[str | None] = mapped_column(String(80), nullable=True)
    last_test_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    last_test_message: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    supplier: Mapped[Supplier] = relationship(back_populates="connections")


class SupplierApiCall(Base):
    """One call made to a supplier's API (or sFTP server): from the API console, or by the
    platform itself while serving a partner. Secrets are masked before anything is stored."""

    __tablename__ = "supplier_api_calls"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Kept when the connection is removed later, so the history stays readable.
    connection_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    connection_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    adapter: Mapped[str | None] = mapped_column(String(40), nullable=True)
    operation: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    # console (someone ran it by hand) or system (the platform, e.g. while fulfilling an order)
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="console")
    changes_service: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    params: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Every HTTP request/response the operation made, masked and cut to size.
    exchanges: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    actor_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime, nullable=False, default=utcnow, index=True
    )


class SupplierPortal(TimestampMixin, Base):
    """A web portal the supplier gives us (management, billing, support tickets...)."""

    __tablename__ = "supplier_portals"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    # management, billing, support, reporting, other
    purpose: Mapped[str] = mapped_column(String(20), nullable=False, default="management")
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    username: Mapped[str | None] = mapped_column(String(200), nullable=True)
    password_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    password_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    mfa_note: Mapped[str | None] = mapped_column(String(200), nullable=True)  # where 2FA lives
    notes: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    supplier: Mapped[Supplier] = relationship(back_populates="portals")
