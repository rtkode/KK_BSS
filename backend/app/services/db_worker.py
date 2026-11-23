"""Background worker for the database control panel.

Once a minute: take a health sample, check the alert rules (emailing the platform's admins when
an alert opens), run a scheduled backup when one is due and tidy up old samples and backups.
A MySQL named lock makes sure only one API process does this when several are running.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.core.instance import DatabaseConfig
from app.models import DbAlert, Tenant, TenantType
from app.models.base import utcnow
from app.services import db_monitor, mail

log = logging.getLogger(__name__)

INTERVAL_S = 60
LOCK = "kkbss_db_monitor"


class Worker:
    def __init__(self, state: Any, settings: Settings) -> None:
        # The app state, not its database: after a move to a new server the worker follows.
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="db-monitor", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(INTERVAL_S):
            try:
                self.tick()
            except Exception:
                log.exception("Database monitor tick failed")

    @property
    def database(self) -> Database:
        db: Database = self.state.database
        return db

    @property
    def cfg(self) -> DatabaseConfig:
        cfg: DatabaseConfig = self.state.db_config
        return cfg

    def tick(self) -> None:
        if not self.database.configured or self.state.db_config is None:
            return
        job = db_monitor.busy()
        if job is not None and job.kind == "restore":
            return  # the tables are being reloaded
        with self.database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return  # another API process is doing it
            try:
                sample = db_monitor.take_sample(db)
                db_monitor.evaluate(db, sample, self._notifier(db))
                db_monitor.purge(db)
                db.commit()
                now = utcnow()
                if db_monitor.busy() is None and db_monitor.due(db, now):
                    db_monitor.start_backup(
                        self.database.session,
                        self.cfg,
                        backup_dir(self.settings),
                        trigger="scheduled",
                        by=None,
                    )
                db_monitor.prune(db, backup_dir(self.settings))
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})

    def _notifier(self, db: Session) -> db_monitor.Notify | None:
        if not db_monitor.notify_on(db):
            return None
        platform = db.query(Tenant).filter(Tenant.type == TenantType.PLATFORM).first()
        if platform is None:
            return None
        tenant_id = platform.id

        def send(alert: DbAlert) -> None:
            people = mail.tenant_recipients(db, tenant_id, "platform.settings.manage")
            base = self.settings.public_base_url or "http://localhost:5173"
            mail.notify(
                db,
                self.settings,
                self.database,
                lambda fn, *a: fn(*a),
                tenant_id=tenant_id,
                key="db_alert",
                recipients=people,
                fallback_url=base,
                values={
                    "alert": alert_text(alert),
                    "severity": alert.severity,
                    "panel_url": f"{base.rstrip('/')}/settings/database",
                },
            )

        return send


def alert_text(a: DbAlert) -> str:
    unit = {
        "connections_pct": "%",
        "buffer_hit_pct": "%",
        "avg_latency_ms": " ms",
        "long_query_s": " s",
        "backup_age_h": " h",
        "size_gb": " GB",
        "slow_per_min": "/min",
    }.get(a.rule, "")
    label = RULE_LABELS.get(a.rule, a.rule)
    return f"{label}: {a.value:g}{unit} (limit {a.threshold:g}{unit})"


RULE_LABELS = {
    "connections_pct": "Connections in use",
    "running": "Queries running at once",
    "avg_latency_ms": "Average query time",
    "slow_per_min": "Slow queries per minute",
    "buffer_hit_pct": "Memory cache hit rate",
    "long_query_s": "Longest running query",
    "lock_waits": "Queries waiting on locks",
    "backup_age_h": "Time since last backup",
    "size_gb": "Database size",
}


def backup_dir(settings: Settings) -> Path:
    return settings.backup_dir
