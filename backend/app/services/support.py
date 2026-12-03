"""Support tickets: raising them, who handles them, replies, statuses, time limits, escalation
and the customer's rating. The models are in app/models/support.py; what the system suggests to
fix a ticket is in services/support_assist.

Who handles an account's tickets: the account itself while Support tickets is on for it and the
account above hasn't taken its complaints over; otherwise the nearest account above that does.
"""

from __future__ import annotations

import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    ChatConversation,
    Customer,
    CustomerService,
    StoreOrder,
    SupportCategory,
    SupportSettings,
    SupportTicket,
    SupportTicketEvent,
    Tenant,
    User,
)
from app.models.base import utcnow
from app.models.platform import UserStatus
from app.models.support import OPEN_STATUSES, TICKET_PRIORITIES
from app.services import fulfilment as ful
from app.services import sessions
from app.services import support_assist as assist
from app.services.tenancy import ancestor_ids
from app.services.tenants import module_enabled

log = logging.getLogger(__name__)

MODULE = "service"
PART = "service.tickets"
PAGE_PATH = "/store-api/v1/support/page"
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
Send = ful.Send

# name, kind, description, subcategories, priority, first reply (min), fix (min)
DEFAULT_CATEGORIES: tuple[tuple[str, str, str, tuple[str, ...], str, int, int], ...] = (
    (
        "Network and coverage",
        "network",
        "No signal, can't connect, roaming",
        ("No signal", "Connects but no internet", "Wrong network", "Calls or texts"),
        "high",
        60,
        480,
    ),
    (
        "Data and speed",
        "data",
        "Slow data, data used up",
        ("Slow data", "Data used up", "Data stopped"),
        "normal",
        120,
        720,
    ),
    (
        "eSIM and QR code",
        "esim",
        "QR code not received, can't install, deleted eSIM",
        ("QR code not received", "Can't scan or install", "eSIM deleted", "New phone"),
        "high",
        60,
        480,
    ),
    (
        "Activation",
        "activation",
        "eSIM not active yet, identity check",
        ("Not active", "Identity check"),
        "normal",
        120,
        1440,
    ),
    (
        "Billing and payments",
        "billing",
        "Charged twice, payment failed, invoice",
        ("Charged twice", "Payment failed", "Invoice or receipt", "Wrong amount"),
        "normal",
        240,
        2880,
    ),
    (
        "Refund",
        "refund",
        "Money back, cancel an order",
        ("Not used", "Didn't work", "Bought by mistake"),
        "normal",
        240,
        4320,
    ),
    (
        "Plans and top-ups",
        "plan",
        "Buy more data, renew, change plan",
        ("Top-up", "Renewal", "Change plan"),
        "low",
        480,
        2880,
    ),
    (
        "Account and sign-in",
        "account",
        "Sign-in codes, email change",
        ("Can't sign in", "Change email"),
        "low",
        480,
        2880,
    ),
    ("Something else", "other", "Anything else", (), "normal", 480, 4320),
)
BUMP = {"low": "normal", "normal": "high", "high": "urgent", "urgent": "urgent"}


class TicketError(ValueError):
    pass


# ---------------------------------------------------------------- settings and categories


def settings_for(db: Session, tenant_id: uuid.UUID) -> SupportSettings:
    row = db.get(SupportSettings, tenant_id)
    if row is None:
        row = SupportSettings(
            tenant_id=tenant_id,
            handled_by="self",
            auto_assign="least_busy",
            escalate=True,
            escalate_up_level=0,
            escalation_minutes=240,
            auto_close_days=3,
            ask_rating=True,
            email_customer=True,
            chatbot_tickets=True,
        )
        db.add(row)
        db.flush()
    return row


def categories(db: Session, tenant_id: uuid.UUID) -> list[SupportCategory]:
    """The account's categories; the defaults are written the first time."""
    rows = list(
        db.scalars(
            select(SupportCategory)
            .where(SupportCategory.tenant_id == tenant_id)
            .order_by(SupportCategory.sort_order, SupportCategory.name)
        )
    )
    if rows:
        return rows
    for i, (name, kind, desc, subs, prio, first, fix) in enumerate(DEFAULT_CATEGORIES):
        rows.append(
            SupportCategory(
                tenant_id=tenant_id,
                name=name,
                kind=kind,
                description=desc,
                subcategories=list(subs),
                keywords=[],
                priority=prio,
                first_response_minutes=first,
                resolve_minutes=fix,
                visible=True,
                active=True,
                sort_order=i,
            )
        )
    db.add_all(rows)
    db.flush()
    return rows


