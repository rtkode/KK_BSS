"""Campaigns: contacts (the marketing master data), audiences, sending, tracking, results.

Who sees and reaches whom follows the account tree: an account works with its own contacts and
those of every account below it (the platform with everyone's). A campaign always goes out from
the account that made it: its branding, its mail server (or the nearest one above, as for every
other email) and its unsubscribe list.

A person is mailed only when they are subscribed (gave consent) in the account that owns the
contact and have not unsubscribed from the sending account. Unsubscribing from a campaign of the
contact's own account also clears their consent there (and on the shop customer).
"""

from __future__ import annotations

import contextlib
import logging
import secrets
import smtplib
import threading
import time
import uuid
from collections import deque
from collections.abc import Iterable, Iterator
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import Select, and_, case, exists, func, insert, or_, select, text, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.core.i18n import DEFAULT_LANGUAGE, account_language, section
from app.models import (
    Campaign,
    CampaignContact,
    CampaignEvent,
    CampaignRecipient,
    CampaignTemplate,
    CampaignUnsubscribe,
    Customer,
    CustomerService,
)
from app.models.base import utcnow
from app.models.campaign import CUSTOMER_STATES
from app.services import campaign_limits as limits
from app.services import campaign_pictures as pictures
from app.services import campaign_render as cr
from app.services import mail, marketing_mail, social_links
from app.services.tenancy import visible_tenant_ids

log = logging.getLogger(__name__)

TICK_S = 30
# Mailboxes served at the same time, so a slow one doesn't hold up the others.
MAILBOXES_AT_ONCE = 4
# One address is tried this often when its server keeps putting it off.
TRIES = 4
# This many emails refused in a row pause the campaign: something is wrong with the email.
REFUSED_IN_A_ROW = 25
LOCK = "kkbss_campaigns"
BATCH_MAX = 1000
# "Too many per second" answers taken in one round before the mailbox rests.
SLOW_DOWNS = 60
TEXTS = {
    "unsubscribe": "Unsubscribe",
    "view": "View in your browser",
    "reason": "You are receiving this email from {sender} because you subscribed to its news.",
    "page_title": "Unsubscribe",
    "page_question": "Stop receiving marketing emails from {sender} at {email}?",
    "page_button": "Unsubscribe",
    "page_reason": "Tell us why (optional)",
    "page_done": "You are unsubscribed. {sender} won't send marketing emails to {email} again.",
    "page_again": "Changed your mind? Subscribe again",
    "page_resubscribed": "Welcome back. You will get emails from {sender} again.",
    "page_unknown": "This link is no longer valid.",
    "copy": "Copy code",
    "copy_title": "Your code",
    "copy_help": "Copy it, then paste it at checkout.",
    "copy_done": "Copied",
    "copy_said": "The code is copied. Paste it at checkout.",
}


def texts(language: str) -> dict[str, str]:
    return {**TEXTS, **{k: str(v) for k, v in section(language, "campaigns").items()}}


# ---------------------------------------------------------------- contacts


def norm_email(email: str) -> str:
    return email.strip().lower()


LIVE_SERVICE = ("pending_kyc", "awaiting_stock", "ready", "active")


def sync_customers(db: Session, tenant_ids: Iterable[uuid.UUID]) -> int:
    """Bring shop customers into the contacts of their account, matched by email: a customer
    whose email is already a contact (imported or added by hand) is linked to it and fills in
    what it lacks, a new one is added (with their consent from checkout). Where each one stands
    as a customer is kept up to date: "active" with a live plan, "expired" once every plan
    ended, "none" if they never bought one. Returns how many contacts were added."""
    ids = list(tenant_ids)
    if not ids:
        return 0
    S = CustomerService
    plans = (
        select(
            S.customer_id.label("customer_id"),
            func.max(case((S.status.in_(LIVE_SERVICE), 1), else_=0)).label("live"),
            func.max(func.coalesce(S.ended_at, S.expires_at)).label("ended"),
        )
        .where(S.tenant_id.in_(ids))
        .group_by(S.customer_id)
        .subquery()
    )
    rows = db.execute(
        select(Customer, CampaignContact, plans.c.live, plans.c.ended)
        .outerjoin(
            CampaignContact,
            and_(
                CampaignContact.tenant_id == Customer.tenant_id,
                CampaignContact.email == Customer.email,
            ),
        )
        .outerjoin(plans, plans.c.customer_id == Customer.id)
        .where(Customer.tenant_id.in_(ids))
    ).all()
    added = 0
    now = utcnow()
    for cust, contact, live, ended in rows:
        if live is None:
            state = "none"
        elif live and cust.status == "active":
            state = "active"
        else:
            state = "expired"
        ended_at = ended if state == "expired" else None
        if contact is None:
            db.add(
                CampaignContact(
                    tenant_id=cust.tenant_id,
                    email=norm_email(cust.email),
                    first_name=cust.first_name,
                    last_name=cust.last_name,
                    phone=cust.phone,
                    country_iso2=cust.country_iso2,
                    customer_id=cust.id,
                    source="shop",
                    subscribed=bool(cust.marketing_opt_in),
                    consent_at=now if cust.marketing_opt_in else None,
                    is_active=state == "active",
                    customer_state=state,
                    plan_ended_at=ended_at,
                    tags=[],
                    attributes={},
                )
            )
            added += 1
            continue
        changes: dict[str, Any] = {}
        for attr, val in (
            ("customer_id", cust.id),
            ("customer_state", state),
            ("is_active", state == "active"),
            ("plan_ended_at", ended_at),
            ("first_name", contact.first_name or cust.first_name),
            ("last_name", contact.last_name or cust.last_name),
            ("phone", contact.phone or cust.phone),
            ("country_iso2", contact.country_iso2 or cust.country_iso2),
        ):
            if getattr(contact, attr) != val:
                changes[attr] = val
        # Consent given at a later checkout counts, unless they unsubscribed by themselves.
        if cust.marketing_opt_in and not contact.subscribed and contact.unsubscribed_at is None:
            changes.update(subscribed=True, consent_at=now)
        for k, v in changes.items():
            setattr(contact, k, v)
    db.flush()
    return added


