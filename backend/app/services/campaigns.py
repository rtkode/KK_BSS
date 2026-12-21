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
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import Select, and_, case, exists, func, or_, select, text, update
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
from app.services import campaign_pictures as pictures
from app.services import campaign_render as cr
from app.services import mail, marketing_mail
from app.services.tenancy import visible_tenant_ids

log = logging.getLogger(__name__)

TICK_S = 30
LOCK = "kkbss_campaigns"
BATCH_MAX = 500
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
    by_account: dict[uuid.UUID, int] = field(default_factory=dict)


def estimate(db: Session, sender: uuid.UUID, aud: Audience) -> Estimate:
    sync_customers(db, audience_scope(db, sender, aud))
    refresh_tags(db, sender, aud, older_than=timedelta(minutes=2))
    sub = audience_query(db, sender, aud).subquery()
    supp = exists().where(
        CampaignUnsubscribe.tenant_id == sender, CampaignUnsubscribe.email == sub.c.email
    )
    ok = and_(sub.c.subscribed.is_(True), ~supp)
    row = db.execute(
        select(
            func.count(),
            func.coalesce(func.sum(case((ok, 1), else_=0)), 0),
            func.coalesce(func.sum(case((sub.c.subscribed.is_(False), 1), else_=0)), 0),
            func.coalesce(func.sum(case((and_(sub.c.subscribed.is_(True), supp), 1), else_=0)), 0),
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
    return Estimate(int(row[0]), int(row[1]), int(row[2]), int(row[3]), by)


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
        unsubscribe_text=tx["unsubscribe"],
        view_text=tx["view"],
        reason_text=tx["reason"].format(sender=name),
        lang=lang,
        asset_base=base,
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
            suppressed(campaign.tenant_id).label("supp"),
        )
    ).all()
    seen: set[str] = set()
    total = 0
    now = utcnow()
    for cid, tid, email, first, last, subscribed, supp in rows:
        email = norm_email(email)
        if email in seen:
            continue  # the same person in two accounts: one mail
        seen.add(email)
        if not subscribed or supp:
            continue
        nm = " ".join(x for x in (first, last) if x) or None
        db.add(
            CampaignRecipient(
                campaign_id=campaign.id,
                contact_id=cid,
                tenant_id=tid,
                email=email,
                name=nm and nm[:170],
                token=new_token(),
                status="queued",
                created_at=now,
            )
        )
        total += 1
    campaign.total = total
    campaign.status = "sending" if total else "sent"
    campaign.started_at = now
    if not total:
        campaign.finished_at = now
        campaign.status_note = "Nobody in the audience can be emailed."
    db.flush()
    return total


@dataclass
class Prepared:
    recipient_id: int
    message: EmailMessage


