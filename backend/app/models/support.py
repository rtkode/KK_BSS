"""Customer support tickets (part "service.tickets" of the Customer Service module).

A **ticket** (`SupportTicket`) is one customer complaint or request, from the chatbot, from the
customer's own form or ticket page, or entered by a person. It belongs to the account that sold
to the customer (`tenant_id`) and is worked by the account that handles that account's
complaints (`handler_tenant_id`): the account itself, or, when the account above has taken its
complaints over (or switched tickets off for it), the nearest account above that handles them.

Each ticket has a **category** (`SupportCategory`, kept per account) whose *kind* (network,
billing, eSIM / QR code, ...) decides what the system checks and suggests to fix it, and whose
time limits (first reply, resolution) set the ticket's due times. A ticket not answered or
fixed in time is escalated by the monitor: first to the account's team lead, then up to the
account above (`SupportSettings`).

Everything that happens on a ticket is an **event** (`SupportTicketEvent`): the customer's
messages, replies, internal notes, status and owner changes, escalations, the fixes that were
run (eSIM email sent again, ...) and the customer's rating at the end. `public` events are the
ones the customer sees on their ticket page.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# new               just raised, nobody has looked at it
# open              someone is working on it
# waiting_customer  we asked the customer something (the clock stops)
# resolved          fixed; the customer can rate it or reopen it by writing again
# closed            done for good (after the customer's rating, or some days after resolved)
TICKET_STATUSES = ("new", "open", "waiting_customer", "resolved", "closed")
OPEN_STATUSES = ("new", "open", "waiting_customer")
TICKET_PRIORITIES = ("low", "normal", "high", "urgent")
TICKET_CHANNELS = ("chatbot", "agent", "customer", "email", "phone", "whatsapp")
# What the system checks and suggests for a category (services/support_assist).
CATEGORY_KINDS = (
    "network", "data", "esim", "activation", "billing", "refund", "plan", "account", "other",
)  # fmt: skip
EVENT_KINDS = (
    "created", "customer", "reply", "note", "status", "assign", "priority", "category",
    "escalated", "handler", "action", "rating", "system",
)  # fmt: skip
HANDLED_BY = ("self", "above")
AUTO_ASSIGN = ("least_busy", "round_robin", "off")


class SupportCategory(TimestampMixin, Base):
    __tablename__ = "support_categories"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(12), nullable=False, default="other")
    description: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Finer choices inside the category ("No signal", "Slow data", ...).
    subcategories: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Extra words that put a customer's message in this category.
    keywords: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # What the chatbot asks before it raises a complaint in this category (empty: the defaults
    # for its kind, services/service_care.QUESTIONS).
    questions: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    priority: Mapped[str] = mapped_column(String(8), nullable=False, default="normal")
    # Time limits in minutes: the first reply, and the fix.
    first_response_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=240)
    resolve_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=1440)
    # Customers can pick it on the ticket form.
    visible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class SupportSettings(Base):
    __tablename__ = "support_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # Who works this account's tickets: "self", or "above" (set by the account above, which
    # takes them over).
    handled_by: Mapped[str] = mapped_column(String(6), nullable=False, default="self")
    auto_assign: Mapped[str] = mapped_column(String(12), nullable=False, default="least_busy")
    last_assigned_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    # Escalation: on a missed time limit the ticket goes up a level. Level 1 goes to the team
    # lead (if set) and gets a higher priority; from `escalate_up_level` it goes to the account
    # above (0: never). Each further level comes `escalation_minutes` after the last.
    escalate: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    team_lead_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    escalate_up_level: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    escalation_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=240)
    # Resolved tickets close after this many days without the customer writing back.
    auto_close_days: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    ask_rating: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    email_customer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The chatbot may open tickets.
    chatbot_tickets: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, nullable=False, default=utcnow, onupdate=utcnow
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class SupportTicket(TimestampMixin, Base):
    __tablename__ = "support_tickets"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # Shown to the customer: "T-7K3M9Q".
    number: Mapped[str] = mapped_column(String(16), nullable=False, unique=True)
    # The account that sold to the customer, and the one working the ticket.
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    handler_tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    customer_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    customer_email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    customer_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    customer_phone: Mapped[str | None] = mapped_column(String(30), nullable=True)
    service_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customer_services.id", ondelete="SET NULL"), nullable=True
    )
    order_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("store_orders.id", ondelete="SET NULL"), nullable=True
    )
    conversation_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_conversations.id", ondelete="SET NULL"), nullable=True
    )
    category_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("support_categories.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(12), nullable=False, default="other")
    subcategory: Mapped[str | None] = mapped_column(String(80), nullable=True)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    # Where the customer is now (ISO2), as they said or as we saw it.
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    device: Mapped[str | None] = mapped_column(String(80), nullable=True)
    priority: Mapped[str] = mapped_column(String(8), nullable=False, default="normal")
    status: Mapped[str] = mapped_column(String(18), nullable=False, default="new")
    channel: Mapped[str] = mapped_column(String(10), nullable=False, default="agent")
    assignee_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    assignee_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    escalation_level: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    escalated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # When the next escalation step is due (None: nothing pending).
    next_escalation_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    first_response_due: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    resolve_due: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    first_response_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # A time limit was missed at some point.
    breached: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Time spent waiting for the customer (seconds), left out of the time limits.
    paused_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    waiting_since: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rating_comment: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    rated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The secret in the customer's ticket link.
    access_key: Mapped[str] = mapped_column(String(40), nullable=False)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    resolution: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The suggestion that fixed it (services/support_assist), to learn what works.
    fix_key: Mapped[str | None] = mapped_column(String(40), nullable=True)
    reopened: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_customer_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_agent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Customer messages the team hasn't read yet.
    unread: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    __table_args__ = (
        Index("ix_support_tickets_handler_status", "handler_tenant_id", "status"),
        Index("ix_support_tickets_due", "status", "next_escalation_at"),
    )


class SupportTicketEvent(Base):
    __tablename__ = "support_ticket_events"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    ticket_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("support_tickets.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    author: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # Shown to the customer on their ticket page.
    public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)

    __table_args__ = (Index("ix_support_ticket_events_ticket", "ticket_id", "created_at"),)
