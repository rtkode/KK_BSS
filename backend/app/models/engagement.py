"""Engagement: the automatic emails an account sends its shop's customers along their life.

What can be sent, when and why is in services/engagement.py (JOURNEYS). Here:

- engagement_settings   per account: which journeys are on, their timing, and the sending rules.
                        No row: only the emails that always went (order, eSIM, how-to) go.
                        Never inherited: each account decides for its own customers.
- engagement_messages   one row per email decided on, before it is sent. `dedupe_key` is unique
                        per account, so a journey can never email the same thing twice.
- engagement_usage      what is known of a plan's use (first, last, data, countries), added up
                        from the suppliers' usage files as they are read.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# queued   decided on, waiting to go out (quiet hours, the next round)
# sent     accepted by the mail server
# failed   given up after a few tries
# skipped  no longer right when its turn came (used meanwhile, unsubscribed, switched off)
ENGAGEMENT_STATUSES = ("queued", "sent", "failed", "skipped")


class EngagementSettings(TimestampMixin, Base):
    __tablename__ = "engagement_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # False: paused. Order, eSIM and how-to emails go on.
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Nothing that happened before this is emailed about (set when switched on or resumed).
    active_since: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    # {key: {"on": bool, "since": iso time it was switched on, "steps": [..], "code": promo code}}
    journeys: Mapped[dict[str, dict[str, Any]]] = mapped_column(JSON, nullable=False, default=dict)
    # Reminders and marketing go out between these hours, in `timezone`.
    hour_from: Mapped[int] = mapped_column(Integer, nullable=False, default=9)
    hour_to: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="UTC")
    # At most one marketing email per customer in this many days.
    cap_days: Mapped[int] = mapped_column(Integer, nullable=False, default=7)
    # Where the "how was it" email sends happy customers (Trustpilot, Google ...).
    review_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class EngagementMessage(Base):
    __tablename__ = "engagement_messages"
    __table_args__ = (
        UniqueConstraint("tenant_id", "dedupe_key", name="uq_engagement_messages_dedupe"),
        Index("ix_engagement_messages_status", "status", "created_at"),
        Index("ix_engagement_messages_list", "tenant_id", "created_at"),
        Index("ix_engagement_messages_email", "tenant_id", "email", "sent_at"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    # None: someone who left the checkout before ever buying.
    customer_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    service_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customer_services.id", ondelete="SET NULL"), nullable=True,
        index=True,
    )  # fmt: skip
    order_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    journey: Mapped[str] = mapped_column(String(30), nullable=False)
    step: Mapped[int | None] = mapped_column(Integer, nullable=True)
    marketing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    dedupe_key: Mapped[str] = mapped_column(String(120), nullable=False)
    # What was known when it was decided on (percent used, the country arrived in ...).
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="queued")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # The key of its public links, and where its button leads.
    token: Mapped[str] = mapped_column(String(43), nullable=False, unique=True)
    link: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    next_try_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    opened_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    clicked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    unsubscribed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class EngagementUsage(Base):
    __tablename__ = "engagement_usage"

    service_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("customer_services.id", ondelete="CASCADE"), primary_key=True
    )
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False, index=True)
    first_used_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    last_used_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    data_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # {ISO2: when it was first used there}
    countries: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow,
                                                 index=True)  # fmt: skip