def _values(
    db: Session,
    c: Campaign,
    r: CampaignRecipient,
    contact: CampaignContact | None,
    base: str,
    sender_name: str,
    support: str,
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
        **brand_values(db, c.tenant_id),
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


def recipient_page(
    db: Session, c: Campaign, r: CampaignRecipient, base: str, *, tracking: bool = True
) -> tuple[str, str, str]:
    """(subject, html, text) for one recipient."""
    snap = (c.design or {}).get("design") or {}
    design = cr.Design.model_validate(snap)
    name, _, support = brand(db, c.tenant_id)
    logo, logo_dark = brand_logos(db, c.tenant_id, base)
    lang = account_language(db, c.tenant_id)
    tx = texts(lang)
    rendered = cr.render(
        design,
        subject=c.subject,
        preheader=c.preheader,
        brand_name=name,
        logo_url=logo,
        logo_dark_url=logo_dark,
        track_links=c.track_clicks and tracking,
        open_pixel=c.track_opens and tracking,
        unsubscribe_text=tx["unsubscribe"],
        view_text=tx["view"],
        reason_text=tx["reason"].format(sender=name),
        lang=lang,
        asset_base=base,
    )
    contact = db.get(CampaignContact, r.contact_id) if r.contact_id else None
    values = _values(db, c, r, contact, base, c.from_name or name, support)
    return (
        cr.fill(c.subject, values, escape=False),
        cr.fill(rendered.html, values),
        cr.fill(rendered.text, values, escape=False),
    )


def campaign_base(db: Session, settings: Settings, c: Campaign) -> str:
    fallback = c.base_url or settings.public_base_url or "http://localhost:8080"
    return mail.base_url(db, settings, c.tenant_id, fallback).rstrip("/")


def send_batch(
    db: Session, settings: Settings, c: Campaign, limit: int, smtp_factory: Any = None
) -> int:
    """Send up to `limit` queued mails of a running campaign. Returns how many were handled."""
    queued = list(
        db.scalars(
            select(CampaignRecipient)
            .where(
                CampaignRecipient.campaign_id == c.id,
                CampaignRecipient.status == "queued",
            )
            .order_by(CampaignRecipient.id)
            .limit(limit)
        )
    )
    if not queued:
        return 0
    sender = marketing_mail.sender(db, c.tenant_id)
    now = utcnow()
    if sender is None:
        for r in queued:
            r.status, r.error = "failed", "No mail server is set up."
        db.flush()
        return len(queued)
    # Last-moment checks: someone may have unsubscribed since the campaign started.
    gone = set(
        db.scalars(
            select(CampaignUnsubscribe.email).where(
                CampaignUnsubscribe.tenant_id == c.tenant_id,
                CampaignUnsubscribe.email.in_([r.email for r in queued]),
            )
        )
    )
    base = campaign_base(db, settings, c)
    name, _, _ = brand(db, c.tenant_id)
    from_name = c.from_name or sender.from_name or name
    conn = sender.connection(settings)
    smtp: Any = None
    try:
        smtp = (smtp_factory or mail.open_smtp)(conn)
    except Exception as exc:  # the server is down: try again next round
        c.status_note = mail._friendly(exc, conn)[:300]
        db.flush()
        return 0
    handled = 0
    try:
        for r in queued:
            if r.email in gone:
                r.status, r.error = "skipped", "Unsubscribed"
                handled += 1
                continue
            try:
                subject, page, plain = recipient_page(db, c, r, base)
                msg = EmailMessage()
                msg["Subject"] = subject
                msg["From"] = formataddr((from_name, sender.from_email))
                msg["To"] = formataddr((r.name or "", r.email))
                reply = c.reply_to or sender.reply_to
                if reply:
                    msg["Reply-To"] = reply
                msg["Date"] = formatdate(localtime=False)
                msg["Message-ID"] = make_msgid(domain=sender.from_email.rsplit("@", 1)[-1])
                msg["List-Unsubscribe"] = f"<{base}/api/v1/c/u/{r.token}>"
                msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
                msg["Precedence"] = "bulk"
                msg["X-Campaign-Id"] = c.id
                msg.set_content(plain)
                pictures.add_html(msg, settings, page, base)
                smtp.send_message(msg)
                r.status, r.sent_at, r.error = "sent", utcnow(), None
            except (
                smtplib.SMTPRecipientsRefused,
                smtplib.SMTPSenderRefused,
                smtplib.SMTPDataError,
            ) as exc:
                r.status, r.error = "failed", mail._friendly(exc, conn)[:300]
            except smtplib.SMTPServerDisconnected:
                break  # leave the rest queued for the next round
            except Exception as exc:
                r.status, r.error = "failed", str(exc)[:300]
            handled += 1
    finally:
        with contextlib.suppress(Exception):
            smtp.quit()
    sent_ids = [r.contact_id for r in queued if r.status == "sent" and r.contact_id]
    if sent_ids:
        db.execute(
            update(CampaignContact)
            .where(CampaignContact.id.in_(sent_ids))
            .values(last_sent_at=now, emails_sent=CampaignContact.emails_sent + 1)
        )
    c.status_note = None
    db.flush()
    return handled


def finish_if_done(db: Session, c: Campaign) -> None:
    left = db.scalar(
        select(func.count()).where(
            CampaignRecipient.campaign_id == c.id, CampaignRecipient.status == "queued"
        )
    )
    if not left and c.status == "sending":
        c.status, c.finished_at = "sent", utcnow()
        db.flush()


def run_due(
    db: Session, settings: Settings, *, now: datetime | None = None, smtp_factory: Any = None
) -> int:
    """One round of the scheduler: start campaigns whose time has come, send the next batch of
    each running campaign. Returns how many mails were handled."""
    now = now or utcnow()
    for c in db.scalars(
        select(Campaign).where(Campaign.status == "scheduled", Campaign.scheduled_at <= now)
    ):
        try:
            start(db, c)
        except CampaignError as exc:
            c.status, c.status_note = "paused", str(exc)[:300]
        db.flush()
    handled = 0
    for c in db.scalars(select(Campaign).where(Campaign.status == "sending")):
        per_round = max(1, min(BATCH_MAX, c.rate_per_minute * TICK_S // 60))
        handled += send_batch(db, settings, c, per_round, smtp_factory)
        finish_if_done(db, c)
    return handled


class Worker:
    """Runs the scheduler every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        import threading

        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="campaigns", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.tick()
            except Exception:
                log.exception("Campaign scheduler round failed")

    def tick(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                run_due(db, self.settings)
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})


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

    @property
    def delivered(self) -> int:
        return self.sent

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
