"""Promotions: discounts a partner, sub-partner or reseller offers on its own catalogues.

A promotion belongs to one account and is either:

- "code": one shared code that customers type ("SUMMER20"),
- "unique": a batch of generated single-use codes ("SUMMER-7KQ2-XD9P"), handed out one each,
- "auto": no code, the discount applies by itself while the promotion runs.

The offer is one of:

- "percent": a percentage off the bundle price, optionally capped at `max_discount`,
- "amount": a fixed amount off (never below zero),
- "price": the bundle sells at a set price,
- "bonus_data": the price stays and the bundle carries `value` % more data.

It applies to every catalogue the account has on sale ("all"), or to the catalogues and single
bundles picked ("selected"): picking a catalogue covers all of its bundles, picking a bundle only
that one. `service` narrows it to data-only or full-service bundles, `min_price` to bundles
priced at least that much.

When it runs: between `starts_at` and `ends_at` (open-ended when empty), on the `weekdays`
listed (0 = Monday; empty is every day). Limits: `usage_limit` redemptions in all,
`per_customer` per customer, and `new_customers` for a customer's first purchase only.

`in_shop` lists the promotion as an offer in the account's shop (shared code or automatic
only): at checkout the customer sees how many offers there are, reads each one's description
and `terms`, and applies one or removes it. One offer per order. At most MAX_SHOP_OFFERS run in
the shop at once.

Stored status is draft, active, paused or archived; what the list shows (scheduled, live,
expired, used up) follows from it and the dates (see app/services/promotions.py).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id
from app.models.supplier_rate import Rate

PROMO_MODES = ("code", "unique", "auto")
PROMO_OFFERS = ("percent", "amount", "price", "bonus_data")
PROMO_STATUSES = ("draft", "active", "paused", "archived")
PROMO_SCOPES = ("all", "selected")
MAX_SHOP_OFFERS = 3


class Promotion(TimestampMixin, Base):
    __tablename__ = "promotions"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    badge: Mapped[str | None] = mapped_column(String(40), nullable=True)  # "Summer sale"
    color: Mapped[str | None] = mapped_column(String(20), nullable=True)  # card accent
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="code")
    code_prefix: Mapped[str | None] = mapped_column(String(20), nullable=True)  # unique codes

    offer: Mapped[str] = mapped_column(String(12), nullable=False, default="percent")
    value: Mapped[Decimal] = mapped_column(Rate, nullable=False)
    max_discount: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)
    min_price: Mapped[Decimal | None] = mapped_column(Rate, nullable=True)

    scope: Mapped[str] = mapped_column(String(10), nullable=False, default="all")
    catalogue_ids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    bundle_ids: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    service: Mapped[str | None] = mapped_column(String(4), nullable=True)  # data / full / any

    starts_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    ends_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    weekdays: Mapped[list[int]] = mapped_column(JSON, nullable=False, default=list)
    usage_limit: Mapped[int | None] = mapped_column(Integer, nullable=True)
    per_customer: Mapped[int | None] = mapped_column(Integer, nullable=True)
    new_customers: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    usage_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    in_shop: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    terms: Mapped[str | None] = mapped_column(Text, nullable=True)

    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft", index=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    codes: Mapped[list[PromoCode]] = relationship(
        back_populates="promotion", cascade="all, delete-orphan", lazy="selectin",
        order_by="PromoCode.created_at",
    )  # fmt: skip


class PromoCode(Base):
    """A code customers type. A "code" promotion has one (any number of uses, within the
    promotion's limits); a "unique" one has a batch, each good for `max_uses` (1)."""

    __tablename__ = "promo_codes"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_promo_codes_tenant_code"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    promotion_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("promotions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False)
    code: Mapped[str] = mapped_column(String(40), nullable=False)
    max_uses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    promotion: Mapped[Promotion] = relationship(back_populates="codes")


class PromoRedemption(Base):
    """A use of a promotion on an order. Written by the orders module when an order is paid
    (services/promotions.redeem); read here for the per-customer limit and the usage figures."""

    __tablename__ = "promo_redemptions"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    promotion_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("promotions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    code_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("promo_codes.id", ondelete="SET NULL"), nullable=True
    )
    customer_ref: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    order_ref: Mapped[str | None] = mapped_column(String(120), nullable=True)
    bundle_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    price: Mapped[Decimal] = mapped_column(Rate, nullable=False)
    discount: Mapped[Decimal] = mapped_column(Rate, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