class Audience(BaseModel):
    """Who a campaign goes to, among the sender's contacts and those of the accounts below."""

    # Accounts whose contacts to include; empty: the sender and every account below it.
    tenant_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    # Kept for campaigns saved before `customer`: "active" is a live plan, "inactive" is not.
    status: str = Field("all", pattern="^(all|active|inactive)$")
    # Where they stand as customers: "none" never bought, "active" live plan, "expired" plan
    # ended. Empty: everyone.
    customer: list[str] = Field(default_factory=list, max_length=3)
    countries: list[str] = Field(default_factory=list, max_length=260)
    tags: list[str] = Field(default_factory=list, max_length=50)
    exclude_tags: list[str] = Field(default_factory=list, max_length=50)
    sources: list[str] = Field(default_factory=list, max_length=4)
    languages: list[str] = Field(default_factory=list, max_length=10)
    # Only these contacts (picked by hand); empty: everyone matching the rest.
    contact_ids: list[str] = Field(default_factory=list, max_length=5000)
    # Which contacts the campaign is built on: "internal" our own (shop customers, imported,
    # added by hand), "external" the people loaded from the other system (Contacts > External
    # contacts, tag "external"), "all" both. A shop customer also in the external list is both.
    contacts: Literal["all", "internal", "external"] = "all"


def audience_scope(db: Session, sender: uuid.UUID, aud: Audience) -> list[uuid.UUID]:
    allowed = set(visible_tenant_ids(db, sender))
    if not aud.tenant_ids:
        return list(allowed)
    return [t for t in aud.tenant_ids if t in allowed]


def _tag_filter(col: Any, tags: list[str]) -> Any:
    return or_(*(func.json_contains(col, func.json_quote(t)) for t in tags))


def audience_query(db: Session, sender: uuid.UUID, aud: Audience) -> Select[Any]:
    """Contacts matching the audience (before consent and the unsubscribe list)."""
    scope = audience_scope(db, sender, aud) or [uuid.uuid4()]
    stmt = select(CampaignContact).where(CampaignContact.tenant_id.in_(scope))
    if aud.status == "active":
        stmt = stmt.where(CampaignContact.is_active.is_(True))
    elif aud.status == "inactive":
        stmt = stmt.where(CampaignContact.is_active.is_(False))
    states = [x for x in aud.customer if x in CUSTOMER_STATES]
    if states:
        stmt = stmt.where(CampaignContact.customer_state.in_(states))
    if aud.countries:
        stmt = stmt.where(CampaignContact.country_iso2.in_([c.upper() for c in aud.countries]))
    if aud.tags:
        stmt = stmt.where(_tag_filter(CampaignContact.tags, aud.tags))
    if aud.exclude_tags:
        stmt = stmt.where(~_tag_filter(CampaignContact.tags, aud.exclude_tags))
    if aud.sources:
        stmt = stmt.where(CampaignContact.source.in_(aud.sources))
    if aud.languages:
        stmt = stmt.where(CampaignContact.language.in_(aud.languages))
    if aud.contact_ids:
        stmt = stmt.where(CampaignContact.id.in_(aud.contact_ids))
    if aud.contacts == "internal":
        stmt = stmt.where(CampaignContact.source != "external")
    elif aud.contacts == "external":
        stmt = stmt.where(_tag_filter(CampaignContact.tags, ["external"]))
    return stmt


def refresh_tags(
    db: Session, sender: uuid.UUID, aud: Audience, older_than: timedelta | None = None
) -> None:
    """Build again the live campaign-data tags the audience uses, so people who took the
    action since (bought, installed, ...) drop out before counting or sending."""
    from app.services import campaign_segments

    campaign_segments.refresh_live(
        db, sender, [*aud.tags, *aud.exclude_tags], older_than=older_than
    )


def suppressed(sender: uuid.UUID) -> Any:
    return exists().where(
        CampaignUnsubscribe.tenant_id == sender, CampaignUnsubscribe.email == CampaignContact.email
    )


@dataclass
class Estimate:
    matching: int
    reachable: int
    not_subscribed: int
    unsubscribed: int
    bounced: int = 0
    by_account: dict[uuid.UUID, int] = field(default_factory=dict)


def estimate(db: Session, sender: uuid.UUID, aud: Audience) -> Estimate:
    sync_customers(db, audience_scope(db, sender, aud))
    refresh_tags(db, sender, aud, older_than=timedelta(minutes=2))
    sub = audience_query(db, sender, aud).subquery()
    supp = exists().where(
        CampaignUnsubscribe.tenant_id == sender, CampaignUnsubscribe.email == sub.c.email
    )
    works = sub.c.bounced_at.is_(None)
    wants = and_(sub.c.subscribed.is_(True), ~supp)
    ok = and_(wants, works)
    row = db.execute(
        select(
            func.count(),
            func.coalesce(func.sum(case((ok, 1), else_=0)), 0),
            func.coalesce(func.sum(case((sub.c.subscribed.is_(False), 1), else_=0)), 0),
            func.coalesce(func.sum(case((and_(sub.c.subscribed.is_(True), supp), 1), else_=0)), 0),
            func.coalesce(func.sum(case((and_(wants, ~works), 1), else_=0)), 0),
        ).select_from(sub)
    ).one()
    by = dict(
        db.execute(
            select(sub.c.tenant_id, func.count())
            .select_from(sub)
            .where(ok)
            .group_by(sub.c.tenant_id)
        )
        .tuples()
        .all()
    )
    return Estimate(int(row[0]), int(row[1]), int(row[2]), int(row[3]), int(row[4]), by)


