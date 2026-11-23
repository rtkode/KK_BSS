"""Database control panel: health samples, backups and alerts.

A background worker samples the MySQL server once a minute (db_metric_samples), runs the
backup schedule (db_backups) and opens or closes alerts when a rule is broken (db_alerts).
Rule thresholds and the backup schedule live in system_settings.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Float, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, utcnow


class DbMetricSample(Base):
    __tablename__ = "db_metric_samples"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    taken_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    # Rates are per second over the interval since the previous sample.
    qps: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    slow_per_min: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    connections: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    running: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_connections: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avg_latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    buffer_hit_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    lock_waits: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    tmp_disk_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    rows_read_ps: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # Raw counters, so the next sample can work out the rates.
    counters: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)


class DbBackup(Base):
    __tablename__ = "db_backups"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    started_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, nullable=False, index=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False)  # running, ok, failed
    trigger: Mapped[str] = mapped_column(String(12), nullable=False)  # manual, scheduled, restore
    file_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    tables: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(320), nullable=True)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)


class DbAlert(Base):
    __tablename__ = "db_alerts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    rule: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(10), nullable=False)  # warning, critical
    opened_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, nullable=False, index=True
    )
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    acknowledged_by: Mapped[str | None] = mapped_column(String(320), nullable=True)
    value: Mapped[float | None] = mapped_column(Float, nullable=True)
    peak: Mapped[float | None] = mapped_column(Float, nullable=True)
    threshold: Mapped[float | None] = mapped_column(Float, nullable=True)
    message: Mapped[str] = mapped_column(String(300), nullable=False)
    notified: Mapped[bool] = mapped_column(default=False, nullable=False)
