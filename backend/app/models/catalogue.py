"""Partner catalogues: the packages a partner sells, built on what it pays (its active rate card).

A catalogue belongs to one account (a partner, sub-partner or reseller) and groups bundles for a
set of countries served by one supplier:

- kind "single": one or more countries, each sold on its own: a customer buys a bundle for one
  country, at that country's own price (worked out from that country's rate).
- kind "regional": one or more regions (Asia, Europe...), each sold on its own at the region's
  price (worked out from the average rate over the region's countries). "global": the same with
  global regions. `areas` keeps each region with the countries it covered at the last save.
  A region's country list can be edited (say, without a country the supplier can't serve).
  A regional or global catalogue saved before regions (no `areas`) is one area: `countries`.
- kind "custom": groups with a name of their own (a label, such as "India, Japan, UK"), each
  made of countries and whole regions and sold on its own like a region.
- A bundle can be switched off in one area (`area_prices[key]["off"]`) and stays on elsewhere.
- Every country must be priced for that supplier on the account's active rate card, so the
  catalogue can always be costed.

A bundle is data only ("data") or full service ("full": data plus voice minutes and SMS), with a
size in MB or GB (1 GB = 1024 MB) and a validity in days. Its cost is worked out from the
account's rate card: the per-unit rate averaged over the catalogue's countries, times the
amount (see app/services/catalogues.py). The cost at the last save is kept on the bundle so a
change in the rate card can be flagged. The selling price is typed in or set by a rule (a margin
on the cost), which `price_rule` remembers so the price can follow the cost.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text, UniqueConstraint, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDBin
from app.models.supplier import SupplierId, new_id
from app.models.supplier_rate import Rate

CATALOGUE_KINDS = ("global", "regional", "single", "custom")
CATALOGUE_STATUSES = ("draft", "active", "inactive")
BUNDLE_SERVICES = ("data", "full")
DATA_UNITS = ("MB", "GB")


class PartnerCatalogue(TimestampMixin, Base):
    __tablename__ = "partner_catalogues"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    image_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    icon: Mapped[str | None] = mapped_column(String(40), nullable=True)
    is_popular: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_favorite: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft", index=True)
    # Sold through the account's B2C API (its own storefront). Off until somebody opens it.
    b2c_open: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False, default="regional")
    region_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("geo_regions.id", ondelete="SET NULL"), nullable=True
    )
    supplier_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True
    )
    # travel, local or iot (SUPPLY_TYPES): plans sold from it get eSIMs of this type.
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel")
    countries: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Regional, global and custom: [{"id": region id (custom: "c..."), "name": ...,
    # "countries": [iso2, ...], "region_id": region id or None}].
    areas: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    # The catalogue's own bundles. Plans made for one reseller only (CatalogueBundle.reseller_id)
    # live in the catalogue too but stay out of this list: not in the editor, the shop or
    # promotions; they are reached through the reseller's plans (reseller_plans).
    bundles: Mapped[list[CatalogueBundle]] = relationship(
        primaryjoin="and_(PartnerCatalogue.id == CatalogueBundle.catalogue_id,"
        " CatalogueBundle.reseller_id.is_(None))",
        back_populates="catalogue", cascade="all, delete-orphan", lazy="selectin",
        order_by="(CatalogueBundle.sort_order, CatalogueBundle.created_at)",
    )  # fmt: skip


class CatalogueBundle(TimestampMixin, Base):
    __tablename__ = "partner_catalogue_bundles"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    catalogue_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogues.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    service: Mapped[str] = mapped_column(String(4), nullable=False, default="data")
    data_amount: Mapped[Decimal] = mapped_column(Rate, nullable=False)
    data_unit: Mapped[str] = mapped_column(String(2), nullable=False, default="GB")
    # Sold as unlimited data. data_amount/data_unit then hold the usage it is priced on
    # (cost = per-MB rate x that amount), never shown to customers as a cap.
    data_unlimited: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    voice_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sms_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    validity_days: Mapped[int] = mapped_column(Integer, nullable=False)
    cost: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    price: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    price_rule: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # Per area (country for "single", region id otherwise): {"cost": str, "price": str,
    # "fixed": bool}; fixed is a price typed for that area, else it follows the bundle's rule
    # (or its typed price). cost and price above are then the cheapest area's, for listings.
    area_prices: Mapped[dict[str, dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # one_time (sold once) or recurring (renews every billing_period). Only one-time plans are
    # sold today; the shape is here so subscriptions can follow without reshaping the data.
    billing_type: Mapped[str] = mapped_column(String(10), nullable=False, default="one_time")
    billing_period: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # The supplier's master id of this addon/bundle (catalogue_bundle_mapping.addonid in the
    # old system). CDRs name it as ActiveAddonID.
    supplier_addon_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Set: a custom plan made for this reseller only (not in PartnerCatalogue.bundles).
    reseller_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True, index=True)

    catalogue: Mapped[PartnerCatalogue] = relationship(
        primaryjoin="PartnerCatalogue.id == CatalogueBundle.catalogue_id",
        back_populates="bundles",
    )


class CatalogueCountryDefault(Base):
    """The supplier whose plans the shop shows for a country that two or more of an account's
    suppliers sell (the default for new subscribers). `supplier_id` "" is catalogues with no
    supplier."""

    __tablename__ = "catalogue_country_defaults"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    country_iso2: Mapped[str] = mapped_column(String(2), primary_key=True)
    supplier_id: Mapped[str] = mapped_column(String(36), nullable=False, default="")


class CatalogueSupplierZone(TimestampMixin, Base):
    """The supplier's own zone for one country (area) of a catalogue, e.g. Roamability's
    location zone "Japan_MyCat" -> 4947. Made once per catalogue country; package templates
    for the bundles sold there point at it."""

    __tablename__ = "catalogue_supplier_zones"
    __table_args__ = (UniqueConstraint("catalogue_id", "area_key", name="uq_catalogue_zone_area"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    catalogue_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogues.id", ondelete="CASCADE"), nullable=False
    )
    area_key: Mapped[str] = mapped_column(String(40), nullable=False)  # iso2 for "single"
    supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    zone_id: Mapped[str] = mapped_column(String(64), nullable=False)
    zone_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    request: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    response: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class SupplierLocationZone(TimestampMixin, Base):
    """The one location zone a supplier has for a country under one reseller id (rajivt
    2026-12-14), e.g. Roamability's "Japan_MyCat" -> 4947. Made by the first catalogue that
    sells the country, or from the partner's rate card; every catalogue reuses it. Refreshing
    it from the rate card (after a reseller id change) makes a new zone and replaces it here."""

    __tablename__ = "supplier_location_zones"
    __table_args__ = (
        UniqueConstraint("supplier_id", "reseller_id", "country_iso2", name="uq_supplier_zone"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(SupplierId, nullable=False)
    reseller_id: Mapped[str] = mapped_column(String(64), nullable=False)
    country_iso2: Mapped[str] = mapped_column(String(2), nullable=False)
    zone_id: Mapped[str] = mapped_column(String(64), nullable=False)
    zone_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    request: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    response: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class CatalogueSupplierPackage(TimestampMixin, Base):
    """The supplier's own package for one bundle in one country of a catalogue, e.g.
    Roamability's prepaid package template id. CDRs and plan assignments use it."""

    __tablename__ = "catalogue_supplier_packages"
    __table_args__ = (UniqueConstraint("bundle_id", "area_key", name="uq_bundle_package_area"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    bundle_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogue_bundles.id", ondelete="CASCADE"),
        nullable=False,
    )  # fmt: skip
    catalogue_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogues.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    area_key: Mapped[str] = mapped_column(String(40), nullable=False)
    supplier_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    zone_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    package_id: Mapped[str] = mapped_column(String(64), nullable=False)
    package_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    request: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    response: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
