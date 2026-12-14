"""Supplier rate cards: what each supplier charges us, per country (and optionally network).

A rate card is kept as versions. Each version has an effective date and is either
  full     the complete price list: from its date, countries not in it are no longer priced;
  partial  an update: only the countries / networks in it change, the rest stay as they were.
A version is a draft until it is published; published versions are never edited (a change is a
new version), so what was charged on any past day can always be worked out.

The rates in force on a day are found by taking the published versions effective on or before
it, oldest first: a full version starts again from nothing, a partial one overlays its lines. In
a partial version a line with no rates at all ends that country / network.

A line is for a whole country (network empty) or one network in it (name and/or MCC-MNC); a
network line wins over the country line for that network. Rates are in the version's currency:
data per MB, SMS per message (MO), voice per minute outgoing (MO) and incoming (MT). An empty
rate means the service is not offered there; 0 means it is free.

The previous system kept one flat table, supplier_rates(country_name, data_per_mb_rate,
per_sms_rate, voice_call_per_min_rate, voice_mt_per_min_rate, supplier_id, effective_date,
status); its rows import as published versions, one per supplier and effective date, keeping
the old row ids.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import JSON, Date, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime
from app.models.supplier import Supplier, SupplierId, new_id

Rate = Numeric(14, 6)


class SupplierRateCard(TimestampMixin, Base):
    """One version of a supplier's rate card."""

    __tablename__ = "supplier_rate_cards"
    __table_args__ = (UniqueConstraint("supplier_id", "version"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)  # 1, 2, 3 per supplier
    name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    # full (complete price list) or partial (changes only)
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="full")
    # draft, published, withdrawn (a published version taken back before its date)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="draft", index=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    # travel, local or iot (SUPPLY_TYPES): a supplier of several types keeps one line of
    # versions per type (one live version per type at a time).
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel")
    effective_from: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # upload, manual, copy, legacy
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="manual")
    source_file: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    published_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    published_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    supplier: Mapped[Supplier] = relationship()
    lines: Mapped[list[SupplierRate]] = relationship(
        back_populates="card", cascade="all, delete-orphan", lazy="selectin",
        order_by="(SupplierRate.country_iso2, SupplierRate.network)",
    )  # fmt: skip


class SupplierRate(Base):
    """One line of a rate card version."""

    __tablename__ = "supplier_rates"
    __table_args__ = (UniqueConstraint("card_id", "country_iso2", "mccmnc", "network"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    card_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("supplier_rate_cards.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    network: Mapped[str] = mapped_column(String(80), nullable=False, default="")
    mccmnc: Mapped[str] = mapped_column(String(6), nullable=False, default="")
    data_per_mb: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    sms: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    voice_mo: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    voice_mt: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # The supplier's own id for the country (from the "Supplier Country ID" column): its API
    # is called with it. Required on import; the same on every line of a country.
    supplier_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)

    card: Mapped[SupplierRateCard] = relationship(back_populates="lines")


# Fixed charges a supplier makes on top of its usage rates (a pricing policy kept with the rate
# card). Amounts are in the policy's currency; an empty amount means the supplier doesn't charge
# it. See app/services/charges.py for how each is counted on an invoice.
CHARGES = (
    "esim_activation",  # once per eSIM, when it is first issued with a plan
    "psim_activation",  # once per physical SIM, when it is first issued with a plan
    "psim_delivery",  # once per physical SIM sent out (if the supplier charges delivery)
    "plan_charge",  # every plan sold, the first one and every recharge
    "monthly_recharge",  # once per SIM per calendar month with a plan in force (any number)
    "network_fee_esim",  # network fee with every eSIM bought
    "network_fee_recharge",  # network fee with every recharge (plan added to a SIM)
)


class SupplierChargePolicy(TimestampMixin, Base):
    """The fixed charges of one supplier type, from a day on. Never edited once in force: a
    change is a new row from its own date, so what was charged on any day is known."""

    __tablename__ = "supplier_charge_policies"
    __table_args__ = (UniqueConstraint("supplier_id", "supply_type", "effective_from"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel")
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    # {charge: "0.50"}; keys from CHARGES, empty ones left out
    charges: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
