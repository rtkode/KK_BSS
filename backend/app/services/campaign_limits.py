"""How much a mailbox may send, and what to do when a mail server says "enough".

Mail servers limit bulk sending. Gmail allows 2,000 emails per rolling 24 hours for a Google
Workspace mailbox (500 for a trial or a free gmail.com one) and then refuses everything, the
sign-in codes and receipts sent from the same mailbox too, for up to 24 hours. So:

- campaigns stop below the limit (`daily_cap`), which leaves room for the everyday emails;
- when the server still says no, the mailbox rests (`CampaignMailbox`) and nobody in the
  campaign is marked as failed: sending goes on by itself where it stopped.

A mailbox is a server plus its user name; accounts and campaigns that share it share its limit.
"""

from __future__ import annotations

import hashlib
import math
import re
import smtplib
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import CampaignMailbox, CampaignRecipient
from app.models.campaign import MarketingMailSettings
from app.services import marketing_mail

DAY = timedelta(hours=24)
GMAIL_HOSTS = ("smtp.gmail.com", "smtp.googlemail.com")
MAILBOX_HOSTS = (*GMAIL_HOSTS, "smtp.office365.com", "smtp-mail.outlook.com", "smtp.mail.yahoo.com")
MAILBOX_LANES = 3
BULK_LANES = 20
FREE_GMAIL = ("gmail.com", "googlemail.com")
# (Gmail's limit, campaigns' share on a mailbox of their own, share when everyday emails
# go through the same mailbox)
GMAIL_FREE = (500, 450, 350)
GMAIL_WORKSPACE = (2000, 1800, 1500)
# After the daily limit, wait until this many emails fit again instead of going one by one.
RESUME_ROOM = 50
# Minutes to rest, longer each time in a row.
RESTS = {
    "limit": (60, 120, 240, 360),
    "busy": (5, 10, 20, 40, 60),
    "down": (1, 2, 5, 10, 15, 30),
    "login": (15, 30, 60),
    "sender": (15, 30, 60),
}

_LIMIT = re.compile(
    r"\b5\.4\.5\b|daily.{0,40}(?:limit|quota)|(?:sending|message|submission) ?(?:limit|quota)"
    r"|limit for sending",
    re.I | re.S,
)
_BUSY = re.compile(
    r"too many (?!recipients)|rate.{0,12}(?:limit|exceeded)|throttl|unusual rate"
    r"|\b4\.7\.(?:0|28)\b|concurrent connections",
    re.I | re.S,
)
_TOO_FAST = re.compile(r"maximum sending rate|sending rate exceeded", re.I)
_CONFIG = re.compile(r"relay|authenticat|not permitted|not allowed to send", re.I)


def mailbox_key(host: str, username: str | None, from_email: str) -> str:
    who = (username or from_email).strip().lower()
    return hashlib.sha1(f"{host.strip().lower()}|{who}".encode(), usedforsecurity=False).hexdigest()


def key_of(s: marketing_mail.Sender) -> str:
    return mailbox_key(s.host, s.username, s.from_email)


def kind_of(s: marketing_mail.Sender) -> str:
    """gmail (a free mailbox), workspace (Google Workspace) or other."""
    if s.host.strip().lower() not in GMAIL_HOSTS:
        return "other"
    who = (s.username or s.from_email).strip().lower()
    return "gmail" if who.rsplit("@", 1)[-1] in FREE_GMAIL else "workspace"


def lanes_of(s: marketing_mail.Sender) -> int:
    """How many emails may be handed to the server at the same moment. Mailbox providers allow
    few connections per mailbox; bulk services and own servers take more."""
    return MAILBOX_LANES if s.host.strip().lower() in MAILBOX_HOSTS else BULK_LANES


def automatic_cap(db: Session, s: marketing_mail.Sender, tenant_id: uuid.UUID) -> int | None:
    kind = kind_of(s)
    if kind == "other":
        return None
    _, own, shared = GMAIL_FREE if kind == "gmail" else GMAIL_WORKSPACE
    return shared if shares_everyday_mail(db, s, tenant_id) else own


def shares_everyday_mail(db: Session, s: marketing_mail.Sender, tenant_id: uuid.UUID) -> bool:
    """True when sign-in codes and receipts go out through the same mailbox."""
    if not s.marketing:
        return True
    main = marketing_mail.main_sender(db, tenant_id)
    return main is not None and mailbox_key(main.host, main.username, main.from_email) == key_of(s)


def typed_limits(
    db: Session, s: marketing_mail.Sender, tenant_id: uuid.UUID
) -> dict[uuid.UUID, int | None]:
    """The limits typed in for the account and for the one whose server it uses, as saved now."""
    M = MarketingMailSettings
    rows = db.execute(
        select(M.tenant_id, M.daily_limit).where(M.tenant_id.in_({tenant_id, s.tenant_id}))
    )
    return {tid: limit for tid, limit in rows}


def daily_cap(db: Session, s: marketing_mail.Sender, tenant_id: uuid.UUID) -> int | None:
    """Campaign emails the mailbox may send per 24 hours; None: no limit known. An account using
    the server of an account above it can set less than that account allows, not more."""

    typed = typed_limits(db, s, tenant_id)
    mine = typed.get(tenant_id)
    if s.tenant_id == tenant_id:
        return mine or automatic_cap(db, s, tenant_id)
    above = typed.get(s.tenant_id) or automatic_cap(db, s, tenant_id)
    both = [x for x in (mine, above) if x]
    return min(both) if both else None


def sent_last_day(db: Session, key: str, now: datetime) -> int:
    R = CampaignRecipient
    return int(db.scalar(select(func.count()).where(R.mailbox == key, R.sent_at > now - DAY)) or 0)


