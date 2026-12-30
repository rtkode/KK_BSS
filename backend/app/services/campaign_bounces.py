"""Campaign emails that come back.

"Sent" only means our mail server took the email. When the address doesn't exist the news comes
later, as a message from "Mail Delivery Subsystem" to the address the campaign was sent from.
Here that mailbox is read (IMAP), and each such message is matched to the email it is about:

- the recipient becomes "bounced", with the reason and the other server's own words;
- when the address itself is no good (DEAD) its contact is marked too, and campaigns leave it out.
  A full mailbox or a blocked email says nothing about the address, so those people stay in.

The mailbox is opened read-only: nothing is changed, marked as read or deleted, and only the
senders and types of new messages are looked at; just the delivery reports are opened.

A message counts only when it carries the secret unsubscribe link our email had in it, so a made-up
report can't mark somebody else's address. That also finds the bounces of campaigns sent before
this was switched on, up to LOOK_BACK days.
"""

from __future__ import annotations

import contextlib
import email
import hashlib
import imaplib
import logging
import re
import socket
import ssl
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from email.message import Message
from email.utils import parseaddr
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    Campaign,
    CampaignBounceBox,
    CampaignContact,
    CampaignRecipient,
    Tenant,
)
from app.models.base import utcnow
from app.services import campaigns, mail, marketing_mail
from app.services.tenancy import visible_tenant_ids

log = logging.getLogger(__name__)

LOCK = "kkbss_bounces"
EVERY_S = 300
# After a failed check (wrong password, server down), wait this long before the next.
RETRY = timedelta(hours=1)
LOOK_BACK = timedelta(days=14)
# Messages looked at per check, and the size read of a report (the returned email's pictures and
# attachments come last and aren't needed).
PER_CHECK = 5000
CHUNK = 200
READ_BYTES = 256 * 1024
TIMEOUT = 20

# The address itself doesn't work: don't send to it again.
DEAD = ("no_address", "no_domain", "disabled")

# Where the mailbox of a sending server is read. Only here is the sending password reused.
IMAP_OF = {
    "smtp.gmail.com": "imap.gmail.com",
    "smtp.googlemail.com": "imap.gmail.com",
    "smtp.office365.com": "outlook.office365.com",
    "smtp-mail.outlook.com": "outlook.office365.com",
}


def imap_host(smtp_host: str) -> str | None:
    """The reading server that goes with a sending server, None when it can't be told."""
    host = smtp_host.strip().lower()
    if host in IMAP_OF:
        return IMAP_OF[host]
    if host.startswith("smtp."):
        return "imap." + host.removeprefix("smtp.")
    return host if host.startswith("mail.") else None


# ---------------------------------------------------------------- reading a delivery report


@dataclass
class Bounce:
    email: str | None  # the address that failed
    token: str  # the recipient's secret, from the unsubscribe link of the returned email
    kind: str
    said: str


_TOKEN = re.compile(r"/api/v1/c/u/([A-Za-z0-9_-]{20,43})")
_CODE = re.compile(r"(?<![\d.])([245])\.(\d{1,3})\.(\d{1,3})(?![\d.]*\d)")
_REFUSED = re.compile(r"\b5\.\d{1,3}\.\d{1,3}\b|\b55[0-6]\b")
_NO_DOMAIN = re.compile(
    r"nxdomain|domain name not found|no such domain|unrouteable|bad destination (?:host|system)"
    r"|(?:domain|host)(?: name)?[^.]{0,80}(?:not found|does ?n[o']t exist|unknown)"
    r"|name or service not known|does not accept (?:e?mail|messages)",
    re.I,
)
_FULL = re.compile(
    r"quota|(?:mailbox|inbox)[^.]{0,30}full|out of storage|insufficient storage", re.I
)
_DISABLED = re.compile(
    r"(?:account|mailbox|user)[^.]{0,40}(?:disabled|inactive|suspended|deactivated|closed)", re.I
)
_BLOCKED = re.compile(r"spam|block(?:ed|list)|blacklist|reputation|dmarc|unauthenticated", re.I)
_NO_ADDRESS = re.compile(
    r"(?:no such|unknown|invalid) (?:user|recipient|mailbox|address|local)"
    r"|(?:user|recipient|address|mailbox|account)[^.]{0,80}"
    r"(?:unknown|not found|not exist|n't exist|n't be found|not listed|unavailable)"
    r"|5\.4\.1\b.{0,20}recipient address rejected",
    re.I | re.S,
)


