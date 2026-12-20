"""eSIM rescue: paid orders for a new eSIM that didn't get one.

When a customer pays for a plan on a **new** eSIM (a plan added to an eSIM they already hold
never takes one from stock) and no eSIM can be issued, an alarm (`EsimAlarm`) is raised for the
order: the customer is emailed that we're working on it, the alarm shows on the dashboard with a
timer, and when the timer runs out the system tries to issue the eSIM by itself (automatic) or
leaves it to a person (manual). Each account picks automatic or manual and the timer
(`EsimRescueSettings`); an account without its own settings uses the nearest account above it.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

RESCUE_MODES = ("auto", "manual")
# open: the customer is still waiting; resolved: the eSIM went out; cancelled: the order was
# refunded or cancelled before an eSIM was issued.
ALARM_STATUSES = ("open", "resolved", "cancelled")


class EsimRescueSettings(Base):
    __tablename__ = "esim_rescue_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # auto: when the timer runs out the system tries to issue the eSIM (and starts the timer
    # again if it still can't); manual: the timer only counts down, a person issues it.
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="auto")
    minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    # Email the customer "we're working on it" as soon as the alarm is raised.
    mail_customer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class EsimAlarm(Base):
    __tablename__ = "esim_alarms"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # One alarm per order, ever.
    order_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("store_orders.id", ondelete="CASCADE"), nullable=False,
        unique=True,
    )  # fmt: skip
    service_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open", index=True)
    # no_stock: no matching eSIM in stock; stuck: the order was never handled (an error)
    reason: Mapped[str] = mapped_column(String(20), nullable=False, default="no_stock")
    # This alarm's own switch, taken from the account's settings when raised.
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="auto")
    raised_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    # When the timer runs out: the next automatic try (auto), or the deadline (manual).
    due_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_try_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_result: Mapped[str | None] = mapped_column(String(300), nullable=True)
    customer_mailed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # auto (the timer issued it), manual (a person: Issue now, or elsewhere), refunded, cancelled
    resolved_how: Mapped[str | None] = mapped_column(String(10), nullable=True)
    resolved_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    iccid: Mapped[str | None] = mapped_column(String(30), nullable=True)