@dataclass
class Room:
    """What a mailbox may send right now."""

    cap: int | None
    used: int
    reason: str | None = None  # why it rests, None: free to send
    until: datetime | None = None
    error: str | None = None

    @property
    def left(self) -> int | None:
        return None if self.cap is None else max(0, self.cap - self.used)


def room(db: Session, key: str, cap: int | None, now: datetime) -> Room:
    used = sent_last_day(db, key, now)
    box = db.get(CampaignMailbox, key, populate_existing=True)
    if box is not None and box.blocked_until and box.blocked_until > now:
        if box.reason != "daily_cap":
            return Room(cap, used, box.reason, box.blocked_until, box.error)
        # The limit may have been raised since: only the numbers count.
        if cap is not None and cap - used < min(RESUME_ROOM, cap):
            return Room(cap, used, "daily_cap", box.blocked_until)
    if cap is not None and used >= cap:
        return Room(cap, used, "daily_cap", _room_again(db, key, cap, now))
    return Room(cap, used)


def _room_again(db: Session, key: str, cap: int, now: datetime) -> datetime:
    """When enough of the last 24 hours' emails are over a day old to go on."""
    R = CampaignRecipient
    keep = cap - min(RESUME_ROOM, cap)  # this many may still count by then
    at = db.scalar(
        select(R.sent_at)
        .where(R.mailbox == key, R.sent_at > now - DAY)
        .order_by(R.sent_at.desc())
        .offset(keep)
        .limit(1)
    )
    return (at or now) + DAY


def rest(db: Session, key: str, reason: str, until: datetime, error: str | None = None) -> None:
    box = db.get(CampaignMailbox, key)
    if box is None:
        box = CampaignMailbox(id=key, strikes=0)
        db.add(box)
    box.reason, box.blocked_until = reason, until
    box.error = (error or None) and error[:300]
    db.flush()


def refused(db: Session, key: str, reason: str, now: datetime, error: str | None) -> datetime:
    """The server refused to go on: rest, longer each time in a row."""
    box = db.get(CampaignMailbox, key)
    strikes = box.strikes if box is not None and box.reason == reason else 0
    steps = RESTS[reason]
    until = now + timedelta(minutes=steps[min(strikes, len(steps) - 1)])
    rest(db, key, reason, until, error)
    db.get_one(CampaignMailbox, key).strikes = strikes + 1
    db.flush()
    return until


def clear(db: Session, key: str) -> None:
    """Free to send again (a mail went out, or someone asked to try now)."""
    box = db.get(CampaignMailbox, key)
    if box is not None and (box.blocked_until or box.strikes):
        box.blocked_until = box.reason = box.error = None
        box.strikes = 0
        db.flush()


# ---------------------------------------------------------------- what a refusal means


def _detail(exc: smtplib.SMTPException) -> tuple[int, str]:
    code: int
    msg: bytes | str
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        code, msg = next(iter(exc.recipients.values()), (550, b""))
    elif isinstance(exc, smtplib.SMTPResponseException):
        code, msg = exc.smtp_code, exc.smtp_error
    else:
        return 0, str(exc)
    return int(code), msg.decode("utf-8", "replace") if isinstance(msg, bytes) else str(msg)


def meaning(exc: Exception) -> str:
    """What to do about an error while sending.

    The mailbox must rest: limit (daily limit reached), busy (too fast), down (no connection),
    login (user name or password refused), sender (From address or relaying refused).
    About this one email: later (try this address again later), address (no such address),
    message (this email was refused).
    """
    if isinstance(exc, smtplib.SMTPServerDisconnected):
        return "down"
    if isinstance(exc, (smtplib.SMTPResponseException, smtplib.SMTPRecipientsRefused)):
        code, said = _detail(exc)
        if _LIMIT.search(said):
            return "limit"
        if code == 421 or _BUSY.search(said):
            return "busy"
        if isinstance(exc, smtplib.SMTPAuthenticationError):
            return "login"
        if isinstance(exc, smtplib.SMTPRecipientsRefused):
            if 400 <= code < 500:
                return "later"
            return "sender" if _CONFIG.search(said) else "address"
        if isinstance(exc, smtplib.SMTPSenderRefused):
            if 400 <= code < 500:
                return "busy"
            return "message" if code == 552 else "sender"
        if isinstance(exc, smtplib.SMTPDataError):
            return "later" if 400 <= code < 500 else "message"
        return "down"  # refused while connecting
    if isinstance(exc, OSError):
        return "down"
    return "message"


def too_fast(exc: Exception) -> bool:
    """More per second than the server takes, but welcome a moment later (Amazon SES)."""
    return isinstance(exc, smtplib.SMTPException) and bool(_TOO_FAST.search(_detail(exc)[1]))


def server_words(exc: Exception) -> str:
    """The server's own answer in one line, for the person to look up."""
    code, said = _detail(exc) if isinstance(exc, smtplib.SMTPException) else (0, str(exc))
    line = " ".join(said.split())
    return (f"{code} {line}" if code else line)[:300]


# ---------------------------------------------------------------- when it will be done


def finish_at(waiting: int, per_minute: float, r: Room, now: datetime) -> datetime | None:
    """When the last of `waiting` emails goes out, at this speed and daily limit."""
    if per_minute <= 0:
        return None

    def minutes(n: int) -> timedelta:
        return timedelta(minutes=n / per_minute)

    if r.cap is None:
        return max(now, r.until or now) + minutes(waiting)
    first = r.left or 0
    start = now
    if r.reason:
        start = max(now, r.until or now)
        first = r.cap if r.reason == "daily_cap" else first
    if waiting <= first:
        return start + minutes(waiting)
    rest_ = waiting - first
    days = math.ceil(rest_ / r.cap)
    return start + DAY * days + minutes(rest_ - (days - 1) * r.cap)