def why(status: str, said: str) -> str:
    """Which of BOUNCE_KINDS it is, from the status code and the server's own words."""
    codes = _CODE.findall(said) or _CODE.findall(status)
    code = ".".join(codes[0]) if codes else ""
    detail = code[2:]
    if detail == "2.2" or _FULL.search(said):
        return "full"
    if detail.startswith("7.") or _BLOCKED.search(said):
        return "blocked"
    if detail in ("1.1", "1.3", "1.6"):
        return "no_address"
    if detail in ("1.2", "1.10") or _NO_DOMAIN.search(said):
        return "no_domain"
    if code.startswith("4"):
        return "gave_up"  # tried for days: the address may still be right
    if detail == "2.1" or _DISABLED.search(said):
        return "disabled"
    if _NO_ADDRESS.search(said):
        return "no_address"
    return "other"


def _clean(value: Any) -> str:
    """A header as one line, a "rfc822;" or "smtp;" in front taken off."""
    line = " ".join(str(value or "").split())
    return re.sub(r"^[\w-]+\s*;\s*", "", line)


def _address(value: Any) -> str | None:
    addr = parseaddr(_clean(value))[1].strip().lower()
    return addr if "@" in addr else None


def _text(part: Message) -> str:
    data = part.get_payload(decode=True)
    return data.decode("utf-8", "replace") if isinstance(data, bytes) else ""


def _origin(msg: Message, raw: bytes) -> str | None:
    """The token of the email that came back, None when it isn't a campaign email."""
    for part in msg.walk():
        inner: Message | None = None
        kind = part.get_content_type()
        if kind == "message/rfc822" and part.is_multipart():
            inner = part.get_payload(0)  # type: ignore[assignment]
        elif kind == "text/rfc822-headers":
            inner = email.message_from_string(_text(part))
        if inner is None:
            continue
        link = re.sub(r"\s", "", str(inner.get("List-Unsubscribe") or ""))
        m = _TOKEN.search(link)
        return m.group(1) if m else None
    # Some servers paste the returned email into the text instead of attaching it.
    body = raw.replace(b"=\r\n", b"").replace(b"=\n", b"").decode("utf-8", "replace")
    m = _TOKEN.search(body)
    return m.group(1) if m else None


def parse(raw: bytes) -> list[Bounce]:
    """What a delivery report says, empty when it isn't about a failed campaign email. "Still
    trying" notices are left out: the final one follows."""
    msg = email.message_from_bytes(raw)
    token = _origin(msg, raw)
    if token is None:
        return []
    out: list[Bounce] = []
    report = False
    for part in msg.walk():
        if part.get_content_type() != "message/delivery-status":
            continue
        report = True
        groups = part.get_payload()
        for g in groups if isinstance(groups, list) else []:
            if not isinstance(g, Message):
                continue
            to = g.get("Original-Recipient") or g.get("Final-Recipient")
            if not to or not str(g.get("Action") or "").strip().lower().startswith("failed"):
                continue
            status = _clean(g.get("Status"))
            said = _clean(g.get("Diagnostic-Code"))
            out.append(Bounce(_address(to), token, why(status, said), (said or status)[:300]))
    if report:
        return out
    # Older mail servers (Exim, qmail) write it in words only.
    failed = _address(str(msg.get("X-Failed-Recipients") or "").split(",")[0])
    first = next((p for p in msg.walk() if p.get_content_type() == "text/plain"), None)
    words = _text(first) if first is not None else ""
    # What the report says comes before the returned email, whose words mean nothing here.
    words = re.split(r"\n-{3,}|\n[\w-]+: .*\n[\w-]+: ", words, maxsplit=1)[0]
    refused = _REFUSED.search(words)
    if failed is None and refused is None:
        return []
    line = next((x.strip() for x in words.splitlines() if _REFUSED.search(x)), "")
    kind = why("", " ".join(words.split()))
    return [Bounce(failed, token, kind, line[:300])]