def unsubscribe(
    db: Session,
    *,
    sender: uuid.UUID,
    email: str,
    via: str,
    reason: str | None,
    campaign_id: str | None = None,
) -> None:
    email = norm_email(email)
    now = utcnow()
    if (
        db.scalar(
            select(CampaignUnsubscribe.id).where(
                CampaignUnsubscribe.tenant_id == sender, CampaignUnsubscribe.email == email
            )
        )
        is None
    ):
        db.add(
            CampaignUnsubscribe(
                tenant_id=sender,
                email=email,
                via=via,
                reason=(reason or None) and reason[:300],
                campaign_id=campaign_id,
            )
        )
    contact = db.scalar(
        select(CampaignContact).where(
            CampaignContact.tenant_id == sender, CampaignContact.email == email
        )
    )
    if contact is not None:
        contact.subscribed = False
        contact.unsubscribed_at = now
        contact.unsubscribe_reason = (reason or None) and reason[:300]
        if contact.customer_id:
            cust = db.get(Customer, contact.customer_id)
            if cust is not None:
                cust.marketing_opt_in = False
    db.flush()


def unsubscribe_many(db: Session, rows: list[tuple[str, uuid.UUID, str, str | None]]) -> int:
    """Unsubscribe many contacts at once (admin action): rows are (contact id, account, email,
    customer id) of subscribed contacts. Same effect as `unsubscribe` for each, in bulk."""
    if not rows:
        return 0
    now = utcnow()
    U = CampaignUnsubscribe
    for i in range(0, len(rows), 2000):
        part = rows[i : i + 2000]
        have = {
            (t, e)
            for t, e in db.execute(
                select(U.tenant_id, U.email).where(
                    U.tenant_id.in_({r[1] for r in part}), U.email.in_({r[2] for r in part})
                )
            )
        }
        new = [
            {"tenant_id": t, "email": e, "via": "admin", "reason": None, "created_at": now}
            for _, t, e, _ in part
            if (t, e) not in have
        ]
        if new:
            db.execute(insert(U), new)
        db.execute(
            update(CampaignContact)
            .where(CampaignContact.id.in_([r[0] for r in part]))
            .values(subscribed=False, unsubscribed_at=now, unsubscribe_reason=None)
        )
        custs = [r[3] for r in part if r[3]]
        if custs:
            db.execute(
                update(Customer).where(Customer.id.in_(custs)).values(marketing_opt_in=False)
            )
    db.flush()
    return len(rows)


def resubscribe(db: Session, *, sender: uuid.UUID, email: str) -> None:
    email = norm_email(email)
    for row in db.scalars(
        select(CampaignUnsubscribe).where(
            CampaignUnsubscribe.tenant_id == sender, CampaignUnsubscribe.email == email
        )
    ):
        db.delete(row)
    contact = db.scalar(
        select(CampaignContact).where(
            CampaignContact.tenant_id == sender, CampaignContact.email == email
        )
    )
    if contact is not None:
        contact.subscribed, contact.unsubscribed_at, contact.unsubscribe_reason = True, None, None
        contact.consent_at = utcnow()
        if contact.customer_id:
            cust = db.get(Customer, contact.customer_id)
            if cust is not None:
                cust.marketing_opt_in = True
    db.flush()


# ---------------------------------------------------------------- templates


def template_design(t: CampaignTemplate) -> cr.Design:
    return cr.Design.model_validate(t.design or {})


def brand(db: Session, tenant_id: uuid.UUID) -> tuple[str, str | None, str]:
    """(name, logo path under /api/v1/media or None, support email) campaign emails of an
    account carry: Marketing > Mail settings, else the account's Branding."""
    b = marketing_mail.brand(db, tenant_id)
    logo = f"/api/v1/media/{b.logo_file}" if b.logo_file else None
    return b.name, logo, b.support_email


def brand_logos(db: Session, tenant_id: uuid.UUID, base: str = "") -> tuple[str | None, str | None]:
    """(light-theme logo, dark-theme logo) addresses campaign emails use, each None when not
    set (marketing's own, else the account's Branding)."""
    b = marketing_mail.brand(db, tenant_id)
    base = base.rstrip("/")

    def url(f: str | None) -> str | None:
        return f"{base}/api/v1/media/{f}" if f else None

    return url(b.logo_file), url(b.logo_dark_file)


def footer_texts(
    db: Session, tenant_id: uuid.UUID, tx: dict[str, str], name: str
) -> dict[str, Any]:
    """The footer words of campaign emails: the account's own (Marketing > Mail settings), else
    the default in its language. The reason line and the view link can be hidden; the
    unsubscribe link is always there."""
    b = marketing_mail.brand(db, tenant_id)
    reason = b.footer_reason or tx["reason"]
    return {
        "reason_text": "" if b.hide_reason else reason.replace("{sender}", name),
        "view_text": "" if b.hide_view_link else (b.view_text or tx["view"]),
        "unsubscribe_text": b.unsubscribe_text or tx["unsubscribe"],
    }


