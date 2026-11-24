"""Country master and regions, shared by the whole platform.

Countries are seeded from a built-in reference list (ISO 3166) and can be edited. Regions
(Europe, Global, European Union, ...) group countries many-to-many; eSIM packages will be sold
per country or per region, so later modules point at these tables.

legacy_id keeps the row's id in the previous system (tele2), so data imported from it later
(packages, orders, MCC lists) can be matched to the right country or region.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDBin


class GeoRegionCountry(Base):
    __tablename__ = "geo_region_countries"

    region_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("geo_regions.id", ondelete="CASCADE"), primary_key=True
    )
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), primary_key=True,
        index=True,
    )  # fmt: skip


class GeoCountry(TimestampMixin, Base):
    __tablename__ = "geo_countries"

    # ISO 3166-1 alpha-2 is the key everything else refers to (stable and readable).
    iso2: Mapped[str] = mapped_column(String(2), primary_key=True)
    iso3: Mapped[str] = mapped_column(String(3), nullable=False, unique=True)
    numeric_code: Mapped[str | None] = mapped_column(String(3), nullable=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    official_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    capital: Mapped[str | None] = mapped_column(String(120), nullable=True)
    continent: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    subregion: Mapped[str | None] = mapped_column(String(60), nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    # [west, south, east, north]; west > east when the country crosses the 180° line.
    bbox: Mapped[list[float] | None] = mapped_column(JSON, nullable=True)
    area_km2: Mapped[float | None] = mapped_column(Float, nullable=True)
    landlocked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    borders: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    calling_codes: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # [{"code": "EUR", "name": "Euro", "symbol": "€"}]
    currencies: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    # [{"code": "deu", "name": "German"}]
    languages: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    tlds: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # IANA names, e.g. ["Europe/Berlin"]; the first is the main one.
    timezones: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Mobile country codes, e.g. ["262"]: lets usage records be matched to a country.
    mcc_codes: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    independent: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    un_member: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Offered for sale (packages can be set up for it).
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Shown first in pickers and shop pages.
    is_popular: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    legacy_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)

    regions: Mapped[list[GeoRegion]] = relationship(
        secondary="geo_region_countries", back_populates="countries", lazy="selectin",
        order_by="GeoRegion.sort_order",
    )  # fmt: skip


class GeoRegion(TimestampMixin, Base):
    __tablename__ = "geo_regions"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # Names in other languages: {"es": "Europa"}. English is `name`.
    translations: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)
    # global (worldwide packages), continent, or custom (any hand-picked group).
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="custom")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    icon: Mapped[str | None] = mapped_column(String(40), nullable=True)
    color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    legacy_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)

    countries: Mapped[list[GeoCountry]] = relationship(
        secondary="geo_region_countries", back_populates="regions", lazy="selectin",
        order_by="GeoCountry.name",
    )  # fmt: skip


class GeoNetwork(TimestampMixin, Base):
    """A mobile network operator in a country (India: Jio, Airtel; UK: EE, Vodafone, ...).

    Rate cards can price each network of a country separately; the names here are offered when
    a rate is typed, and a network typed on a rate card that isn't listed yet is added here.
    """

    __tablename__ = "geo_networks"
    __table_args__ = (UniqueConstraint("country_iso2", "name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    # The network's codes (MCC + MNC, 5 or 6 digits). The first is the one used on rate lines.
    mccmnc: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    technologies: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)