# ---------------------------------------------------------------- the mailbox


@dataclass
class Box:
    host: str
    port: int
    username: str
    password: str

    @property
    def key(self) -> str:
        return hashlib.sha256(f"{self.host}|{self.username}".lower().encode()).hexdigest()[:40]


class BoxError(RuntimeError):
    pass


Opener = Callable[[Box], imaplib.IMAP4]


def open_imap(box: Box) -> imaplib.IMAP4:
    """Connect; always encrypted (port 143 switches to it before signing in)."""
    context = ssl.create_default_context()
    if box.port == 143:
        conn = imaplib.IMAP4(box.host, box.port, timeout=TIMEOUT)
        conn.starttls(ssl_context=context)
        return conn
    return imaplib.IMAP4_SSL(box.host, box.port, ssl_context=context, timeout=TIMEOUT)


def _friendly(exc: Exception, box: Box, signed_in: bool) -> str:
    if isinstance(exc, BoxError):
        return str(exc)
    if isinstance(exc, imaplib.IMAP4.abort):
        return "The mail server ended the connection. Try again in a few minutes."
    if isinstance(exc, imaplib.IMAP4.error) and not signed_in:
        hint = ""
        if "gmail" in box.host or "google" in box.host:
            hint = (
                " For Gmail, use an app password, and check that IMAP is allowed for the account"
                " (Google Workspace: Admin console > Gmail > End user access)."
            )
        elif "office365" in box.host or "outlook" in box.host:
            hint = " Microsoft 365 no longer allows reading a mailbox with a password."
        return "The mailbox refused the user name or password." + hint
    if isinstance(exc, ssl.SSLError):
        return "Secure connection failed. Check the port (993, or 143 with STARTTLS)."
    if isinstance(exc, socket.gaierror):
        return f"Can't find the server {box.host}."
    if isinstance(exc, TimeoutError):
        return "The server didn't answer in time. Check the host, port and firewall."
    if isinstance(exc, ConnectionRefusedError):
        return "The server refused the connection. Check the host and port."
    msg = str(exc) or type(exc).__name__
    if box.password:
        msg = msg.replace(box.password, "***")
    return msg[:300]


@contextlib.contextmanager
def _inbox(box: Box, opener: Opener | None) -> Any:
    """The inbox, opened so that nothing in it can change. Errors come out as BoxError."""
    conn: imaplib.IMAP4 | None = None
    signed_in = False
    try:
        conn = (opener or open_imap)(box)
        conn.login(box.username, box.password)
        signed_in = True
        ok, _ = conn.select("INBOX", readonly=True)
        if ok != "OK":
            raise BoxError("The mailbox has no inbox that can be read.")
        yield conn
    except Exception as exc:
        raise BoxError(_friendly(exc, box, signed_in)) from None
    finally:
        if conn is not None:
            with contextlib.suppress(Exception):
                conn.logout()


def test_box(box: Box, opener: Opener | None = None) -> None:
    with _inbox(box, opener):
        pass


def _uids(conn: imaplib.IMAP4, *criteria: str) -> list[int]:
    ok, data = conn.uid("SEARCH", *criteria)
    if ok != "OK":
        raise BoxError("The mailbox can't be searched.")
    return sorted(int(x) for x in b" ".join(d for d in data if d).split())


def _fetch(conn: imaplib.IMAP4, uids: list[int], what: str) -> dict[int, bytes]:
    ok, data = conn.uid("FETCH", ",".join(map(str, uids)), f"(UID {what})")
    if ok != "OK":
        raise BoxError("The mailbox can't be read.")
    out: dict[int, bytes] = {}
    for n, item in enumerate(data):
        if not isinstance(item, tuple):
            continue
        # The number comes before the text or, with some servers, right after it.
        after = data[n + 1] if n + 1 < len(data) and isinstance(data[n + 1], bytes) else b""
        m = re.search(rb"\bUID (\d+)", item[0]) or re.search(rb"\bUID (\d+)", after)
        if m:
            out[int(m.group(1))] = item[1]
    return out


