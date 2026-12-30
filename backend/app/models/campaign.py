"""Campaigns (module "notifications"): marketing contacts, email templates, campaigns and results.

**Contacts** (`CampaignContact`) are the marketing master data: one row per person per account,
known by email. Shop customers come in by themselves (see services/campaigns.sync_customers);
others are added by hand or imported. `subscribed` is the person's consent to marketing email
from that account. `customer_state` is where the person stands as a customer, worked out from
the shop: "none" (never bought a plan: imported or added by hand), "active" (has a live plan)
or "expired" (bought before, nothing live now). `is_active` is kept equal to state "active".
An email is one contact per account: importing, adding or a new shop customer with the same
email fills in the existing contact instead of adding a second one.

**Unsubscribes** (`CampaignUnsubscribe`) are the suppression list: an email address that asked
an account (the sender) to stop. Nothing from that account goes to it again, from any list,
until the person subscribes again.

**Templates** (`CampaignTemplate`) are email designs built from blocks (see
services/campaign_render). A template goes draft -> pending (sent for approval) -> approved or
rejected; only approved templates can be sent. Changing an approved template makes it a draft
again. The platform (or a partner) can share approved templates with the accounts below it,
which copy them as a starting point.

**Campaigns** (`Campaign`) send one approved template to an audience (contacts of the sending
account and, for the accounts below it, theirs), now or at a set time. When a campaign starts,
its design is copied, so later template changes don't touch it, and one `CampaignRecipient` row
is made per person: delivery, opens, clicks and unsubscribes are counted there.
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
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

CONTACT_SOURCES = ("shop", "import", "manual", "external")
TEMPLATE_CATEGORIES = ("newsletter", "offer", "launch", "banner", "announcement", "other")
TEMPLATE_STATUSES = ("draft", "pending", "approved", "rejected", "archived")
# draft      being set up
# scheduled  waits for its time (scheduled_at)
# sending    recipients chosen, mails going out in batches
# paused     stopped part-way by hand; resumes from where it stopped
# sent       every recipient handled
# cancelled  stopped for good before or while sending
CAMPAIGN_STATUSES = ("draft", "scheduled", "sending", "paused", "sent", "cancelled")
# queued   waiting for its turn
# sent     our mail server took it; it can still bounce later or land in spam
# failed   the mail server refused it, or there was no mail server
# bounced  it came back: the address does not exist, its mailbox is full, or it was blocked
# skipped  not sent: unsubscribed, no consent, or the address was already in this campaign
RECIPIENT_STATUSES = ("queued", "sent", "failed", "bounced", "skipped")
# Why an email came back (services/campaign_bounces); the first three mean the address is no good.
BOUNCE_KINDS = ("no_address", "no_domain", "disabled", "full", "blocked", "gave_up", "other")
# Where a contact stands as a customer: never bought, a live plan, or plans that ended.
CUSTOMER_STATES = ("none", "active", "expired")


class CampaignContact(TimestampMixin, Base):
    __tablename__ = "campaign_contacts"
    __table_args__ = (
        UniqueConstraint("tenant_id", "email"),
        Index("ix_campaign_contacts_tenant_sub", "tenant_id", "subscribed", "is_active"),
        Index("ix_campaign_contacts_tenant_state", "tenant_id", "customer_state"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The account whose contact this is (whose shop the customer bought from).
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    first_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    last_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True, index=True)
    language: Mapped[str | None] = mapped_column(String(5), nullable=True)
    customer_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="manual")
    subscribed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    consent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    unsubscribed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    unsubscribe_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # The address turned out not to work (an email came back): campaigns leave it out.
    bounced_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    bounce_kind: Mapped[str | None] = mapped_column(String(12), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    customer_state: Mapped[str] = mapped_column(String(8), nullable=False, default="none")
    # When the last plan ended, for state "expired".
    plan_ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Extra values a template can use, e.g. {"plan": "Europe 10 GB"}.
    attributes: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_opened_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_clicked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    emails_sent: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    emails_opened: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    @property
    def full_name(self) -> str:
        return " ".join(x for x in (self.first_name, self.last_name) if x) or ""


class CampaignUnsubscribe(Base):
    """An address that asked an account to stop sending it marketing email."""

    __tablename__ = "campaign_unsubscribes"
    __table_args__ = (UniqueConstraint("tenant_id", "email"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    # The sending account the person unsubscribed from.
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    campaign_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("campaigns.id", ondelete="SET NULL"), nullable=True
    )
    # link (the unsubscribe link), one_click (the mail app's button), admin (by hand)
    via: Mapped[str] = mapped_column(String(10), nullable=False, default="link")
    reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class CampaignTemplate(TimestampMixin, Base):
    __tablename__ = "campaign_templates"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    category: Mapped[str] = mapped_column(String(15), nullable=False, default="newsletter")
    subject: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    preheader: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # {"settings": {...}, "blocks": [{"id", "type", "props"}, ...]}; see campaign_render.Design.
    design: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft", index=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # Approved templates shared with the accounts below, to copy.
    shared: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    copied_from: Mapped[str | None] = mapped_column(String(36), nullable=True)
    submitted_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    submitted_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    reviewed_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    review_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # [{"at", "by", "action", "note"}], newest last: the approval trail.
    history: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class Campaign(TimestampMixin, Base):
    __tablename__ = "campaigns"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The sending account. Its branding and mail server are used.
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    template_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("campaign_templates.id", ondelete="SET NULL"), nullable=True
    )
    template_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    subject: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    preheader: Mapped[str | None] = mapped_column(String(200), nullable=True)
    from_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    reply_to: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Who gets it; see services/campaigns.Audience.
    audience: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="draft", index=True)
    scheduled_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
    # Only for showing the time the way it was entered (e.g. "Europe/Madrid").
    timezone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # How many mails go out per minute at most (protects the mail server's sending limits).
    rate_per_minute: Mapped[int] = mapped_column(Integer, nullable=False, default=120)
    track_opens: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    track_clicks: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Copied from the template when the campaign starts.
    design: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    links: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # The address mails link back to (open, click and unsubscribe), saved when scheduled.
    base_url: Mapped[str | None] = mapped_column(String(300), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    status_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class CampaignRecipient(Base):
    __tablename__ = "campaign_recipients"
    __table_args__ = (
        UniqueConstraint("campaign_id", "email"),
        Index("ix_campaign_recipients_campaign_status", "campaign_id", "status"),
        Index("ix_campaign_recipients_mailbox_sent", "mailbox", "sent_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("campaigns.id", ondelete="CASCADE"), nullable=False
    )
    contact_id: Mapped[str | None] = mapped_column(
        SupplierId,
        ForeignKey("campaign_contacts.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # The account the contact belongs to (may be below the sender).
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False)
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    name: Mapped[str | None] = mapped_column(String(170), nullable=True)
    # Random, unguessable: used in the open, click and unsubscribe links.
    token: Mapped[str] = mapped_column(String(43), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="queued")
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    bounced_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    bounce_kind: Mapped[str | None] = mapped_column(String(12), nullable=True)  # BOUNCE_KINDS
    # The mailbox it went through (services/campaign_limits.mailbox_key), for its daily limit.
    mailbox: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Put off by the receiving server: how often it was tried, and when to try again.
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    next_try_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    opened_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    opens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    clicked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    clicks: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unsubscribed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class CampaignMailbox(Base):
    """A mailbox campaigns go out through that must rest: every campaign using it waits until
    `blocked_until`, then goes on by itself (services/campaign_limits)."""

    __tablename__ = "campaign_mailboxes"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)  # mailbox_key()
    blocked_until: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # daily_cap, limit, busy, down, login, sender
    reason: Mapped[str | None] = mapped_column(String(12), nullable=True)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Rests in a row without a mail going out: each one is longer.
    strikes: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class CampaignBounceBox(TimestampMixin, Base):
    """The mailbox bounced campaign emails come back to, read by services/campaign_bounces.

    Bounces return to the address campaigns are sent from. The mailbox is only looked at: nothing
    in it is changed, marked as read or deleted.
    """

    __tablename__ = "campaign_bounce_boxes"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    reading: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Sign in with the sending server's user name and password (only at the same provider).
    same_login: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    host: Mapped[str | None] = mapped_column(String(253), nullable=True)
    port: Mapped[int | None] = mapped_column(Integer, nullable=True)
    username: Mapped[str | None] = mapped_column(String(254), nullable=True)
    password_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    # How far it was read: the last message number, valid for this mailbox and numbering.
    cursor_box: Mapped[str | None] = mapped_column(String(40), nullable=True)
    uid_validity: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_uid: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_check_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    found: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class CampaignEvent(Base):
    """One open or click, for the timeline and the most clicked links."""

    __tablename__ = "campaign_events"
    __table_args__ = (Index("ix_campaign_events_campaign_kind", "campaign_id", "kind", "at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    campaign_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("campaigns.id", ondelete="CASCADE"), nullable=False
    )
    recipient_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("campaign_recipients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(6), nullable=False)  # open, click, unsub
    link: Mapped[int | None] = mapped_column(Integer, nullable=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class CampaignAsset(Base):
    """An image uploaded for email designs (banners, product shots). Served publicly so mail
    apps can show it."""

    __tablename__ = "campaign_assets"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    file: Mapped[str] = mapped_column(String(80), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    size: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class MarketingMailSettings(TimestampMixin, Base):
    """Marketing's own mail settings for one account (services/marketing_mail).

    Every value is optional: what is left empty comes from the account's main settings (Settings
    > Email for the sending server, Branding for the name, logos and support address). The own
    server is used only while `server_on` is set and it has a host and From address.
    """

    __tablename__ = "marketing_mail_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # Sending server (same fields as mail_settings)
    server_on: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    provider: Mapped[str] = mapped_column(String(20), nullable=False, default="smtp")
    host: Mapped[str | None] = mapped_column(String(253), nullable=True)
    port: Mapped[int | None] = mapped_column(Integer, nullable=True)
    security: Mapped[str | None] = mapped_column(String(10), nullable=True)
    username: Mapped[str | None] = mapped_column(String(254), nullable=True)
    password_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    from_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # Campaign emails per 24 hours; empty: worked out from the server (campaign_limits).
    daily_limit: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_test_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Sender and brand shown in marketing emails
    from_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reply_to: Mapped[str | None] = mapped_column(String(254), nullable=True)
    brand_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    logo_file: Mapped[str | None] = mapped_column(String(80), nullable=True)
    logo_dark_file: Mapped[str | None] = mapped_column(String(80), nullable=True)
    support_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    address: Mapped[str | None] = mapped_column(String(300), nullable=True)
    website: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # App Store / Google Play badges link here when the block has no link of its own.
    app_store_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    play_store_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Footer words of campaign emails (empty: the default in the account's language). The
    # view-in-browser and unsubscribe links always stay; only their words change.
    footer_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    view_text: Mapped[str | None] = mapped_column(String(60), nullable=True)
    unsubscribe_text: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # Leave the "View in your browser" link out of the footer (unsubscribe always stays).
    hide_view_link: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # Leave the "You are receiving this email from ... because ..." line out of the footer.
    hide_reason: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class CampaignSegment(TimestampMixin, Base):
    """Campaign data: a tag built from rules (services/campaign_segments).

    The rules pick contacts by where they stand as customers (registered, eSIM not installed,
    installed, used once, bought again), how long ago they joined or last bought, and the usual
    contact details. Building puts `tag` on every contact that matches and takes it off those
    that no longer do, so campaigns pick the data by its tag. A `live` tag is built again right
    before a campaign counts or sends to it: someone who took the action drops out by itself.
    `offer_code` / `offer` are written into the matching contacts' attributes (offer_code,
    offer), for templates as {{attr_offer_code}} and {{attr_offer}}.
    """

    __tablename__ = "campaign_segments"
    __table_args__ = (
        UniqueConstraint("tenant_id", "tag", name="uq_campaign_segments_tenant_id_tag"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tag: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # services/campaign_segments.Rules
    rules: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    live: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    offer_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    offer: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # Suggested message for campaigns planned from this tag: subject, message, cta, wave, day.
    plan: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Which scenario it came from (campaign_segments.SCENARIOS key), if any.
    scenario: Mapped[str | None] = mapped_column(String(40), nullable=True)
    contacts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    built_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class ExternalContact(TimestampMixin, Base):
    """A person from another system (the app's own user base), one per email per account.

    The other system sends rows of subscriber id, last activity, activity category (where the
    person stopped: registered, eSIM not installed, installed, used, recharged, with how long
    ago) and ICCID. One email can come in several rows (two app accounts, two eSIMs): the row
    furthest along the way to buying again is kept (services/external_contacts.pick), the
    others are listed in `seen`. Each person is also a campaign contact (`contact_id`, source
    "external") tagged "external" and "ext.<category>", so campaigns pick them by tag.
    """

    __tablename__ = "external_contacts"
    __table_args__ = (
        UniqueConstraint("tenant_id", "email", name="uq_external_contacts_tenant_id_email"),
        Index("ix_external_contacts_tenant_category", "tenant_id", "category"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    contact_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("campaign_contacts.id", ondelete="SET NULL"), nullable=True
    )
    # services/external_contacts.CATEGORIES key (lower case), e.g. "not_installed_60_120_days".
    category: Mapped[str] = mapped_column(String(48), nullable=False)
    subscriber_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    iccid: Mapped[str | None] = mapped_column(String(32), nullable=True)
    last_activity_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Rows the other system sent for this email (1 = no duplicate).
    records: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # The rows not kept: [{category, last_activity, subscriber_id, user_id, iccid}].
    seen: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    import_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ExternalContactImport(Base):
    """One load of external contacts (a file or an API call) and what it did."""

    __tablename__ = "external_contact_imports"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    file_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # replace: the file is the whole list (people not in it leave); update: add and change only
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="replace")
    rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    people: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duplicates: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    invalid: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    removed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # People per category after the duplicates were resolved.
    counts: Mapped[dict[str, int]] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