def store_urls(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    """The account's App Store and Google Play links, for badges that have none of their own."""
    b = marketing_mail.brand(db, tenant_id)
    return {"app_store": b.app_store_url, "play_store": b.play_store_url}


def social_urls(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    """The account's own social pages, for social buttons that have no link of their own."""
    return social_links.of(db, tenant_id)


def brand_values(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    """Merge tag values from the marketing brand beyond name and support email."""
    b = marketing_mail.brand(db, tenant_id)
    return {"company_address": b.address, "website": b.website}


def preview_html(
    db: Session,
    tenant_id: uuid.UUID,
    design: cr.Design,
    subject: str,
    preheader: str | None,
    values: dict[str, str] | None = None,
    base: str = "",
) -> str:
    name, _, support = brand(db, tenant_id)
    logo, logo_dark = brand_logos(db, tenant_id, base)
    lang = account_language(db, tenant_id)
    tx = texts(lang)
    page = cr.render(
        design,
        subject=subject,
        preheader=preheader,
        brand_name=name,
        logo_url=logo,
        logo_dark_url=logo_dark,
        copy_text=tx["copy"],
        **footer_texts(db, tenant_id, tx, name),
        lang=lang,
        asset_base=base,
        store_urls=store_urls(db, tenant_id),
        social_urls=social_urls(db, tenant_id),
    )
    sample = {**cr.sample_values(name, support), **brand_values(db, tenant_id)}
    return cr.fill(page.html, {**sample, **(values or {})})


# ---------------------------------------------------------------- campaigns


class CampaignError(ValueError):
    pass


NO_SERVER = (
    "No mail server is set up for this account (Marketing > Mail settings, or Settings > Email)."
)


def new_token() -> str:
    return secrets.token_urlsafe(24)


def start(db: Session, campaign: Campaign) -> int:
    """Copy the design, choose the recipients and start sending. Returns how many will get it."""
    tpl = db.get(CampaignTemplate, campaign.template_id) if campaign.template_id else None
    if tpl is None:
        raise CampaignError("The campaign's template no longer exists.")
    if tpl.status != "approved":
        raise CampaignError("The template must be approved before the campaign can be sent.")
    if marketing_mail.sender(db, campaign.tenant_id) is None:
        raise CampaignError(NO_SERVER)
    design = template_design(tpl)
    aud = Audience.model_validate(campaign.audience or {})
    sync_customers(db, audience_scope(db, campaign.tenant_id, aud))
    refresh_tags(db, campaign.tenant_id, aud)
    rendered = cr.render(
        design, subject=campaign.subject or tpl.subject, track_links=campaign.track_clicks
    )
    campaign.design = {"design": tpl.design, "template_version": tpl.version}
    campaign.links = rendered.links
    campaign.template_name = tpl.name
    if not campaign.subject:
        campaign.subject = tpl.subject
    if campaign.preheader is None:
        campaign.preheader = tpl.preheader
    rows = db.execute(
        audience_query(db, campaign.tenant_id, aud).with_only_columns(
            CampaignContact.id,
            CampaignContact.tenant_id,
            CampaignContact.email,
            CampaignContact.first_name,
            CampaignContact.last_name,
            CampaignContact.subscribed,
            CampaignContact.bounced_at,
            suppressed(campaign.tenant_id).label("supp"),
        )
    ).all()
    seen: set[str] = set()
    people: list[dict[str, Any]] = []
    now = utcnow()
    for cid, tid, email, first, last, subscribed, bounced_at, supp in rows:
        email = norm_email(email)
        if email in seen:
            continue  # the same person in two accounts: one mail
        seen.add(email)
        if not subscribed or supp or bounced_at is not None:
            continue
        nm = " ".join(x for x in (first, last) if x) or None
        people.append(
            {
                "campaign_id": campaign.id,
                "contact_id": cid,
                "tenant_id": tid,
                "email": email,
                "name": nm and nm[:170],
                "token": new_token(),
                "status": "queued",
                "created_at": now,
            }
        )
    for i in range(0, len(people), 1000):
        db.execute(insert(CampaignRecipient), people[i : i + 1000])
    total = len(people)
    campaign.total = total
    campaign.status = "sending" if total else "sent"
    campaign.started_at = now
    if not total:
        campaign.finished_at = now
        campaign.status_note = "Nobody in the audience can be emailed."
    db.flush()
    return total


def _values(
    c: Campaign,
    r: CampaignRecipient,
    contact: CampaignContact | None,
    base: str,
    sender_name: str,
    support: str,
    extra: dict[str, str],
) -> dict[str, str]:
    first = (contact.first_name if contact else None) or ""
    last = (contact.last_name if contact else None) or ""
    v = {
        "first_name": first,
        "last_name": last,
        "name": r.name or "",
        "email": r.email,
        "country": (contact.country_iso2 if contact else None) or "",
        "account_name": sender_name,
        "platform_name": sender_name,
        "support_email": support,
        **extra,
        "year": str(utcnow().year),
        "unsubscribe_url": f"{base}/api/v1/c/u/{r.token}",
        "view_url": f"{base}/api/v1/c/v/{r.token}",
        "__open": f"{base}/api/v1/c/o/{r.token}.gif",
    }
    for i in range(len(c.links or [])):
        v[f"__link_{i}"] = f"{base}/api/v1/c/c/{r.token}/{i}"
    if contact is not None:
        for k, val in (contact.attributes or {}).items():
            v[f"attr_{k}"] = str(val)
    return v


class Pages:
    """A campaign's email ready to be filled in for one person after another."""

    def __init__(self, db: Session, c: Campaign, base: str, *, tracking: bool = True) -> None:
        design = cr.Design.model_validate((c.design or {}).get("design") or {})
        name, _, self.support = brand(db, c.tenant_id)
        logo, logo_dark = brand_logos(db, c.tenant_id, base)
        lang = account_language(db, c.tenant_id)
        tx = texts(lang)
        self.c, self.base = c, base
        self.sender_name = c.from_name or name
        self.extra = brand_values(db, c.tenant_id)
        self.rendered = cr.render(
            design,
            subject=c.subject,
            preheader=c.preheader,
            brand_name=name,
            logo_url=logo,
            logo_dark_url=logo_dark,
            track_links=c.track_clicks and tracking,
            open_pixel=c.track_opens and tracking,
            copy_text=tx["copy"],
            **footer_texts(db, c.tenant_id, tx, name),
            lang=lang,
            asset_base=base,
            store_urls=store_urls(db, c.tenant_id),
            social_urls=social_urls(db, c.tenant_id),
        )

    def page(self, r: CampaignRecipient, contact: CampaignContact | None) -> tuple[str, str, str]:
        """(subject, html, text) for one recipient."""
        values = _values(self.c, r, contact, self.base, self.sender_name, self.support, self.extra)
        return (
            cr.fill(self.c.subject, values, escape=False),
            cr.fill(self.rendered.html, values),
            cr.fill(self.rendered.text, values, escape=False),
        )


def recipient_page(
    db: Session, c: Campaign, r: CampaignRecipient, base: str, *, tracking: bool = True
) -> tuple[str, str, str]:
    """(subject, html, text) for one recipient."""
    contact = db.get(CampaignContact, r.contact_id) if r.contact_id else None
    return Pages(db, c, base, tracking=tracking).page(r, contact)


def campaign_base(db: Session, settings: Settings, c: Campaign) -> str:
    fallback = c.base_url or settings.public_base_url or "http://localhost:8080"
    return mail.base_url(db, settings, c.tenant_id, fallback).rstrip("/")


def _message(
    c: Campaign, r: CampaignRecipient, s: marketing_mail.Sender, settings: Settings,
    pages: Pages, contact: CampaignContact | None,
) -> EmailMessage:  # fmt: skip
    base = pages.base
    subject, page, plain = pages.page(r, contact)
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((c.from_name or s.from_name or pages.sender_name, s.from_email))
    msg["To"] = formataddr((r.name or "", r.email))
    reply = c.reply_to or s.reply_to
    if reply:
        msg["Reply-To"] = reply
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=s.from_email.rsplit("@", 1)[-1])
    msg["List-Unsubscribe"] = f"<{base}/api/v1/c/u/{r.token}>"
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg["Precedence"] = "bulk"
    msg["X-Campaign-Id"] = c.id
    msg.set_content(plain)
    pictures.add_html(msg, settings, page, base, c.base_url)
    return msg


def send_batch(
    db: Session,
    settings: Settings,
    c: Campaign,
    limit: int,
    smtp_factory: Any = None,
    *,
    now: datetime | None = None,
    seconds: float | None = None,
    stop: threading.Event | None = None,
    lanes: int = 1,
) -> int:
    """Send up to `limit` queued mails of a running campaign. Returns how many were handled.

    Each mail is saved as soon as it is out, so progress shows while sending and a restart never
    sends one twice. When the mail server says no more (daily limit, too fast, down, sign-in
    refused) the mailbox rests and everyone left stays queued. With `seconds`, the mails are
    spread evenly over that time and it stops when the time is up or `stop` is set.

    A mail server takes a second or so per email. `lanes` emails are handed over side by side,
    each on its own connection; fewer when the server doesn't allow that many.
    """
    now = now or utcnow()
    sender = marketing_mail.sender(db, c.tenant_id)
    if sender is None:
        c.status, c.status_note = "paused", NO_SERVER
        db.commit()
        return 0
    key = limits.key_of(sender)
    limits_typed = limits.typed_limits(db, sender, c.tenant_id)
    cap = limits.daily_cap(db, sender, c.tenant_id)
    room = limits.room(db, key, cap, now)
    if room.reason:
        if room.reason == "daily_cap" and room.until:
            limits.rest(db, key, "daily_cap", room.until)
        db.commit()
        return 0
    if room.left is not None:
        limit = min(limit, room.left)
    R = CampaignRecipient
    queued = list(
        db.scalars(
            select(R)
            .where(
                R.campaign_id == c.id,
                R.status == "queued",
                or_(R.next_try_at.is_(None), R.next_try_at <= now),
            )
            .order_by(R.id)
            .limit(limit)
        )
    )
    if not queued:
        return 0
    # Last-moment checks: someone may have unsubscribed since the campaign started.
    gone = set(
        db.scalars(
            select(CampaignUnsubscribe.email).where(
                CampaignUnsubscribe.tenant_id == c.tenant_id,
                CampaignUnsubscribe.email.in_([r.email for r in queued]),
            )
        )
    )
    contacts = {
        x.id: x
        for x in db.scalars(
            select(CampaignContact).where(
                CampaignContact.id.in_([r.contact_id for r in queued if r.contact_id])
            )
        )
    }
    pages = Pages(db, c, campaign_base(db, settings, c))
    conn = sender.connection(settings)
    connect = smtp_factory or mail.open_smtp
    c.status_note = None
    db.commit()
    began = time.monotonic()
    gap = seconds / limit if seconds else 0.0
    stop = stop or threading.Event()
    todo = deque(queued)
    # Emails on their way, each over a connection of its own; free connections wait in `idle`.
    # Everything saved is saved here: the threads only talk to the mail server.
    flying: dict[Future[Delivery], CampaignRecipient] = {}
    idle: list[Any] = []
    # The first email goes alone: it shows whether the server lets us in at all.
    proven = halt = False
    handled = sent = taken = 0
    # Told "too many per second" (Amazon SES): a short breath and a little slower, not a rest.
    held_until, slower, told = 0.0, 0.0, 0

    def settle(timeout: float | None = None) -> None:
        """Save how the emails that have finished went, waiting for at least one."""
        nonlocal proven, halt, handled, sent, lanes, held_until, slower, told
        for f in wait(flying, timeout, FIRST_COMPLETED).done:
            r, d = flying.pop(f), f.result()
            if d.smtp is not None:
                idle.append(d.smtp)
            if d.failure is None:
                at = utcnow()
                r.status, r.sent_at, r.error, r.next_try_at = "sent", at, None, None
                r.mailbox = key
                if r.contact_id:
                    db.execute(
                        update(CampaignContact)
                        .where(CampaignContact.id == r.contact_id)
                        .values(last_sent_at=at, emails_sent=CampaignContact.emails_sent + 1)
                        .execution_options(synchronize_session=False)
                    )
                if not proven and not halt:
                    limits.clear(db, key)
                proven = True
                handled += 1
                sent += 1
                db.commit()
                continue
            why = limits.meaning(d.failure)
            said = limits.server_words(d.failure)
            if conn.password:
                said = said.replace(conn.password, "***")
            if d.connecting and proven and (idle or flying):
                # The server takes no more connections at once: go on with the ones there are.
                lanes = len(idle) + len(flying)
                todo.appendleft(r)
                continue
            if proven and not halt and told < SLOW_DOWNS and limits.too_fast(d.failure):
                told += 1
                if time.monotonic() >= held_until:  # those in flight together count once
                    slower = max(slower * 1.5, 0.05)
                held_until = time.monotonic() + 1
                todo.appendleft(r)
                continue
            if why in limits.RESTS:
                if why == "down" and not d.connecting:
                    # Broken off during this email: don't let one email block the rest for ever.
                    _try_later(r, now, said)
                if not halt:
                    limits.refused(db, key, why, now, said)
                    log.warning("Campaign %s waits (%s): %s", c.id, why, said)
                halt = True
                db.commit()
                continue
            if why == "later":
                _try_later(r, now, said)
            else:
                r.status = "failed"
                r.error = ADDRESS_REFUSED if why == "address" else said
            handled += 1
            db.commit()
            if why == "message" and not halt and _refused_in_a_row(db, c):
                c.status = "paused"
                c.status_note = (
                    f"Paused: {REFUSED_IN_A_ROW} emails in a row could not be sent. {said}"[:300]
                )
                halt = True
                db.commit()

    with ThreadPoolExecutor(max(1, lanes), "campaign-lane") as pool:
        try:
            while (todo or flying) and not halt and not stop.is_set():
                if not todo:
                    settle()
                    continue
                due = began + taken * gap if seconds else 0.0
                early = max(due, held_until) - time.monotonic()
                if early > 0:
                    if flying:
                        settle(early)
                    else:
                        stop.wait(early)
                    continue
                if seconds and time.monotonic() - began > seconds:
                    break
                if len(flying) >= (lanes if proven else 1):
                    settle()
                    continue
                # Paused or cancelled by someone meanwhile: stop at once.
                if db.scalar(select(Campaign.status).where(Campaign.id == c.id)) != "sending":
                    break
                # The daily limit was lowered meanwhile: it counts from this email on.
                if (typed := limits.typed_limits(db, sender, c.tenant_id)) != limits_typed:
                    limits_typed, cap = typed, limits.daily_cap(db, sender, c.tenant_id)
                db.commit()  # the next look sees what others saved meanwhile
                if cap is not None and room.used + sent + len(flying) >= cap:
                    if not flying:
                        break
                    settle()
                    continue
                r = todo.popleft()
                taken += 1
                held_until = time.monotonic() + slower
                contact = contacts.get(r.contact_id or "")
                skip = (
                    "Unsubscribed"
                    if r.email in gone
                    else BOUNCED_BEFORE
                    if contact is not None and contact.bounced_at is not None
                    else None
                )
                if skip:
                    r.status, r.error = "skipped", skip
                    handled += 1
                    db.commit()
                    continue
                try:
                    msg = _message(c, r, sender, settings, pages, contact)
                except Exception as exc:
                    done: Future[Delivery] = Future()
                    done.set_result(Delivery(None, exc))
                    flying[done] = r
                    continue
                smtp = idle.pop() if idle else None
                flying[pool.submit(_deliver, connect, conn, smtp, msg)] = r
        finally:
            while flying:  # those already on their way are saved whatever happened
                settle()
            for smtp in idle:
                with contextlib.suppress(Exception):
                    smtp.quit()
    return handled


@dataclass
class Delivery:
    """How handing one email to the mail server went."""

    smtp: Any  # the connection, to use again; None when it is gone
    failure: Exception | None = None
    connecting: bool = False  # it failed before the email was offered


def _deliver(connect: Any, conn: mail.Connection, smtp: Any, msg: EmailMessage) -> Delivery:
    """Runs beside others in its own thread, on its own connection; never touches the database."""
    try:
        smtp = smtp or connect(conn)
    except Exception as exc:
        return Delivery(None, exc, connecting=True)
    try:
        try:
            smtp.send_message(msg)
        except smtplib.SMTPServerDisconnected:
            # Servers end long connections by themselves: sign in again, once.
            smtp = None
            smtp = connect(conn)
            smtp.send_message(msg)
        return Delivery(smtp)
    except Exception as exc:
        if smtp is None:
            return Delivery(None, exc, connecting=True)
        with contextlib.suppress(Exception):
            if limits.meaning(exc) == "down":
                smtp.close()
                smtp = None
            else:
                smtp.rset()
        return Delivery(smtp, exc)


BOUNCED_BEFORE = "An earlier email to this address came back."
ADDRESS_REFUSED = "The server refused the recipient address."


def _try_later(r: CampaignRecipient, now: datetime, said: str) -> None:
    """The receiving side put this email off: try again later, a few times."""
    r.attempts += 1
    r.error = said
    if r.attempts >= TRIES:
        r.status, r.next_try_at = "failed", None
    else:
        r.next_try_at = now + timedelta(minutes=15 * 2 ** (r.attempts - 1))


def _refused_in_a_row(db: Session, c: Campaign) -> bool:
    R = CampaignRecipient
    last = db.execute(
        select(R.status, R.error)
        .where(R.campaign_id == c.id, R.status.in_(("sent", "failed", "bounced")))
        .order_by(R.id.desc())
        .limit(REFUSED_IN_A_ROW)
    ).all()
    return len(last) == REFUSED_IN_A_ROW and all(
        st == "failed" and err != ADDRESS_REFUSED for st, err in last
    )


def retryable(campaign_id: str) -> Any:
    """Emails that failed for another reason than the address itself."""
    R = CampaignRecipient
    return and_(
        R.campaign_id == campaign_id,
        R.status == "failed",
        or_(R.error.is_(None), R.error != ADDRESS_REFUSED),
    )


def finish_if_done(db: Session, c: Campaign) -> None:
    db.refresh(c, ["status"])
    left = db.scalar(
        select(CampaignRecipient.id)
        .where(CampaignRecipient.campaign_id == c.id, CampaignRecipient.status == "queued")
        .limit(1)
    )
    if left is None and c.status == "sending":
        c.status, c.finished_at = "sent", utcnow()
        db.flush()


def start_due(db: Session, now: datetime) -> None:
    """Start the scheduled campaigns whose time has come."""
    for c in list(
        db.scalars(
            select(Campaign).where(Campaign.status == "scheduled", Campaign.scheduled_at <= now)
        )
    ):
        try:
            start(db, c)
        except CampaignError as exc:
            c.status, c.status_note = "paused", str(exc)[:300]
        db.commit()


def per_round(c: Campaign, seconds: float = TICK_S) -> int:
    return max(1, min(BATCH_MAX, int(c.rate_per_minute * seconds / 60)))


def run_due(
    db: Session, settings: Settings, *, now: datetime | None = None, smtp_factory: Any = None
) -> int:
    """One round of the scheduler: start campaigns whose time has come, send the next batch of
    each running campaign. Returns how many mails were handled."""
    now = now or utcnow()
    start_due(db, now)
    handled = 0
    for c in list(db.scalars(select(Campaign).where(Campaign.status == "sending"))):
        handled += send_batch(db, settings, c, per_round(c), smtp_factory, now=now)
        finish_if_done(db, c)
        db.commit()
    return handled


@contextlib.contextmanager
def only_one(database: Database, lock: str = LOCK) -> Iterator[bool]:
    """Campaigns are sent by one process at a time (`lock` names the job). The lock has its own
    connection: MySQL ties it to the connection, and the sending ones change with every commit.
    Lock names count for the whole MySQL server, so the database is part of it: live and
    development can share one."""
    with database.engine.connect() as conn:
        got = bool(
            conn.execute(
                text("SELECT GET_LOCK(CONCAT(:n, SHA1(DATABASE())), 0)"), {"n": lock}
            ).scalar()
        )
        try:
            yield got
        finally:
            if got:
                conn.execute(text("SELECT RELEASE_LOCK(CONCAT(:n, SHA1(DATABASE())))"), {"n": lock})


def send_first(database: Database, settings: Settings, campaign_id: str) -> None:
    """The first batch of a campaign just started, without the scheduler (it is switched off or
    runs elsewhere). Nothing when the scheduler is busy: it takes the campaign by itself."""
    with only_one(database) as mine:
        if not mine:
            return
        with database.session() as db:
            c = db.get(Campaign, campaign_id)
            if c is not None and c.status == "sending":
                send_batch(db, settings, c, per_round(c))
                finish_if_done(db, c)
                db.commit()


class Worker:
    """Sends running campaigns in the background, in rounds of TICK_S seconds. A MySQL named
    lock keeps it to one process. Mailboxes are served side by side, the campaigns of one
    mailbox take turns."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.wake = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="campaigns", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.wake.set()
        self.thread.join(timeout=5)

    def soon(self) -> None:
        """A campaign was just started or resumed: don't wait for the next round."""
        self.wake.set()

    def _loop(self) -> None:
        busy = False
        while True:
            # Straight on while mails are going out: a round spreads them over its own time.
            self.wake.wait(1 if busy else TICK_S)
            self.wake.clear()
            if self.stop.is_set():
                return
            busy = False
            try:
                busy = self.tick() > 0
            except Exception:
                log.exception("Campaign scheduler round failed")

    def tick(self) -> int:
        database: Database = self.state.database
        if not database.configured:
            return 0
        with only_one(database) as mine:
            if not mine:
                return 0
            with database.session() as db:
                start_due(db, utcnow())
                boxes: dict[str, list[str]] = {}
                for c in db.scalars(select(Campaign).where(Campaign.status == "sending")):
                    s = marketing_mail.sender(db, c.tenant_id)
                    boxes.setdefault(limits.key_of(s) if s else "", []).append(c.id)
            if not boxes:
                return 0
            with ThreadPoolExecutor(MAILBOXES_AT_ONCE, "campaign-mail") as pool:
                return sum(pool.map(self._mailbox, boxes.values()))

    def _mailbox(self, ids: list[str]) -> int:
        """A round for the campaigns of one mailbox, each with its share of the time."""
        share = max(5.0, TICK_S / len(ids))
        handled = 0
        for cid in ids:
            if self.stop.is_set():
                break
            try:
                with self.state.database.session() as db:
                    c = db.get(Campaign, cid)
                    if c is None or c.status != "sending":
                        continue
                    s = marketing_mail.sender(db, c.tenant_id)
                    handled += send_batch(
                        db,
                        self.settings,
                        c,
                        per_round(c, share),
                        seconds=share,
                        stop=self.stop,
                        lanes=limits.lanes_of(s) if s else 1,
                    )
                    finish_if_done(db, c)
                    db.commit()
            except Exception:
                log.exception("Campaign %s: sending round failed", cid)
        return handled


# ---------------------------------------------------------------- progress


@dataclass
class Progress:
    sent: int = 0
    failed: int = 0
    skipped: int = 0
    bounced: int = 0
    queued: int = 0
    # Why it stands still, None while mails go out: see campaign_limits, or "retrying" when only
    # addresses put off by their own server are left.
    waiting: str | None = None
    until: datetime | None = None
    error: str | None = None
    per_minute: int = 0  # over the last minutes
    finish_at: datetime | None = None
    daily_cap: int | None = None
    sent_last_day: int = 0


def progress(db: Session, rows: list[Campaign], now: datetime | None = None) -> dict[str, Progress]:
    """How far running campaigns are. Light: the header asks every few seconds."""
    now = now or utcnow()
    out = {c.id: Progress() for c in rows}
    if not rows:
        return out
    R = CampaignRecipient
    for cid, st, n in db.execute(
        select(R.campaign_id, R.status, func.count())
        .where(R.campaign_id.in_(list(out)))
        .group_by(R.campaign_id, R.status)
    ):
        setattr(out[cid], st, int(n))
    sending = [c for c in rows if c.status == "sending"]
    if not sending:
        return out
    # Campaigns sharing a mailbox share its speed and daily limit, others' included.
    keys: dict[uuid.UUID, str] = {}
    sharing: dict[str, int] = {}
    for tid, n in db.execute(
        select(Campaign.tenant_id, func.count())
        .where(Campaign.status == "sending")
        .group_by(Campaign.tenant_id)
    ):
        s = marketing_mail.sender(db, tid)
        if s is not None:
            keys[tid] = limits.key_of(s)
            sharing[keys[tid]] = sharing.get(keys[tid], 0) + int(n)
    for c in sending:
        p = out[c.id]
        s = marketing_mail.sender(db, c.tenant_id)
        if s is None:
            continue
        key = limits.key_of(s)
        room = limits.room(db, key, limits.daily_cap(db, s, c.tenant_id), now)
        p.daily_cap, p.sent_last_day = room.cap, room.used
        p.waiting, p.until, p.error = room.reason, room.until, room.error
        since = max(c.started_at or now, now - timedelta(minutes=3))
        took = max(1.0, (now - since).total_seconds() / 60)
        recent = db.scalar(
            select(func.count()).where(R.mailbox == key, R.sent_at > since, R.campaign_id == c.id)
        )
        p.per_minute = round((recent or 0) / took)
        if p.waiting is None and p.queued and not p.per_minute:
            waiting = (R.campaign_id == c.id, R.status == "queued")
            free = db.scalar(select(R.id).where(*waiting, R.next_try_at.is_(None)).limit(1))
            next_at = db.scalar(select(func.min(R.next_try_at)).where(*waiting))
            if free is not None:
                next_at = None
            if next_at is not None and next_at > now:
                p.waiting, p.until = "retrying", next_at
        n = max(1, sharing.get(key, 1))
        share = limits.Room(
            max(1, room.cap // n) if room.cap else None, room.used // n, room.reason, room.until
        )
        # The speed seen so far says more than the one asked for (servers can be slow).
        fast = p.per_minute if took >= 1.5 and p.per_minute and not p.waiting else None
        p.finish_at = limits.finish_at(p.queued, fast or c.rate_per_minute / n, share, now)
    return out


# ---------------------------------------------------------------- tracking


def by_token(db: Session, token: str) -> CampaignRecipient | None:
    if not token or len(token) > 43:
        return None
    return db.scalar(select(CampaignRecipient).where(CampaignRecipient.token == token))


def track_open(db: Session, r: CampaignRecipient) -> None:
    now = utcnow()
    first = r.opened_at is None
    r.opens += 1
    r.opened_at = r.opened_at or now
    db.add(CampaignEvent(campaign_id=r.campaign_id, recipient_id=r.id, kind="open", at=now))
    if r.contact_id:
        values: dict[str, Any] = {"last_opened_at": now}
        if first:
            values["emails_opened"] = CampaignContact.emails_opened + 1
        db.execute(
            update(CampaignContact).where(CampaignContact.id == r.contact_id).values(**values)
        )
    db.flush()


def track_click(db: Session, r: CampaignRecipient, link: int) -> None:
    now = utcnow()
    r.clicks += 1
    r.clicked_at = r.clicked_at or now
    if r.opened_at is None:  # images off: a click means it was opened
        r.opened_at, r.opens = now, max(r.opens, 1)
    db.add(
        CampaignEvent(campaign_id=r.campaign_id, recipient_id=r.id, kind="click", link=link, at=now)
    )
    if r.contact_id:
        db.execute(
            update(CampaignContact)
            .where(CampaignContact.id == r.contact_id)
            .values(last_clicked_at=now)
        )
    db.flush()


# ---------------------------------------------------------------- results


@dataclass
class Stats:
    total: int = 0
    queued: int = 0
    sent: int = 0
    failed: int = 0
    skipped: int = 0
    opened: int = 0
    clicked: int = 0
    unsubscribed: int = 0
    opens: int = 0
    clicks: int = 0
    bounced: int = 0

    @property
    def delivered(self) -> int:
        return self.sent

    @property
    def delivery_rate(self) -> float:
        done = self.sent + self.failed + self.bounced
        return round(100 * self.sent / done, 1) if done else 0.0

    def rate(self, part: int) -> float:
        return round(100 * part / self.sent, 1) if self.sent else 0.0


def stats(db: Session, campaign_ids: list[str]) -> dict[str, Stats]:
    if not campaign_ids:
        return {}
    R = CampaignRecipient
    rows = db.execute(
        select(
            R.campaign_id,
            func.count(),
            func.sum(case((R.status == "queued", 1), else_=0)),
            func.sum(case((R.status == "sent", 1), else_=0)),
            func.sum(case((R.status == "failed", 1), else_=0)),
            func.sum(case((R.status == "skipped", 1), else_=0)),
            func.sum(case((R.opened_at.is_not(None), 1), else_=0)),
            func.sum(case((R.clicked_at.is_not(None), 1), else_=0)),
            func.sum(case((R.unsubscribed_at.is_not(None), 1), else_=0)),
            func.coalesce(func.sum(R.opens), 0),
            func.coalesce(func.sum(R.clicks), 0),
            func.sum(case((R.status == "bounced", 1), else_=0)),
        )
        .where(R.campaign_id.in_(campaign_ids))
        .group_by(R.campaign_id)
    ).all()
    return {r[0]: Stats(*(int(x or 0) for x in r[1:])) for r in rows}


def timeline(db: Session, campaign_id: str, hours: int = 72) -> list[tuple[datetime, int, int]]:
    """Opens and clicks per hour since the campaign started."""
    c = db.get(Campaign, campaign_id)
    if c is None or c.started_at is None:
        return []
    end = c.started_at + timedelta(hours=hours)
    hour = func.date_format(CampaignEvent.at, "%Y-%m-%d %H:00:00")
    rows = db.execute(
        select(hour, CampaignEvent.kind, func.count())
        .where(
            CampaignEvent.campaign_id == campaign_id,
            CampaignEvent.at <= end,
        )
        .group_by(hour, CampaignEvent.kind)
        .order_by(hour)
    ).all()
    buckets: dict[str, list[int]] = {}
    for h, kind, n in rows:
        b = buckets.setdefault(h, [0, 0])
        b[0 if kind == "open" else 1] += int(n)
    return [(datetime.fromisoformat(h), v[0], v[1]) for h, v in sorted(buckets.items())]


def top_links(db: Session, c: Campaign) -> list[tuple[str, int, int]]:
    """(link, clicks, people) most clicked first."""
    rows = db.execute(
        select(
            CampaignEvent.link, func.count(), func.count(func.distinct(CampaignEvent.recipient_id))
        )
        .where(CampaignEvent.campaign_id == c.id, CampaignEvent.kind == "click")
        .group_by(CampaignEvent.link)
        .order_by(func.count().desc())
    ).all()
    links = c.links or []
    return [
        (links[i] if i is not None and 0 <= i < len(links) else "?", int(n), int(p))
        for i, n, p in rows
    ]


def language_of(db: Session, tenant_id: uuid.UUID) -> str:
    return account_language(db, tenant_id) or DEFAULT_LANGUAGE