_DAEMON = re.compile(r"^(?:mailer-daemon|postmaster|mail-daemon|microsoftexchange\w*)$", re.I)


def looks_like_report(head: bytes) -> bool:
    m = email.message_from_bytes(head)
    kind = str(m.get("Content-Type") or "").lower()
    sender = parseaddr(str(m.get("From") or ""))[1].split("@")[0]
    return (
        "delivery-status" in kind
        or m.get("X-Failed-Recipients") is not None
        or bool(_DAEMON.match(sender))
    )


@dataclass
class Seen:
    bounces: list[Bounce]
    uid_validity: int | None
    last_uid: int | None


def look(
    box: Box, uid_validity: int | None, last_uid: int | None, opener: Opener | None = None
) -> Seen:
    """The bounces that arrived since `last_uid`, or in the last LOOK_BACK days."""
    with _inbox(box, opener) as conn:
        _, data = conn.response("UIDVALIDITY")
        now_valid = int(data[0]) if data and data[0] else None
        if last_uid is not None and now_valid == uid_validity:
            # "n:*" always gives the newest message, even one already seen.
            uids = [u for u in _uids(conn, "UID", f"{last_uid + 1}:*") if u > last_uid]
        else:
            last_uid = None
            uids = _uids(conn, "SINCE", imap_date(utcnow() - LOOK_BACK))
        uids = uids[:PER_CHECK]
        found: list[Bounce] = []
        for i in range(0, len(uids), CHUNK):
            heads = _fetch(
                conn,
                uids[i : i + CHUNK],
                "BODY.PEEK[HEADER.FIELDS (FROM CONTENT-TYPE X-FAILED-RECIPIENTS)]",
            )
            for uid, head in sorted(heads.items()):
                if not looks_like_report(head):
                    continue
                for raw in _fetch(conn, [uid], f"BODY.PEEK[]<0.{READ_BYTES}>").values():
                    try:
                        found += parse(raw)
                    except Exception:  # one odd message must not stop the rest
                        log.exception("Bounce message %s could not be read", uid)
        return Seen(found, now_valid, uids[-1] if uids else last_uid)


def imap_date(at: Any) -> str:
    """5-Dec-2026, in English whatever the server's language."""
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return f"{at.day}-{months[at.month - 1]}-{at.year}"


# ---------------------------------------------------------------- marking who bounced


def apply(db: Session, reader: uuid.UUID, bounces: list[Bounce]) -> int:
    """Mark the recipients, and the contacts whose address doesn't work. `reader` is the account
    whose mailbox it was: only its campaigns and those of the accounts below it count. Returns
    how many are new."""
    if not bounces:
        return 0
    allowed = set(visible_tenant_ids(db, reader))
    R = CampaignRecipient
    n = 0
    for b in bounces:
        row = db.execute(
            select(R, Campaign.tenant_id)
            .join(Campaign, Campaign.id == R.campaign_id)
            .where(R.token == b.token)
        ).first()
        if row is None or row[1] not in allowed:
            continue
        r, sender = row
        now = utcnow()
        done = db.execute(
            update(R)
            .where(R.id == r.id, R.status == "sent")
            .values(status="bounced", bounced_at=now, bounce_kind=b.kind, error=b.said or None)
            .execution_options(synchronize_session=False)
        )
        if not done.rowcount:  # type: ignore[attr-defined]
            continue
        n += 1
        # Forwarded to another address that failed: the one we wrote to may be fine.
        if b.kind in DEAD and (b.email is None or b.email == r.email):
            db.execute(
                update(CampaignContact)
                .where(
                    CampaignContact.email == r.email,
                    CampaignContact.tenant_id.in_(visible_tenant_ids(db, sender)),
                )
                .values(bounced_at=now, bounce_kind=b.kind)
                .execution_options(synchronize_session=False)
            )
    db.flush()
    return n