def tickets_on(db: Session, tenant_id: uuid.UUID) -> bool:
    return module_enabled(db, tenant_id, MODULE, PART)


def handles_own(db: Session, tenant_id: uuid.UUID) -> bool:
    if not tickets_on(db, tenant_id):
        return False
    row = db.get(SupportSettings, tenant_id)
    return row is None or row.handled_by == "self"


def handler_for(db: Session, tenant_id: uuid.UUID) -> uuid.UUID:
    """The account that works this account's tickets (see the module docstring)."""
    chain = [tenant_id, *ancestor_ids(db, tenant_id)]
    for tid in chain:
        if handles_own(db, tid):
            return tid
    return chain[-1]


def handler_above(db: Session, tenant_id: uuid.UUID) -> uuid.UUID | None:
    """The handler above an account (for escalating out of it), or None at the top."""
    above = ancestor_ids(db, tenant_id)
    for tid in above:
        if tickets_on(db, tid):
            return tid
    return None


# ---------------------------------------------------------------- events


def event(
    db: Session,
    t: SupportTicket,
    kind: str,
    body: str | None = None,
    author: str | None = None,
    *,
    public: bool = False,
    data: dict[str, object] | None = None,
) -> SupportTicketEvent:
    e = SupportTicketEvent(
        ticket_id=t.id, kind=kind, body=body, author=author, public=public, data=data or {}
    )
    db.add(e)
    t.updated_at = utcnow()
    db.flush()
    return e


def events(db: Session, t: SupportTicket, *, public_only: bool = False) -> list[SupportTicketEvent]:
    q = select(SupportTicketEvent).where(SupportTicketEvent.ticket_id == t.id)
    if public_only:
        q = q.where(SupportTicketEvent.public.is_(True))
    return list(db.scalars(q.order_by(SupportTicketEvent.created_at, SupportTicketEvent.id)))


# ---------------------------------------------------------------- customer emails


@dataclass
class Mail:
    send: Send
    base_url: str


def ticket_url(t: SupportTicket, base_url: str) -> str:
    return f"{base_url.rstrip('/')}{PAGE_PATH}?t={t.number}&k={t.access_key}"


def _email(db: Session, mail: Mail | None, t: SupportTicket, key: str, message: str) -> None:
    if mail is None or not settings_for(db, t.handler_tenant_id).email_customer:
        return
    shop = db.get(Tenant, t.tenant_id)
    from app.models import Storefront

    sf = db.get(Storefront, t.tenant_id)
    values = {
        "shop_name": (sf.display_name if sf else None) or (shop.name if shop else ""),
        "ticket_number": t.number,
        "ticket_subject": t.subject,
        "status": t.status.replace("_", " "),
        "message": message,
        "ticket_url": ticket_url(t, mail.base_url),
    }
    name = (t.customer_name or t.customer_email.split("@", 1)[0]).split(" ")[0]
    try:
        mail.send(t.tenant_id, key, [(t.customer_email, name)], values)
    except Exception:
        log.exception("Could not queue ticket email %s", key)


# ---------------------------------------------------------------- raising a ticket


def new_number(db: Session) -> str:
    while True:
        n = "T-" + "".join(secrets.choice(ALPHABET) for _ in range(6))
        if db.scalar(select(SupportTicket.id).where(SupportTicket.number == n)) is None:
            return n


def _due(t: SupportTicket, cat: SupportCategory | None) -> None:
    now = t.created_at or utcnow()
    first = cat.first_response_minutes if cat else 480
    fix = cat.resolve_minutes if cat else 4320
    # Urgent and high tickets get shorter limits than the category's.
    factor = {"urgent": 0.25, "high": 0.5}.get(t.priority, 1.0)
    t.first_response_due = now + timedelta(minutes=max(5, int(first * factor)))
    t.resolve_due = now + timedelta(minutes=max(15, int(fix * factor)))
    t.next_escalation_at = t.first_response_due


