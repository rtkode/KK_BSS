"""Partner rate cards: what a partner pays us, per country (and optionally network).

Revenue comes from here, so the rules are strict:
- A partner can have several rate cards but only one is active at a time. Activating a card
  retires the one before it (it becomes inactive, kept with its dates for the record).
- An active partner always has an active card: the card is required before the partner is
  activated, and the active card can only be replaced, never just switched off.
- Active and inactive cards never change. To change prices, copy the card to a new draft,
  edit it and activate it.

Each line keeps the cost it was built from next to the selling price, so the margin can always
be shown and checked. Costs come from the partner's assigned suppliers' rate cards in force
(a partner straight under the platform) or from the selling prices of the parent partner's
active card (a sub-partner or reseller further down), so nobody ever sees costs above them.

A line's `rules` remember how each selling price was set ({rate: {"kind": "pct" | "amount",
"value": "12.5"}}), so prices follow when costs are refreshed. A rate with no rule was typed in
as a price. An empty selling price means the service is not sold there.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Date, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin
from app.models.supplier import SupplierId, new_id
from app.models.supplier_rate import Rate

CARD_STATUSES = ("draft", "active", "inactive")
CARD_SOURCES = ("suppliers", "parent", "import", "copy")


class PartnerRateCard(TimestampMixin, Base):
    __tablename__ = "partner_rate_cards"
    __table_args__ = (UniqueConstraint("tenant_id", "version"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)  # 1, 2, 3 per partner
    name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft", index=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    # suppliers (built from supplier rates), parent (from the parent partner's card),
    # import (a file), copy (of another card)
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="suppliers")
    supplier_ids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    source_file: Mapped[str | None] = mapped_column(String(255), nullable=True)
    copied_from: Mapped[str | None] = mapped_column(String(36), nullable=True)
    costs_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    retired_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Fixed charges (eSIM / pSIM activation, plan and monthly recharge charges, network fees),
    # per supplier and type: {"<supplier_id>/<type>": {charge: {"cost": "0.5", "price": "0.6",
    # "rule": {...} | None}}}. Costs come from the supplier's charge policy (or the parent's
    # card); prices are passed on at cost unless a margin is set. See services/charges.py.
    charges: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)

    lines: Mapped[list[PartnerRate]] = relationship(
        back_populates="card", cascade="all, delete-orphan", lazy="selectin",
        order_by="(PartnerRate.country_iso2, PartnerRate.network)",
    )  # fmt: skip


class PartnerRate(Base):
    __tablename__ = "partner_rates"
    __table_args__ = (UniqueConstraint("card_id", "country_iso2", "mccmnc", "network"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    card_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_rate_cards.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), nullable=False
    )
    network: Mapped[str] = mapped_column(String(80), nullable=False, default="")
    mccmnc: Mapped[str] = mapped_column(String(6), nullable=False, default="")
    supplier_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True
    )
    cost_data_per_mb: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    cost_sms: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    cost_voice_mo: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    cost_voice_mt: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    data_per_mb: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    sms: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    voice_mo: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    voice_mt: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    rules: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)

    card: Mapped[PartnerRateCard] = relationship(back_populates="lines")
