"""Watches the API keys of the B2B and B2C APIs, in the background:

- tells the account's API managers when a Production key was refused because of its address or
  website, or hit its daily limit (at most once a day per key);
- reminds them 14 and 3 days before a Production key expires;
- clears calls older than API_LOG_DAYS from the call log (orders and the audit log stay).
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    ApiCredential,
    ApiCredentialStatus,
    ApiEnvironment,
    ApiRequestLog,
)
from app.models.base import utcnow
from app.services import api_keys, mail
from app.services.esim_rescue import worker_send

log = logging.getLogger("app.api_guard")
LOCK = "kkbss_api_guard"
TICK_S = 300
QUIET = timedelta(days=1)
EXPIRY_NOTICES = (3, 14)
BATCH = 5000
BLOCKED = {
    "ip_not_allowed": "the address isn't on the key's list",
    "website_not_allowed": "the website isn't on the key's list",
    "daily_limit_reached": "the key reached its daily limit",
}
RIGHT = {"b2b": "api.credentials.manage", "b2c": "b2c.manage"}
Send = Callable[..., Any]


def _live_keys(db: Session) -> list[ApiCredential]:
    return list(
        db.scalars(
            select(ApiCredential).where(
                ApiCredential.environment == ApiEnvironment.LIVE,
                ApiCredential.status == ApiCredentialStatus.ACTIVE,
            )
        )
    )


def _values(c: ApiCredential) -> dict[str, str]:
    return {"key_name": c.name, "api_name": api_keys.NAME[c.api]}


def warn_blocked(db: Session, send: Send, now: datetime) -> int:
    sent = 0
    for c in _live_keys(db):
        since = now - QUIET
        if c.alerted_at is not None and c.alerted_at > since:
            continue
        found = db.execute(
            select(ApiRequestLog.error, func.count(), func.max(ApiRequestLog.id))
            .where(
                ApiRequestLog.credential_id == c.id,
                ApiRequestLog.created_at > since,
                ApiRequestLog.error.in_(BLOCKED),
            )
            .group_by(ApiRequestLog.error)
            .order_by(func.count().desc())
            .limit(1)
        ).first()
        if found is None:
            continue
        error, count, last = found
        c.alerted_at = now
        row = db.get(ApiRequestLog, last)
        send(
            c.tenant_id,
            "api_key_blocked",
            mail.tenant_recipients(db, c.tenant_id, RIGHT[c.api]),
            {
                **_values(c),
                "count": str(count),
                "reason": BLOCKED[error],
                "ip": (row.ip if row is not None else None) or "an unknown address",
            },
        )
        sent += 1
    return sent


def warn_expiring(db: Session, send: Send, now: datetime) -> int:
    sent = 0
    for c in _live_keys(db):
        if c.expires_at is None or c.expires_at <= now:
            continue
        left = c.expires_at - now
        due = next((d for d in EXPIRY_NOTICES if left <= timedelta(days=d)), None)
        if due is None or (c.expiry_notice is not None and c.expiry_notice <= due):
            continue
        c.expiry_notice = due
        send(
            c.tenant_id,
            "api_key_expiring",
            mail.tenant_recipients(db, c.tenant_id, RIGHT[c.api]),
            {
                **_values(c),
                "days": str(max(1, left.days)),
                "date": c.expires_at.strftime("%d %b %Y"),
            },
        )
        sent += 1
    return sent


def clear_log(db: Session, days: int, now: datetime) -> int:
    """One batch of the oldest calls. The table is read from its start, never as a whole."""
    oldest = db.execute(
        select(ApiRequestLog.id, ApiRequestLog.created_at).order_by(ApiRequestLog.id).limit(BATCH)
    ).tuples()
    cutoff = now - timedelta(days=days)
    old = [i for i, at in oldest if at < cutoff]
    if old:
        db.execute(delete(ApiRequestLog).where(ApiRequestLog.id.in_(old)))
    return len(old)


def run(db: Session, settings: Settings, send: Send) -> None:
    now = utcnow()
    warn_blocked(db, send, now)
    warn_expiring(db, send, now)
    clear_log(db, settings.api_log_days, now)


class Worker:
    """Runs a round every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="api-guard", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.round()
            except Exception:
                log.exception("API guard round failed")

    def round(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                run(db, self.settings, worker_send(db, self.settings, database))
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})