def create(
    db: Session,
    *,
    tenant_id: uuid.UUID,
    email: str,
    subject: str,
    description: str,
    channel: str,
    name: str | None = None,
    phone: str | None = None,
    category_id: str | None = None,
    subcategory: str | None = None,
    priority: str | None = None,
    customer_id: str | None = None,
    service_id: str | None = None,
    order_number: str | None = None,
    conversation_id: str | None = None,
    country: str | None = None,
    device: str | None = None,
    actor: str | None = None,
    mail: Mail | None = None,
) -> SupportTicket:
    email = email.strip().lower()
    subject = " ".join(subject.split())[:200] or description.strip()[:80] or "Support request"
    text = f"{subject}\n{description}"
    cats = categories(db, tenant_id)
    cat = next((c for c in cats if c.id == category_id), None) if category_id else None
    kind = cat.kind if cat else None
    if cat is None:
        guess = assist.classify(text, cats)
        cat, kind = guess.category, guess.kind
        subcategory = subcategory or guess.subcategory
    customer = db.get(Customer, customer_id) if customer_id else None
    if customer is None:
        customer = db.scalar(
            select(Customer).where(Customer.tenant_id == tenant_id, Customer.email == email)
        )
    order = None
    if order_number:
        order = db.scalar(
            select(StoreOrder).where(
                StoreOrder.tenant_id == tenant_id, StoreOrder.number == order_number.strip().upper()
            )
        )
        if order is not None and customer is None and order.customer_id:
            customer = db.get(Customer, order.customer_id)
    service = db.get(CustomerService, service_id) if service_id else None
    if service is not None and (customer is None or service.customer_id != customer.id):
        service = None
    if service is None and order is not None and customer is not None:
        service = next((s for s in customer.services if s.order_id == order.id), None)
    if service is None:
        service = assist.pick_service(customer, text)
    if country is None and customer is not None:
        country = customer.last_ip_country
    prio = priority if priority in TICKET_PRIORITIES else None
    if prio is None:
        prio = assist.higher(cat.priority if cat else "normal", assist.urgency(text))
    now = utcnow()
    t = SupportTicket(
        number=new_number(db),
        tenant_id=tenant_id,
        handler_tenant_id=handler_for(db, tenant_id),
        customer_id=customer.id if customer else None,
        customer_email=email,
        customer_name=(name or "").strip()[:120]
        or (" ".join(x for x in (customer.first_name, customer.last_name) if x) if customer else "")
        or None,
        customer_phone=(phone or (customer.phone if customer else None) or None),
        service_id=service.id if service else None,
        order_id=order.id if order else (service.order_id if service else None),
        conversation_id=conversation_id,
        category_id=cat.id if cat else None,
        kind=kind or "other",
        subcategory=(subcategory or None),
        subject=subject,
        description=description.strip()[:10000] or subject,
        country_iso2=(country or "").upper()[:2] or None,
        device=(device or "").strip()[:80] or None,
        priority=prio,
        status="new",
        channel=channel,
        access_key=secrets.token_urlsafe(24)[:32],
        tags=[],
        created_by=actor,
        last_customer_at=now if channel != "agent" else None,
        unread=1 if channel != "agent" else 0,
    )
    t.created_at = now
    db.add(t)
    _due(t, cat)
    db.flush()
    event(
        db,
        t,
        "created",
        t.description,
        actor or t.customer_name or email,
        public=True,
        data={"channel": channel, "category": cat.name if cat else None, "priority": prio},
    )
    auto_assign(db, t)
    if prio == "urgent":
        _alert(db, t, "warning", f"Urgent ticket {t.number}: {t.subject}", t.description[:300])
    _email(db, mail, t, "customer_ticket_opened", t.description[:1000])
    return t


def _alert(db: Session, t: SupportTicket, severity: str, title: str, detail: str | None) -> None:
    from app.services import service_monitor

    service_monitor.raise_alert(
        db,
        t.handler_tenant_id,
        "ticket",
        severity,
        title,
        detail,
        f"ticket:{t.id}:{t.escalation_level}:{severity}",
        conversation_id=t.conversation_id,
        data={"ticket_id": t.id, "number": t.number},
    )


