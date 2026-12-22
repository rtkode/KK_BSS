"""Customers signing in to a shop's customer area with their email and a one-time code.

There is no password: the shop asks for an email, we send a 6-digit code (template
`customer_login_code`, editable per account), and the code opens a session. Signing in with a
new email creates the customer ("sign up"); it is the same customer record a purchase makes, so
someone who bought before sees their eSIMs at once.

- Codes: only an HMAC of the code is stored; 10 minutes, one use, 5 wrong tries, at most 5 codes
  per email per 15 minutes. Asking for a code never says whether the email is known.
- Sessions: a random token the shop page keeps and sends as `Authorization: Bearer` (shop
  pages can run sandboxed, where cookies don't work). Only its SHA-256 is stored; 30 days
  at most, 7 without a visit, ended by signing out. A blocked
  customer can't sign in, and loses their sessions.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import Customer, CustomerLoginCode, CustomerSession
from app.models.base import utcnow

CODE_MINUTES = 10
CODE_TRIES = 5
CODES_PER_WINDOW = 5
WINDOW = timedelta(minutes=15)
SESSION_DAYS = 30
IDLE_DAYS = 7  # signed out after this long without a visit
HANDOFF_HOURS = 2


class AuthError(ValueError):
    pass


def normal_email(email: str) -> str:
    return email.strip().lower()


def _code_hash(settings: Settings, tenant_id: uuid.UUID, email: str, code: str) -> str:
    key = settings.app_secret_key.get_secret_value().encode()
    return hmac.new(key, f"customer-code:{tenant_id}:{email}:{code}".encode(), "sha256").hexdigest()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def request_code(db: Session, settings: Settings, tenant_id: uuid.UUID, email: str,
                 ip: str | None) -> str | None:  # fmt: skip
    """A new code to email, or None when this email asked too often (the caller says "sent"
    either way). Blocked customers get no code."""
    email = normal_email(email)
    now = utcnow()
    recent = db.scalar(
        select(func.count()).select_from(CustomerLoginCode).where(
            CustomerLoginCode.tenant_id == tenant_id, CustomerLoginCode.email == email,
            CustomerLoginCode.created_at >= now - WINDOW,
        )
    )  # fmt: skip
    if (recent or 0) >= CODES_PER_WINDOW:
        return None
    c = db.scalar(select(Customer).where(Customer.tenant_id == tenant_id, Customer.email == email))
    if c is not None and c.status == "blocked":
        return None
    code = f"{secrets.randbelow(1_000_000):06d}"
    # Earlier codes for this email stop working: only the newest one counts.
    for old in db.scalars(select(CustomerLoginCode).where(
            CustomerLoginCode.tenant_id == tenant_id, CustomerLoginCode.email == email,
            CustomerLoginCode.used_at.is_(None))):  # fmt: skip
        old.used_at = now
    db.add(CustomerLoginCode(
        tenant_id=tenant_id, email=email, code_hash=_code_hash(settings, tenant_id, email, code),
        ip=ip, created_at=now, expires_at=now + timedelta(minutes=CODE_MINUTES),
    ))  # fmt: skip
    db.flush()
    # Old rows are of no use to anyone. Picked by id, leaving out those another request is
    # already removing: a delete by date locks the newest rows too, so customers asking for a
    # code at the same moment blocked each other.
    old_ids = db.scalars(
        select(CustomerLoginCode.id)
        .where(CustomerLoginCode.created_at < now - timedelta(days=2))
        .limit(200)
    ).all()
    if old_ids:
        gone = db.scalars(
            select(CustomerLoginCode.id)
            .where(CustomerLoginCode.id.in_(old_ids))
            .with_for_update(skip_locked=True)
        ).all()
        db.execute(delete(CustomerLoginCode).where(CustomerLoginCode.id.in_(gone)))
    return code


@dataclass
class SignedIn:
    token: str
    customer: Customer
    created: bool


def verify(db: Session, settings: Settings, tenant_id: uuid.UUID, email: str, code: str, *,
           first_name: str | None = None, last_name: str | None = None, ip: str | None = None,
           user_agent: str | None = None) -> SignedIn:  # fmt: skip
    """Check the code; sign in (creating the customer the first time)."""
    email = normal_email(email)
    code = "".join(ch for ch in code if ch.isdigit())
    now = utcnow()
    row = db.scalar(
        select(CustomerLoginCode).where(
            CustomerLoginCode.tenant_id == tenant_id, CustomerLoginCode.email == email,
            CustomerLoginCode.used_at.is_(None),
        ).order_by(CustomerLoginCode.created_at.desc()).limit(1).with_for_update()
    )  # fmt: skip
    if row is None or row.expires_at < now or row.attempts >= CODE_TRIES:
        raise AuthError("This code has expired. Ask for a new one.")
    if not hmac.compare_digest(row.code_hash, _code_hash(settings, tenant_id, email, code)):
        row.attempts += 1
        db.flush()
        left = CODE_TRIES - row.attempts
        raise AuthError("That code isn't right." + (f" {left} tries left." if left else
                                                    " Ask for a new one."))  # fmt: skip
    row.used_at = now
    c = db.scalar(select(Customer).where(Customer.tenant_id == tenant_id, Customer.email == email)
                  .with_for_update())  # fmt: skip
    created = c is None
    if c is None:
        c = Customer(tenant_id=tenant_id, email=email, extra={},
                     first_name=(first_name or "").strip()[:80] or None,
                     last_name=(last_name or "").strip()[:80] or None)  # fmt: skip
        db.add(c)
    elif c.status == "blocked":
        raise AuthError("This account can't sign in. Please contact the shop.")
    else:
        c.first_name = c.first_name or ((first_name or "").strip()[:80] or None)
        c.last_name = c.last_name or ((last_name or "").strip()[:80] or None)
    c.last_login_at = now
    db.flush()
    return SignedIn(_new_session(db, c, tenant_id, ip, user_agent), c, created)


def _new_session(db: Session, c: Customer, tenant_id: uuid.UUID, ip: str | None,
                 user_agent: str | None) -> str:  # fmt: skip
    now = utcnow()
    token = secrets.token_urlsafe(32)
    db.add(CustomerSession(
        id=_token_hash(token), customer_id=c.id, tenant_id=tenant_id, created_at=now,
        last_seen_at=now, expires_at=now + timedelta(days=SESSION_DAYS), ip=ip,
        user_agent=(user_agent or "")[:200] or None,
    ))  # fmt: skip
    db.flush()
    return token


def _handoff_hash(key: str) -> str:
    # Its own prefix: a hand-off key is never a session token, and the other way round.
    return _token_hash(f"handoff:{key}")


def handoff(db: Session, c: Customer, tenant_id: uuid.UUID) -> str:
    """A one-time key that signs the customer back in when the payment page sends them back
    (shop pages can be sandboxed: no storage survives leaving the page). Used once, within
    HANDOFF_HOURS."""
    now = utcnow()
    key = secrets.token_urlsafe(24)
    db.add(CustomerSession(
        id=_handoff_hash(key), customer_id=c.id, tenant_id=tenant_id, created_at=now,
        last_seen_at=now, expires_at=now + timedelta(hours=HANDOFF_HOURS), user_agent="handoff",
    ))  # fmt: skip
    db.flush()
    return key


def resume(db: Session, tenant_id: uuid.UUID, key: str, *, ip: str | None = None,
           user_agent: str | None = None) -> SignedIn | None:  # fmt: skip
    """Sign in with a hand-off key (once): a new session, or None."""
    if not key:
        return None
    s = db.scalar(select(CustomerSession).where(CustomerSession.id == _handoff_hash(key))
                  .with_for_update())  # fmt: skip
    if s is None or s.tenant_id != tenant_id:
        return None
    db.delete(s)
    db.flush()
    c = db.get(Customer, s.customer_id)
    if s.expires_at < utcnow() or c is None or c.status == "blocked":
        return None
    return SignedIn(_new_session(db, c, tenant_id, ip, user_agent), c, False)


def current(db: Session, tenant_id: uuid.UUID, token: str | None) -> Customer | None:
    """The signed-in customer for a Bearer token in this shop, or None."""
    if not token:
        return None
    s = db.get(CustomerSession, _token_hash(token))
    now = utcnow()
    if s is None or s.tenant_id != tenant_id or s.expires_at < now:
        return None
    if now - s.last_seen_at > timedelta(days=IDLE_DAYS):
        return None
    c = db.get(Customer, s.customer_id)
    if c is None or c.status == "blocked":
        return None
    if now - s.last_seen_at > timedelta(minutes=5):
        s.last_seen_at = now
    return c


def sign_out(db: Session, token: str | None) -> None:
    if token:
        db.execute(delete(CustomerSession).where(CustomerSession.id == _token_hash(token)))


def end_sessions(db: Session, customer_id: str) -> None:
    """All of a customer's sessions (blocked, or signed out everywhere)."""
    db.execute(delete(CustomerSession).where(CustomerSession.customer_id == customer_id))
