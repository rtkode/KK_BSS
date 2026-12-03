"""Customer Service (module "service"): chatbots, their knowledge, conversations and alerts.

A **chatbot** (`ChatBot`) belongs to one account (partner, sub-partner or reseller, or the
platform). Each has its own name, languages, behaviour (AI on or off, persona, which data it may
use, hand-over to a person, office hours), widget look (colours, position, launcher, texts) and
monitoring rules. It is put on any web page with a script tag that carries its public key
(`public_key`); what it says comes from the data of its own account only: the account's live
catalogue (plans and prices), the signed-in customer's eSIMs and orders, and the knowledge base.

**Knowledge** (`KnowledgeArticle`) is what the account writes for its customers: FAQs, how-to
guides, policies. An article belongs to one bot or (bot_id empty) to every bot of the account.

**Automated answers** (`CannedAnswer`) are fixed replies to set phrases or keywords ("refund",
"opening hours"), answered before anything else, with optional quick replies, a link or a
hand-over to a person.

A **conversation** (`ChatConversation`) is one visitor's chat with one bot: the bot answers
until a person takes over (status "waiting" until someone picks it up, then "agent"), and it
ends "closed". The visitor holds a secret token (only its hash is kept). A visitor can prove who
they are with a code emailed to them (the shop's customer sign-in), the shop's own session, or a
signed email from the partner's site; only then does the bot talk about their eSIMs and orders.

**Messages** (`ChatMessage`) carry the text and, for bot replies, how it was answered (intent,
sources, plan cards, quick replies) for the inbox and the reports.

**Alerts** (`ServiceAlert`) are raised by the monitoring agent (services/service_monitor): an
angry or unhappy customer, a request for a person nobody picked up, questions the bot couldn't
answer, low ratings, watched words, a jump in chats, customers whose eSIM failed. The same
problem raises one alert, counted, until it is resolved.

**AI settings** (`ServiceAiSettings`) hold an account's Anthropic API key (encrypted) and
default model. A bot uses its account's key, else the nearest account above with one, else the
server's ANTHROPIC_API_KEY. Without any, bots still run on automated answers, the knowledge base
and the catalogue.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

BOT_STATUSES = ("draft", "live", "paused")
# bot     the bot answers
# waiting the visitor asked for a person; nobody has picked it up yet
# agent   a person is answering
# closed  ended (by the visitor, a person, or after a long silence)
CONVERSATION_STATUSES = ("bot", "waiting", "agent", "closed")
MESSAGE_ROLES = ("visitor", "bot", "agent", "system")
ANSWER_MATCHES = ("contains", "keywords", "exact")
ANSWER_ACTIONS = ("none", "handoff", "link")
ALERT_KINDS = (
    "negative_sentiment",
    "human_requested",
    "waiting_too_long",
    "unanswered",
    "low_rating",
    "keyword",
    "volume_spike",
    "service_failed",
    "knowledge_gap",
    "ai_error",
)
ALERT_SEVERITIES = ("info", "warning", "critical")
ALERT_STATUSES = ("open", "acknowledged", "resolved")


class ChatBot(TimestampMixin, Base):
    __tablename__ = "service_bots"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft")
    # The key in the embed script. Public: it only opens this bot's chat.
    public_key: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    # For partner sites that sign the signed-in customer's email (HMAC-SHA256, hex), encrypted.
    identity_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    default_language: Mapped[str] = mapped_column(String(5), nullable=False, default="en")
    languages: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Pages the widget may run on (host names; empty: anywhere).
    allowed_domains: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Texts per language: {"en": {"title": .., "greeting": .., ...}, "es": {...}}
    texts: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Widget look: colours, position, launcher, size, avatar ... (services/service_bot.APPEARANCE)
    appearance: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # What the bot does and may use (services/service_bot.BEHAVIOUR)
    behaviour: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Monitoring rules (services/service_monitor.RULES)
    monitor: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class KnowledgeArticle(TimestampMixin, Base):
    __tablename__ = "service_knowledge"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    bot_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_bots.id", ondelete="CASCADE"), nullable=True, index=True
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str | None] = mapped_column(String(60), nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    language: Mapped[str | None] = mapped_column(String(5), nullable=True)
    published: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # "manual", or "catalogue" for articles written from the catalogue (kept up to date).
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="manual")
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    helpful: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    not_helpful: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class CannedAnswer(TimestampMixin, Base):
    __tablename__ = "service_answers"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    bot_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_bots.id", ondelete="CASCADE"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    triggers: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    match: Mapped[str] = mapped_column(String(10), nullable=False, default="contains")
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    language: Mapped[str | None] = mapped_column(String(5), nullable=True)
    quick_replies: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    action: Mapped[str] = mapped_column(String(10), nullable=False, default="none")
    link_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    link_label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    hits: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class ChatConversation(TimestampMixin, Base):
    __tablename__ = "service_conversations"
    __table_args__ = (
        Index("ix_service_conversations_tenant_last", "tenant_id", "last_message_at"),
        Index("ix_service_conversations_bot_status", "bot_id", "status"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    bot_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("service_bots.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    visitor_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="bot")
    # True for chats from the admin's preview: left out of the figures and the monitor.
    is_test: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    customer_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # How the visitor proved who they are: code, store, signed (None: not verified).
    verified_by: Mapped[str | None] = mapped_column(String(10), nullable=True)
    language: Mapped[str] = mapped_column(String(5), nullable=False, default="en")
    page_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(200), nullable=True)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    assigned_to: Mapped[str | None] = mapped_column(String(254), nullable=True)
    handoff_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    agent_joined_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_message_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    last_visitor_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    messages_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unanswered: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # The visitor's mood over the chat, -1 (angry) .. 1 (happy).
    sentiment: Mapped[float] = mapped_column(nullable=False, default=0.0)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rating_comment: Mapped[str | None] = mapped_column(String(500), nullable=True)
    resolved_by_bot: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Code sign-in in progress: the email a code was sent to.
    pending_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Agent messages the visitor hasn't fetched yet (for the launcher badge).
    agent_unread: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Visitor messages the agents haven't seen yet (inbox badge).
    visitor_unread: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class ChatMessage(Base):
    __tablename__ = "service_messages"
    __table_args__ = (Index("ix_service_messages_conv_seq", "conversation_id", "seq"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    conversation_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("service_conversations.id", ondelete="CASCADE"), nullable=False
    )
    # Order within the conversation (1, 2, ...): what the widget asks "after".
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    role: Mapped[str] = mapped_column(String(8), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    # Bot replies: intent, source ("answer", "knowledge", "catalogue", "account", "ai",
    # "fallback"), confidence, sources, cards, quick_replies, actions, model.
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    author: Mapped[str | None] = mapped_column(String(120), nullable=True)
    sentiment: Mapped[float | None] = mapped_column(nullable=True)
    feedback: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class ServiceAlert(TimestampMixin, Base):
    __tablename__ = "service_alerts"
    __table_args__ = (
        Index("ix_service_alerts_tenant_status", "tenant_id", "status", "last_seen_at"),
        Index("ix_service_alerts_dedupe", "tenant_id", "dedupe_key", "status"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    bot_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_bots.id", ondelete="CASCADE"), nullable=True, index=True
    )
    conversation_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_conversations.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    severity: Mapped[str] = mapped_column(String(10), nullable=False, default="warning")
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    dedupe_key: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="open")
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    first_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    handled_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    handled_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)


class ServiceAiSettings(Base):
    __tablename__ = "service_ai_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    api_key_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    key_hint: Mapped[str | None] = mapped_column(String(8), nullable=True)
    model: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # Accounts below may use this key for their bots.
    share_below: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, nullable=False, default=utcnow, onupdate=utcnow
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