# ---------------------------------------------------------------- people


def agents(db: Session, tenant_id: uuid.UUID) -> list[User]:
    """Active users of the account who can work tickets."""
    out = []
    for u in db.scalars(
        select(User).where(User.tenant_id == tenant_id, User.status == UserStatus.ACTIVE)
    ):
        if "tickets.work" in sessions.user_permissions(db, u):
            out.append(u)
    return sorted(out, key=lambda u: u.full_name.lower())


def open_load(db: Session, user_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not user_ids:
        return {}
    rows = db.execute(
        select(SupportTicket.assignee_id, func.count())
        .where(SupportTicket.assignee_id.in_(user_ids), SupportTicket.status.in_(OPEN_STATUSES))
        .group_by(SupportTicket.assignee_id)
    ).all()
    return {uid: int(n) for uid, n in rows if uid is not None}


def assign(db: Session, t: SupportTicket, user: User | None, actor: str | None) -> None:
    before = t.assignee_name
    t.assignee_id = user.id if user else None
    t.assignee_name = user.full_name if user else None
    event(db, t, "assign", None, actor or "System", data={"from": before, "to": t.assignee_name})


def auto_assign(db: Session, t: SupportTicket) -> None:
    s = settings_for(db, t.handler_tenant_id)
    if s.auto_assign == "off":
        return
    people = agents(db, t.handler_tenant_id)
    if not people:
        return
    if s.auto_assign == "round_robin":
        ids = [u.id for u in people]
        i = ids.index(s.last_assigned_id) + 1 if s.last_assigned_id in ids else 0
        pick = people[i % len(people)]
    else:
        load = open_load(db, [u.id for u in people])
        pick = min(people, key=lambda u: (load.get(u.id, 0), u.full_name.lower()))
    s.last_assigned_id = pick.id
    assign(db, t, pick, None)


# ---------------------------------------------------------------- working a ticket


def _shift(t: SupportTicket, delta: timedelta) -> None:
    for f in ("first_response_due", "resolve_due", "next_escalation_at"):
        v: datetime | None = getattr(t, f)
        if v is not None:
            setattr(t, f, v + delta)


def _resume(t: SupportTicket) -> None:
    """Leaving "waiting for customer": the time waited doesn't count."""
    if t.waiting_since is not None:
        delta = utcnow() - t.waiting_since
        t.paused_seconds += int(delta.total_seconds())
        _shift(t, delta)
        t.waiting_since = None
    if t.next_escalation_at is None and t.status in ("new", "open"):
        t.next_escalation_at = (
            t.first_response_due if t.first_response_at is None else t.resolve_due
        )


def set_status(
    db: Session,
    t: SupportTicket,
    to: str,
    actor: str,
    *,
    resolution: str | None = None,
    fix_key: str | None = None,
    mail: Mail | None = None,
) -> None:
    if to == t.status:
        return
    before = t.status
    now = utcnow()
    t.status = to
    if before == "waiting_customer":
        _resume(t)
    if to == "waiting_customer":
        t.waiting_since = now
        t.next_escalation_at = None
    elif to == "open":
        if before in ("resolved", "closed"):
            t.reopened += 1
            t.resolved_at = t.closed_at = None
            t.resolve_due = now + (
                t.resolve_due - t.created_at if t.resolve_due else timedelta(days=1)
            )
            t.next_escalation_at = t.resolve_due
        _resume(t)
    elif to == "resolved":
        if not (resolution or "").strip():
            raise TicketError("Say how it was solved.")
        t.resolved_at = now
        t.next_escalation_at = None
        t.resolution = resolution.strip()[:5000] if resolution else None
        t.fix_key = (fix_key or "")[:40] or None
        if t.first_response_at is None:
            t.first_response_at = now
    elif to == "closed":
        t.closed_at = now
        t.next_escalation_at = None
        t.resolved_at = t.resolved_at or now
    event(
        db,
        t,
        "status",
        resolution if to == "resolved" else None,
        actor,
        public=to in ("resolved", "closed", "open") and before != "new",
        data={"from": before, "to": to, "fix": t.fix_key},
    )
    if to == "resolved":
        _email(db, mail, t, "customer_ticket_resolved", t.resolution or "")


def reply(
    db: Session,
    t: SupportTicket,
    body: str,
    user: User | None,
    *,
    internal: bool = False,
    then: str | None = None,
    mail: Mail | None = None,
) -> SupportTicketEvent:
    """A message to the customer, or an internal note. `then` is the status to move to."""
    body = body.strip()
    if not body:
        raise TicketError("Write a message.")
    who = user.full_name if user else "Support"
    now = utcnow()
    e = event(db, t, "note" if internal else "reply", body, who, public=not internal)
    t.unread = 0
    if not internal:
        t.last_agent_at = now
        if t.first_response_at is None:
            t.first_response_at = now
            if t.status in ("new", "open") and t.escalation_level == 0:
                t.next_escalation_at = t.resolve_due
        if t.assignee_id is None and user is not None:
            assign(db, t, user, user.full_name)
        _email(db, mail, t, "customer_ticket_reply", body)
        _to_chat(db, t, body, who)
    if then and then != t.status:
        set_status(db, t, then, who, mail=mail)
    elif t.status == "new" and user is not None:
        set_status(db, t, "open", who)
    return e


def _to_chat(db: Session, t: SupportTicket, body: str, who: str) -> None:
    """If the chat the ticket came from is still open, the reply shows there too."""
    if not t.conversation_id:
        return
    conv = db.get(ChatConversation, t.conversation_id)
    if conv is None or conv.status == "closed":
        return
    from app.services import service_bot as sb

    sb.add_message(db, conv, "agent", f"[{t.number}] {body}", {"ticket": t.number}, author=who)
    conv.agent_unread = (conv.agent_unread or 0) + 1


def customer_message(db: Session, t: SupportTicket, body: str) -> SupportTicketEvent:
    body = body.strip()[:5000]
    if not body:
        raise TicketError("Write a message.")
    if t.status == "closed" and t.closed_at and t.closed_at < utcnow() - timedelta(days=30):
        raise TicketError("This ticket was closed a while ago: please open a new one.")
    e = event(db, t, "customer", body, t.customer_name or t.customer_email, public=True)
    t.last_customer_at = utcnow()
    t.unread += 1
    if t.status in ("waiting_customer", "resolved", "closed"):
        set_status(db, t, "open", t.customer_name or t.customer_email)
    return e


def rate(db: Session, t: SupportTicket, rating: int, comment: str | None) -> None:
    if t.status not in ("resolved", "closed"):
        raise TicketError("You can rate the ticket once it's solved.")
    if not 1 <= rating <= 5:
        raise TicketError("Choose 1 to 5 stars.")
    t.rating = rating
    t.rating_comment = (comment or "").strip()[:1000] or None
    t.rated_at = utcnow()
    event(
        db,
        t,
        "rating",
        t.rating_comment,
        t.customer_name or t.customer_email,
        public=True,
        data={"rating": rating},
    )
    if rating <= 2:
        _alert(
            db,
            t,
            "warning",
            f"Low rating on ticket {t.number}: {rating}★",
            t.rating_comment or t.subject,
        )
    if t.status == "resolved":
        set_status(db, t, "closed", t.customer_name or t.customer_email)


def run_fix(
    db: Session,
    settings: Settings,
    send: Send,
    t: SupportTicket,
    key: str,
    service_id: str,
    user: User,
) -> str:
    if key not in assist.ACTIONS:
        raise TicketError("Unknown action.")
    s = db.get(CustomerService, service_id)
    if s is None or s.customer_id != t.customer_id:
        raise TicketError("That eSIM isn't this customer's.")
    try:
        msg = assist.run_action(db, settings, send, s, key, user.email)
    except assist.ActionError as e:
        event(db, t, "action", str(e), user.full_name, data={"action": key, "ok": False})
        raise TicketError(str(e)) from None
    event(
        db, t, "action", msg, user.full_name, data={"action": key, "ok": True, "service_id": s.id}
    )
    if t.status == "new":
        set_status(db, t, "open", user.full_name)
    if t.assignee_id is None:
        assign(db, t, user, user.full_name)
    return msg


# ---------------------------------------------------------------- the clock (monitor)


def escalate(db: Session, t: SupportTicket, reason: str) -> None:
    s = settings_for(db, t.handler_tenant_id)
    now = utcnow()
    t.escalation_level += 1
    t.escalated_at = now
    t.breached = True
    old_prio = t.priority
    t.priority = BUMP.get(t.priority, "high")
    t.next_escalation_at = now + timedelta(minutes=max(15, s.escalation_minutes))
    event(
        db,
        t,
        "escalated",
        reason,
        "System",
        data={"level": t.escalation_level, "priority": [old_prio, t.priority]},
    )
    if t.escalation_level == 1 and s.team_lead_id and s.team_lead_id != t.assignee_id:
        lead = db.get(User, s.team_lead_id)
        if lead is not None and lead.status == UserStatus.ACTIVE:
            assign(db, t, lead, "System")
    if s.escalate_up_level and t.escalation_level >= s.escalate_up_level:
        up = handler_above(db, t.handler_tenant_id)
        if up is not None and up != t.handler_tenant_id:
            before = db.get(Tenant, t.handler_tenant_id)
            t.handler_tenant_id = up
            after = db.get(Tenant, up)
            event(
                db,
                t,
                "handler",
                None,
                "System",
                data={"from": before.name if before else None, "to": after.name if after else None},
            )
            t.assignee_id = t.assignee_name = None
            auto_assign(db, t)
    level = "critical" if t.escalation_level >= 2 or t.priority == "urgent" else "warning"
    _alert(
        db,
        t,
        level,
        f"Ticket {t.number} is overdue (level {t.escalation_level})",
        f"{reason} {t.subject}",
    )


def tick(db: Session) -> int:
    """Escalate overdue tickets and close resolved ones nobody came back to. Returns how many
    tickets changed."""
    now = utcnow()
    n = 0
    for t in db.scalars(
        select(SupportTicket).where(
            SupportTicket.status.in_(("new", "open")),
            SupportTicket.next_escalation_at.is_not(None),
            SupportTicket.next_escalation_at <= now,
        )
    ):
        if not settings_for(db, t.handler_tenant_id).escalate:
            t.breached = True
            t.next_escalation_at = None
            continue
        reason = "Nobody replied in time." if t.first_response_at is None else "Not solved in time."
        escalate(db, t, reason)
        n += 1
    for t in db.scalars(
        select(SupportTicket).where(
            SupportTicket.status == "resolved", SupportTicket.resolved_at.is_not(None)
        )
    ):
        days = settings_for(db, t.handler_tenant_id).auto_close_days
        if days and t.resolved_at and t.resolved_at <= now - timedelta(days=days):
            set_status(db, t, "closed", "System")
            n += 1
    db.flush()
    return n


# ---------------------------------------------------------------- from the chatbot


def from_chat(
    db: Session, conv: ChatConversation, text: str, *, mail: Mail | None = None
) -> SupportTicket:
    """A ticket from a chat: the visitor's recent messages describe it."""
    from app.models import ChatMessage

    msgs = list(
        db.scalars(
            select(ChatMessage)
            .where(ChatMessage.conversation_id == conv.id, ChatMessage.role == "visitor")
            .order_by(ChatMessage.seq.desc())
            .limit(6)
        )
    )
    lines = [m.body for m in reversed(msgs) if len(m.body) > 3]
    words = [x for x in lines if not assist._has(fold_text(x), "ticket")] or lines or [text]
    # The message that says most clearly what's wrong, else the first one.
    ranked = sorted(
        enumerate(words), key=lambda iw: (-sum(assist.kind_scores(iw[1]).values()), iw[0])
    )
    subject = ranked[0][1][:120]
    return create(
        db,
        tenant_id=conv.tenant_id,
        email=conv.email or "",
        subject=subject,
        description="\n".join(lines) or text,
        channel="chatbot",
        name=conv.name,
        customer_id=conv.customer_id if conv.verified_by else None,
        conversation_id=conv.id,
        country=conv.country_iso2,
        mail=mail,
    )


def fold_text(s: str) -> str:
    from app.services import service_bot as sb

    return sb.fold(s)
