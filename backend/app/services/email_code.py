"""Codes by email, sent from the mail server set up in Settings > Mail:
- "step": a 4-digit code as the second sign-in step, instead of an authenticator app;
- "login": a 6-digit code to sign in without a password (for users allowed to);
- "cleanup": a 6-digit code the Super Admin types to confirm a fresh start (data cleanup).
A code only works for the purpose it was sent for."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import timedelta
from typing import Literal

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import MailLog, User
from app.models.base import utcnow
from app.services import mail

TEMPLATE = "sign_in_code"
LOGIN_TEMPLATE = "login_code"
CLEANUP_TEMPLATE = "data_cleanup_code"
DIGITS = 4
LOGIN_DIGITS = 6
Purpose = Literal["step", "login", "cleanup"]
VALID_MINUTES = 10
RESEND_SECONDS = 30
MAX_ATTEMPTS = 5  # wrong guesses before the code stops working


class CodeError(Exception):
    """detail is the API error code (e.g. "email_unavailable")."""

    def __init__(self, detail: str, retry_after: int | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        self.retry_after = retry_after


def _template(purpose: Purpose) -> str:
    if purpose == "cleanup":
        return CLEANUP_TEMPLATE
    return LOGIN_TEMPLATE if purpose == "login" else TEMPLATE


def available(db: Session, user: User, purpose: Purpose = "step") -> bool:
    """Codes can be sent: a mail server is set up for the user's account (or one above it)
    and the code message is switched on."""
    return (
        mail.sender_for(db, user.tenant_id) is not None
        and mail.wording_for(db, user.tenant_id, _template(purpose)).enabled
    )


def _digest(settings: Settings, user: User, code: str, purpose: Purpose) -> str:
    key = settings.app_secret_key.get_secret_value().encode()
    label = {"login": "login-code", "cleanup": "cleanup-code"}.get(purpose, "sign-in-code")
    return hmac.new(key, f"{label}:{user.id}:{code}".encode(), hashlib.sha256).hexdigest()


def mask(address: str) -> str:
    """a***@example.com, so the page can say where the code went."""
    name, _, domain = address.partition("@")
    return f"{name[:1]}{'*' * max(len(name) - 1, 2)}@{domain}"


def send(
    db: Session,
    settings: Settings,
    user: User,
    *,
    fallback_url: str,
    purpose: Purpose = "step",
) -> None:
    """Make a new code and email it now (the user is waiting for it)."""
    now = utcnow()
    if user.email_code_sent_at is not None and user.email_code_hash is not None:
        # An unused code went out moments ago; don't flood the inbox.
        wait = RESEND_SECONDS - int((now - user.email_code_sent_at).total_seconds())
        if wait > 0:
            raise CodeError("code_recently_sent", retry_after=wait)
    digits = DIGITS if purpose == "step" else LOGIN_DIGITS
    code = f"{secrets.randbelow(10**digits):0{digits}d}"
    template = _template(purpose)
    out = mail.prepare(
        db,
        settings,
        tenant_id=user.tenant_id,
        key=template,
        to=user.email,
        values={"name": user.full_name, "code": code, "minutes": str(VALID_MINUTES)},
        fallback_url=fallback_url,
    )
    if out.message is None or out.conn is None:
        raise CodeError("email_unavailable")
    status, error = "sent", None
    try:
        mail.send_message(out.conn, out.message)
    except mail.MailError as exc:
        status, error = "failed", str(exc)
    db.add(
        MailLog(
            tenant_id=out.tenant_id,
            sender_tenant_id=out.sender_tenant_id,
            template_key=template,
            to_email=user.email,
            subject=out.subject[:200],
            status=status,
            error=error and error[:500],
        )
    )
    if error is not None:
        db.commit()  # keep the log row even though the request fails
        raise CodeError("email_failed")
    user.email_code_hash = _digest(settings, user, code, purpose)
    user.email_code_expires_at = now + timedelta(minutes=VALID_MINUTES)
    user.email_code_sent_at = now
    user.email_code_attempts = 0


def check(
    db: Session, settings: Settings, user: User, code: str, purpose: Purpose = "step"
) -> bool:
    """True if the code is the one last sent for this purpose and still good. Works once."""
    if (
        user.email_code_hash is None
        or user.email_code_expires_at is None
        or user.email_code_expires_at < utcnow()
        or user.email_code_attempts >= MAX_ATTEMPTS
    ):
        return False
    if not hmac.compare_digest(
        user.email_code_hash, _digest(settings, user, code.strip(), purpose)
    ):
        user.email_code_attempts += 1
        return False
    clear_code(user)
    return True


def clear_code(user: User) -> None:
    user.email_code_hash = None
    user.email_code_expires_at = None
    user.email_code_attempts = 0