# ---------------------------------------------------------------- an account's mailbox


def own_sender(db: Session, tenant_id: uuid.UUID) -> marketing_mail.Sender | None:
    """The account's sending server when it is its own; bounces of an inherited one go to the
    account above."""
    s = marketing_mail.sender(db, tenant_id)
    return s if s is not None and s.tenant_id == tenant_id else None


def is_reading(db: Session, tenant_id: uuid.UUID) -> bool:
    s = marketing_mail.sender(db, tenant_id)
    row = db.get(CampaignBounceBox, s.tenant_id) if s is not None else None
    return bool(row and row.reading)


def same_login_host(s: marketing_mail.Sender | None) -> str | None:
    """Where the sending login can read bounces, None when it needs a login of its own."""
    if s is None or not s.username or "@" not in s.username or not s.password_enc:
        return None
    return imap_host(s.host)


def box_of(db: Session, settings: Settings, row: CampaignBounceBox) -> Box:
    if row.same_login:
        s = own_sender(db, row.tenant_id)
        host = same_login_host(s)
        if s is None or host is None:
            raise BoxError("The sending login can't be used here. Enter the mailbox's own login.")
        password = mail.crypto(settings).decrypt(s.password_enc or "")
        return Box(host, 993, s.username or "", password)
    if not row.host or not row.username or not row.password_enc:
        raise BoxError("Enter the mailbox's server, user name and password.")
    password = mail.crypto(settings).decrypt(row.password_enc)
    return Box(row.host, row.port or 993, row.username, password)


def guard(db: Session, settings: Settings, tenant_id: uuid.UUID, box: Box) -> None:
    owner = db.get(Tenant, tenant_id)
    assert owner is not None
    try:
        mail.check_host(box.host, allow_private=mail.private_hosts_allowed(settings, owner))
    except mail.MailError as exc:
        raise BoxError(str(exc)) from None


def check(
    db: Session, settings: Settings, tenant_id: uuid.UUID, opener: Opener | None = None
) -> int:
    """Read the account's mailbox and mark what bounced. Returns how many are new; what went
    wrong is kept in `last_error`. Commits."""
    row = db.get(CampaignBounceBox, tenant_id)
    if row is None or not row.reading:
        return 0
    n = 0
    error: str | None = None
    try:
        box = box_of(db, settings, row)
        guard(db, settings, tenant_id, box)
        cursor = (row.uid_validity, row.last_uid) if row.cursor_box == box.key else (None, None)
        db.commit()  # don't hold the database while the mail server answers
        seen = look(box, *cursor, opener)
        n = apply(db, tenant_id, seen.bounces)
        row.cursor_box, row.uid_validity, row.last_uid = box.key, seen.uid_validity, seen.last_uid
        row.found += n
    except BoxError as exc:
        error = str(exc)[:300]
    row.last_check_at, row.last_ok, row.last_error = utcnow(), error is None, error
    db.commit()
    return n


class Worker:
    """Reads the mailboxes every EVERY_S seconds, in one process at a time."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="campaign-bounces", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(EVERY_S):
            try:
                self.tick()
            except Exception:
                log.exception("Reading bounced emails failed")

    def tick(self, opener: Opener | None = None) -> int:
        database: Database = self.state.database
        if not database.configured:
            return 0
        with campaigns.only_one(database, LOCK) as mine:
            if not mine:
                return 0
            with database.session() as db:
                B = CampaignBounceBox
                retry = utcnow() - RETRY
                due = [
                    r.tenant_id
                    for r in db.scalars(select(B).where(B.reading.is_(True)))
                    if r.last_ok is not False or r.last_check_at is None or r.last_check_at < retry
                ]
            n = 0
            for tid in due:
                if self.stop.is_set():
                    break
                try:
                    with database.session() as db:
                        n += check(db, self.settings, tid, opener)
                except Exception:
                    log.exception("Account %s: reading bounced emails failed", tid)
            return n
