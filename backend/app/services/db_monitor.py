"""Database control panel: health, what makes it slow, tables, settings, backups and alerts.

Everything here reads MySQL's own bookkeeping (SHOW GLOBAL STATUS, information_schema,
performance_schema and the sys schema). Each probe is wrapped so a server that withholds a
view (no PROCESS privilege, performance_schema off) shows "not available" instead of failing
the whole panel.
"""

from __future__ import annotations

import gzip
import logging
import os
import re
import shutil
import statistics
import subprocess
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select, text
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.core.instance import DatabaseConfig
from app.models import DbAlert, DbBackup, DbMetricSample, SystemSetting
from app.models.base import utcnow

log = logging.getLogger(__name__)

STATUS_KEYS = (
    "Questions",
    "Slow_queries",
    "Threads_connected",
    "Threads_running",
    "Uptime",
    "Innodb_buffer_pool_read_requests",
    "Innodb_buffer_pool_reads",
    "Innodb_row_lock_waits",
    "Created_tmp_disk_tables",
    "Created_tmp_tables",
    "Innodb_rows_read",
    "Aborted_connects",
    "Max_used_connections",
    "Bytes_received",
    "Bytes_sent",
    "Com_select",
    "Com_insert",
    "Com_update",
    "Com_delete",
)

SAMPLE_KEEP_DAYS = 14
RANGES = {
    "1h": timedelta(hours=1),
    "6h": timedelta(hours=6),
    "24h": timedelta(days=1),
    "7d": timedelta(days=7),
}
MAX_POINTS = 180


# ----------------------------------------------------------------------------- probes


def _rows(conn: Connection, sql: str, **params: Any) -> list[dict[str, Any]]:
    # information_schema names its columns in capitals on MySQL 8: use lower case throughout.
    return [{k.lower(): v for k, v in r._mapping.items()} for r in conn.execute(text(sql), params)]


def _try[T](fn: Callable[[], T], default: Any) -> T:
    try:
        return fn()
    except Exception as exc:  # a missing privilege or view must not break the panel
        log.debug("db probe failed: %s", exc)
        return default  # type: ignore[no-any-return]


def status(conn: Connection) -> dict[str, int]:
    names = ",".join(f"'{k}'" for k in STATUS_KEYS)
    out: dict[str, int] = {}
    for r in conn.execute(text(f"SHOW GLOBAL STATUS WHERE Variable_name IN ({names})")):
        try:
            out[r[0]] = int(r[1])
        except (TypeError, ValueError):
            continue
    return out


def variables(conn: Connection, names: tuple[str, ...]) -> dict[str, str]:
    quoted = ",".join(f"'{n}'" for n in names)
    return {
        r[0]: r[1]
        for r in conn.execute(text(f"SHOW GLOBAL VARIABLES WHERE Variable_name IN ({quoted})"))
    }


def schema_size(conn: Connection) -> int:
    return int(
        conn.execute(
            text(
                "SELECT COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables"
                " WHERE table_schema = DATABASE()"
            )
        ).scalar()
        or 0
    )


def _statement_timer(conn: Connection) -> tuple[int, int]:
    """Total statement time (picoseconds) and count for this schema since stats were reset."""
    row = conn.execute(
        text(
            "SELECT COALESCE(SUM(sum_timer_wait), 0), COALESCE(SUM(count_star), 0)"
            " FROM performance_schema.events_statements_summary_by_digest"
            " WHERE schema_name = DATABASE()"
        )
    ).one()
    return int(row[0]), int(row[1])


def current_lock_waits(conn: Connection) -> int:
    return int(
        conn.execute(text("SELECT COUNT(*) FROM performance_schema.data_lock_waits")).scalar() or 0
    )


def longest_query_s(conn: Connection) -> int:
    return int(
        conn.execute(
            text(
                "SELECT COALESCE(MAX(time), 0) FROM information_schema.processlist"
                " WHERE command NOT IN ('Sleep', 'Daemon', 'Binlog Dump') AND id <> CONNECTION_ID()"
                " AND info IS NOT NULL"
            )
        ).scalar()
        or 0
    )


# ----------------------------------------------------------------------------- samples


def _rate(now: dict[str, int], before: dict[str, int], key: str, seconds: float) -> float:
    d = now.get(key, 0) - before.get(key, 0)
    return max(d, 0) / seconds if seconds > 0 else 0.0


def take_sample(db: Session) -> DbMetricSample:
    conn = db.connection()
    st = status(conn)
    var = variables(conn, ("max_connections",))
    size = _try(lambda: schema_size(conn), 0)
    timer = _try(lambda: _statement_timer(conn), None)
    counters: dict[str, Any] = dict(st)
    if timer is not None:
        counters["_timer_ps"], counters["_timer_count"] = timer
    now = utcnow()
    prev = db.scalar(select(DbMetricSample).order_by(DbMetricSample.taken_at.desc()).limit(1))
    seconds = 0.0
    before: dict[str, int] = {}
    if prev is not None:
        seconds = (now - prev.taken_at).total_seconds()
        before = prev.counters
        # A restarted server resets its counters: start again from this sample.
        if st.get("Uptime", 0) < before.get("Uptime", 0) or seconds > 3600:
            seconds, before = 0.0, {}
    reads, requests = (
        st.get("Innodb_buffer_pool_reads", 0),
        st.get("Innodb_buffer_pool_read_requests", 0),
    )
    d_reads = reads - before.get("Innodb_buffer_pool_reads", 0) if before else reads
    d_req = requests - before.get("Innodb_buffer_pool_read_requests", 0) if before else requests
    hit = round(100 * (1 - d_reads / d_req), 2) if d_req > 0 else None
    tmp = st.get("Created_tmp_tables", 0) - before.get("Created_tmp_tables", 0)
    tmp_disk = st.get("Created_tmp_disk_tables", 0) - before.get("Created_tmp_disk_tables", 0)
    latency = None
    if timer is not None and before.get("_timer_count") is not None:
        dc = timer[1] - int(before["_timer_count"])
        dt = timer[0] - int(before["_timer_ps"])
        if dc > 0 and dt >= 0:
            latency = round(dt / dc / 1e9, 3)
    sample = DbMetricSample(
        taken_at=now,
        qps=round(_rate(st, before, "Questions", seconds), 2) if before else 0.0,
        slow_per_min=round(60 * _rate(st, before, "Slow_queries", seconds), 2) if before else 0.0,
        connections=st.get("Threads_connected", 0),
        running=st.get("Threads_running", 0),
        max_connections=int(var.get("max_connections", 0) or 0),
        avg_latency_ms=latency,
        buffer_hit_pct=hit,
        lock_waits=round(60 * _rate(st, before, "Innodb_row_lock_waits", seconds), 2)
        if before
        else 0.0,
        tmp_disk_pct=round(100 * tmp_disk / tmp, 1) if before and tmp > 0 else None,
        rows_read_ps=round(_rate(st, before, "Innodb_rows_read", seconds), 1) if before else 0.0,
        size_bytes=size,
        counters=counters,
    )
    db.add(sample)
    db.flush()
    return sample


def fresh_sample(db: Session, max_age_s: int = 75) -> DbMetricSample:
    """The newest sample, taking one now if the worker hasn't lately (or isn't running)."""
    last = db.scalar(select(DbMetricSample).order_by(DbMetricSample.taken_at.desc()).limit(1))
    if last is not None and (utcnow() - last.taken_at).total_seconds() < max_age_s:
        return last
    sample = take_sample(db)
    db.commit()
    return sample


def purge(db: Session) -> None:
    db.execute(
        delete(DbMetricSample).where(
            DbMetricSample.taken_at < utcnow() - timedelta(days=SAMPLE_KEEP_DAYS)
        )
    )


# ----------------------------------------------------------------------------- series


SERIES: tuple[tuple[str, str], ...] = (
    # (metric, which direction is bad)
    ("qps", "up"),
    ("avg_latency_ms", "up"),
    ("connections", "up"),
    ("running", "up"),
    ("slow_per_min", "up"),
    ("buffer_hit_pct", "down"),
    ("lock_waits", "up"),
    ("rows_read_ps", "up"),
    ("size_bytes", "up"),
)


@dataclass
class Spike:
    metric: str
    start: datetime
    end: datetime
    peak: float
    baseline: float
    kind: str  # "spike" (unusual against its own history) or "threshold" (broke an alert rule)


@dataclass
class Series:
    metric: str
    points: list[tuple[datetime, float | None]]
    flagged: list[bool]
    baseline: float | None
    spikes: list[Spike] = field(default_factory=list)


def _bucket(samples: list[DbMetricSample], span: timedelta) -> list[list[DbMetricSample]]:
    if len(samples) <= MAX_POINTS:
        return [[s] for s in samples]
    step = span / MAX_POINTS
    start = samples[0].taken_at
    out: dict[int, list[DbMetricSample]] = {}
    for s in samples:
        out.setdefault(int((s.taken_at - start) / step), []).append(s)
    return [out[k] for k in sorted(out)]


def _agg(group: list[DbMetricSample], metric: str, bad: str) -> float | None:
    vals = [v for s in group if (v := getattr(s, metric)) is not None]
    if not vals:
        return None
    # Keep the worst value of a bucket, so a short spike isn't averaged away.
    return float(max(vals) if bad == "up" else min(vals))


def series(db: Session, span: timedelta, rules: dict[str, dict[str, Any]]) -> list[Series]:
    since = utcnow() - span
    samples = list(
        db.scalars(
            select(DbMetricSample)
            .where(DbMetricSample.taken_at >= since)
            .order_by(DbMetricSample.taken_at)
        )
    )
    groups = _bucket(samples, span)
    out: list[Series] = []
    for metric, bad in SERIES:
        pts = [(g[-1].taken_at, _agg(g, metric, bad)) for g in groups]
        vals = [v for _, v in pts if v is not None]
        flagged = [False] * len(pts)
        baseline = statistics.median(vals) if vals else None
        if len(vals) >= 8 and baseline is not None and metric != "size_bytes":
            mad = statistics.median(abs(v - baseline) for v in vals) or 0.0
            # A floor on the spread, so a flat line doesn't flag every tiny wiggle.
            spread = max(mad * 1.4826, abs(baseline) * 0.15, _FLOOR.get(metric, 0.5))
            for i, (_, v) in enumerate(pts):
                if v is None:
                    continue
                z = (v - baseline) / spread
                flagged[i] = z > 3.5 if bad == "up" else z < -3.5
        rule = rules.get(_RULE_FOR.get(metric, ""), {})
        warn = rule.get("warning") if rule.get("enabled") else None
        kinds = ["spike" if f else "" for f in flagged]
        if warn is not None:
            for i, (_, v) in enumerate(pts):
                if v is not None and (v >= warn if bad == "up" else v <= warn):
                    flagged[i], kinds[i] = True, "threshold"
        s = Series(metric, pts, flagged, baseline)
        i = 0
        while i < len(pts):
            if not flagged[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(pts) and flagged[j + 1]:
                j += 1
            window = [v for _, v in pts[i : j + 1] if v is not None]
            peak = max(window) if bad == "up" else min(window)
            kind = "threshold" if "threshold" in kinds[i : j + 1] else "spike"
            s.spikes.append(Spike(metric, pts[i][0], pts[j][0], peak, baseline or 0.0, kind))
            i = j + 1
        out.append(s)
    return out


_FLOOR = {
    "qps": 2.0,
    "avg_latency_ms": 2.0,
    "connections": 2.0,
    "running": 2.0,
    "slow_per_min": 1.0,
    "buffer_hit_pct": 0.5,
    "lock_waits": 1.0,
    "rows_read_ps": 50.0,
}
_RULE_FOR = {
    "avg_latency_ms": "avg_latency_ms",
    "slow_per_min": "slow_per_min",
    "buffer_hit_pct": "buffer_hit_pct",
    "running": "running",
}


# ----------------------------------------------------------------------------- slow queries


@dataclass
class Statement:
    digest: str
    text: str
    count: int
    total_ms: float
    avg_ms: float
    max_ms: float
    rows_examined: float
    rows_sent: float
    no_index: int
    tmp_disk: int
    errors: int
    first_seen: datetime | None
    last_seen: datetime | None
    share_pct: float
    hints: list[str]


def _aware(v: Any) -> datetime | None:
    return v.replace(tzinfo=UTC) if isinstance(v, datetime) and v.tzinfo is None else v


# Housekeeping that isn't the application's own work: schema changes, SHOW/SET, backups
# (mysqldump reads with SQL_NO_CACHE) and this panel's own probes.
_NOISE = (
    " AND digest_text NOT REGEXP '^(CREATE|ALTER|DROP|RENAME|TRUNCATE|SHOW|SET|COMMIT|ROLLBACK"
    "|START|BEGIN|EXPLAIN|KILL|ANALYZE|OPTIMIZE|CHECK|FLUSH|UNLOCK|LOCK|USE|SAVEPOINT"
    "|RELEASE|XA|DO )'"
    " AND digest_text NOT LIKE '%SQL_NO_CACHE%'"
    " AND digest_text NOT LIKE '%information_schema%'"
    " AND digest_text NOT LIKE '%performance_schema%'"
    " AND digest_text NOT LIKE '%sys`%'"
    " AND digest_text NOT LIKE '%`db\\_metric\\_samples`%'"
    " AND digest_text NOT LIKE '%GET_LOCK%' AND digest_text NOT LIKE '%RELEASE_LOCK%'"
    " AND digest_text NOT LIKE 'SELECT CONNECTION_ID%' AND digest_text NOT LIKE 'SELECT @@%'"
    " AND digest_text NOT LIKE '%alembic_version%'"
)


def top_statements(db: Session, order: str = "total", limit: int = 25) -> list[Statement] | None:
    col = {
        "total": "sum_timer_wait",
        "avg": "avg_timer_wait",
        "count": "count_star",
        "rows": "sum_rows_examined",
    }.get(order, "sum_timer_wait")

    def run() -> list[Statement]:
        conn = db.connection()
        total = (
            conn.execute(
                text(
                    "SELECT COALESCE(SUM(sum_timer_wait), 0) FROM"
                    " performance_schema.events_statements_summary_by_digest"
                    " WHERE schema_name = DATABASE() AND digest_text IS NOT NULL" + _NOISE
                )
            ).scalar()
            or 0
        )
        rows = _rows(
            conn,
            (
                "SELECT digest, digest_text, count_star, sum_timer_wait, avg_timer_wait,"  # noqa: S608
                " max_timer_wait,"
                " sum_rows_examined, sum_rows_sent, sum_no_index_used + sum_no_good_index_used AS"
                " no_index,"
                " sum_created_tmp_disk_tables AS tmp_disk, sum_errors, first_seen, last_seen"
                " FROM performance_schema.events_statements_summary_by_digest"
                " WHERE schema_name = DATABASE() AND digest_text IS NOT NULL"
                + _NOISE
                + f" ORDER BY {col} DESC LIMIT :limit"  # col comes from the fixed map above
            ),
            limit=limit,
        )
        out = []
        for r in rows:
            n = int(r["count_star"] or 0) or 1
            avg_ms = float(r["avg_timer_wait"] or 0) / 1e9
            examined, sent = (
                float(r["sum_rows_examined"] or 0) / n,
                float(r["sum_rows_sent"] or 0) / n,
            )
            hints = []
            if int(r["no_index"] or 0):
                hints.append("no_index")
            if examined > 1000 and examined > 50 * max(sent, 1):
                hints.append("reads_many")
            if int(r["tmp_disk"] or 0):
                hints.append("tmp_disk")
            if avg_ms > 500:
                hints.append("slow")
            out.append(
                Statement(
                    digest=str(r["digest"]),
                    text=str(r["digest_text"])[:2000],
                    count=int(r["count_star"] or 0),
                    total_ms=round(float(r["sum_timer_wait"] or 0) / 1e9, 1),
                    avg_ms=round(avg_ms, 2),
                    max_ms=round(float(r["max_timer_wait"] or 0) / 1e9, 1),
                    rows_examined=round(examined, 1),
                    rows_sent=round(sent, 1),
                    no_index=int(r["no_index"] or 0),
                    tmp_disk=int(r["tmp_disk"] or 0),
                    errors=int(r["sum_errors"] or 0),
                    first_seen=_aware(r["first_seen"]),
                    last_seen=_aware(r["last_seen"]),
                    share_pct=round(100 * float(r["sum_timer_wait"] or 0) / float(total), 1)
                    if total
                    else 0.0,
                    hints=hints,
                )
            )
        return out

    return _try(run, None)


def reset_statement_stats(db: Session) -> None:
    db.execute(text("TRUNCATE TABLE performance_schema.events_statements_summary_by_digest"))


def running(db: Session) -> list[dict[str, Any]] | None:
    return _try(
        lambda: _rows(
            db.connection(),
            (
                "SELECT id, user, host, db, command, time, state, LEFT(info, 1000) AS info"
                " FROM information_schema.processlist"
                " WHERE command NOT IN ('Sleep', 'Daemon', 'Binlog Dump') AND id <> CONNECTION_ID()"
                " ORDER BY time DESC LIMIT 50"
            ),
        ),
        None,
    )


def lock_waits(db: Session) -> list[dict[str, Any]] | None:
    return _try(
        lambda: _rows(
            db.connection(),
            (
                "SELECT wait_age_secs, locked_table, locked_type, waiting_pid, LEFT(waiting_query,"
                " 500) AS waiting_query,"
                " blocking_pid, LEFT(blocking_query, 500) AS blocking_query"
                " FROM sys.innodb_lock_waits ORDER BY wait_age_secs DESC LIMIT 20"
            ),
        ),
        None,
    )


def kill(db: Session, pid: int, *, connection: bool) -> None:
    ours = db.connection().execute(text("SELECT CONNECTION_ID()")).scalar()
    if pid == ours:
        raise ValueError("own_connection")
    db.execute(text(f"KILL {'CONNECTION' if connection else 'QUERY'} {int(pid)}"))


# ----------------------------------------------------------------------------- tables


def tables(db: Session) -> list[dict[str, Any]]:
    conn = db.connection()
    rows = _rows(
        conn,
        (
            "SELECT t.table_name AS name, t.engine, t.table_rows AS est_rows, t.data_length AS"
            " data_bytes,"
            " t.index_length AS index_bytes, t.data_free AS free_bytes, t.table_collation AS"
            " collation,"
            " t.create_time, t.update_time, t.auto_increment,"
            " EXISTS(SELECT 1 FROM information_schema.table_constraints c WHERE c.table_schema ="
            " t.table_schema"
            "   AND c.table_name = t.table_name AND c.constraint_type = 'PRIMARY KEY') AS has_pk,"
            " (SELECT COUNT(DISTINCT s.index_name) FROM information_schema.statistics s"
            "   WHERE s.table_schema = t.table_schema AND s.table_name = t.table_name) AS indexes"
            " FROM information_schema.tables t WHERE t.table_schema = DATABASE() AND t.table_type"
            " = 'BASE TABLE'"
            " ORDER BY t.data_length + t.index_length DESC"
        ),
    )
    scans = {
        r["object_name"]: int(r["rows_full_scanned"] or 0)
        for r in _try(
            lambda: _rows(
                conn,
                (
                    "SELECT object_name, rows_full_scanned FROM"
                    " sys.schema_tables_with_full_table_scans"
                    " WHERE object_schema = DATABASE()"
                ),
            ),
            [],
        )
    }
    unused: dict[str, list[str]] = {}
    for r in _try(
        lambda: _rows(
            conn,
            (
                "SELECT object_name, index_name FROM sys.schema_unused_indexes WHERE object_schema"
                " = DATABASE()"
            ),
        ),
        [],
    ):
        unused.setdefault(r["object_name"], []).append(r["index_name"])
    for r in rows:
        r["has_pk"] = bool(r["has_pk"])
        r["create_time"], r["update_time"] = _aware(r["create_time"]), _aware(r["update_time"])
        r["full_scan_rows"] = scans.get(r["name"], 0)
        r["unused_indexes"] = unused.get(r["name"], [])
        total = int(r["data_bytes"] or 0) + int(r["index_bytes"] or 0)
        r["frag_pct"] = round(100 * int(r["free_bytes"] or 0) / total, 1) if total else 0.0
    return rows


_TABLE_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")


def table_action(db: Session, name: str, action: str) -> list[dict[str, Any]]:
    known = {
        r["name"]
        for r in _rows(
            db.connection(),
            (
                "SELECT table_name AS name FROM information_schema.tables WHERE table_schema ="
                " DATABASE()"
            ),
        )
    }
    if (
        name not in known
        or not _TABLE_RE.match(name)
        or action not in ("analyze", "optimize", "check")
    ):
        raise ValueError("unknown_table")
    return _rows(db.connection(), f"{action.upper()} TABLE `{name}`")


# ----------------------------------------------------------------------------- settings


@dataclass(frozen=True)
class VarDef:
    name: str
    group: str
    editable: bool = False


VARS: tuple[VarDef, ...] = (
    VarDef("version", "server"),
    VarDef("version_comment", "server"),
    VarDef("hostname", "server"),
    VarDef("datadir", "server"),
    VarDef("time_zone", "server"),
    VarDef("character_set_server", "server"),
    VarDef("collation_server", "server"),
    VarDef("sql_mode", "server"),
    VarDef("max_connections", "connections", True),
    VarDef("wait_timeout", "connections", True),
    VarDef("max_allowed_packet", "connections", True),
    VarDef("innodb_buffer_pool_size", "memory", True),
    VarDef("tmp_table_size", "memory", True),
    VarDef("max_heap_table_size", "memory", True),
    VarDef("sort_buffer_size", "memory"),
    VarDef("innodb_flush_log_at_trx_commit", "durability"),
    VarDef("sync_binlog", "durability"),
    VarDef("log_bin", "durability"),
    VarDef("binlog_expire_logs_seconds", "durability"),
    VarDef("innodb_redo_log_capacity", "durability"),
    VarDef("slow_query_log", "diagnostics", True),
    VarDef("long_query_time", "diagnostics", True),
    VarDef("log_queries_not_using_indexes", "diagnostics", True),
    VarDef("performance_schema", "diagnostics"),
)
EDITABLE = {v.name for v in VARS if v.editable}
_BOOL_VARS = {"slow_query_log", "log_queries_not_using_indexes"}


def settings_view(db: Session) -> list[dict[str, Any]]:
    conn = db.connection()
    values = variables(conn, tuple(v.name for v in VARS))
    st = status(conn)
    size = _try(lambda: schema_size(conn), 0)
    out = []
    for v in VARS:
        value = values.get(v.name)
        advice: str | None = None
        level = "ok"
        if v.name == "innodb_buffer_pool_size" and value and size and int(value) < size:
            advice, level = "buffer_small", "warning"
        elif v.name == "max_connections" and value:
            used = st.get("Max_used_connections", 0)
            if used >= 0.85 * int(value):
                advice, level = "connections_near", "warning"
        elif v.name == "slow_query_log" and value in ("OFF", "0"):
            advice, level = "slow_log_off", "info"
        elif v.name == "performance_schema" and value in ("OFF", "0"):
            advice, level = "ps_off", "warning"
        elif v.name == "log_bin" and value in ("OFF", "0"):
            advice, level = "binlog_off", "info"
        elif v.name == "innodb_flush_log_at_trx_commit" and value not in (None, "1"):
            advice, level = "not_durable", "warning"
        out.append(
            {
                "name": v.name,
                "group": v.group,
                "value": value,
                "editable": v.editable,
                "advice": advice,
                "level": level,
            }
        )
    return out


def set_variable(db: Session, name: str, value: str) -> None:
    if name not in EDITABLE:
        raise ValueError("not_editable")
    if name in _BOOL_VARS:
        if value.upper() not in ("ON", "OFF"):
            raise ValueError("bad_value")
        literal = value.upper()
    else:
        try:
            num = float(value)
        except ValueError:
            raise ValueError("bad_value") from None
        if num < 0:
            raise ValueError("bad_value")
        literal = str(num) if name == "long_query_time" else str(int(num))
    db.execute(text(f"SET GLOBAL {name} = {literal}"))


# ----------------------------------------------------------------------------- rules


RULES: dict[str, dict[str, Any]] = {
    # Each rule: when it warns and when it's critical. "down" means low values are bad.
    "connections_pct": {"enabled": True, "warning": 75, "critical": 90, "dir": "up"},
    "running": {"enabled": True, "warning": 20, "critical": 50, "dir": "up"},
    "avg_latency_ms": {"enabled": True, "warning": 50, "critical": 250, "dir": "up"},
    "slow_per_min": {"enabled": True, "warning": 5, "critical": 30, "dir": "up"},
    "buffer_hit_pct": {"enabled": True, "warning": 95, "critical": 90, "dir": "down"},
    "long_query_s": {"enabled": True, "warning": 30, "critical": 120, "dir": "up"},
    "lock_waits": {"enabled": True, "warning": 1, "critical": 5, "dir": "up"},
    "backup_age_h": {"enabled": True, "warning": 26, "critical": 50, "dir": "up"},
    "size_gb": {"enabled": False, "warning": 20, "critical": 50, "dir": "up"},
}
RULES_KEY = "db.alert_rules"
NOTIFY_KEY = "db.alert_email"


def _setting(db: Session, key: str) -> Any:
    row = db.get(SystemSetting, key)
    return None if row is None else row.value


def _put_setting(db: Session, key: str, value: Any) -> None:
    row = db.get(SystemSetting, key)
    if row is None:
        db.add(SystemSetting(key=key, value=value))
    else:
        row.value = value


def rules(db: Session) -> dict[str, dict[str, Any]]:
    saved = _setting(db, RULES_KEY) or {}
    out = {}
    for k, d in RULES.items():
        s = saved.get(k, {}) if isinstance(saved, dict) else {}
        out[k] = {**d, **{f: s[f] for f in ("enabled", "warning", "critical") if f in s}}
    return out


def save_rules(db: Session, new: dict[str, dict[str, Any]]) -> None:
    clean: dict[str, dict[str, Any]] = {}
    for k, v in new.items():
        if k not in RULES:
            continue
        w, c = float(v["warning"]), float(v["critical"])
        if (RULES[k]["dir"] == "up" and c < w) or (RULES[k]["dir"] == "down" and c > w):
            raise ValueError("limits_out_of_order")
        clean[k] = {"enabled": bool(v["enabled"]), "warning": w, "critical": c}
    _put_setting(db, RULES_KEY, clean)


def notify_on(db: Session) -> bool:
    return bool(_setting(db, NOTIFY_KEY) if _setting(db, NOTIFY_KEY) is not None else True)


def set_notify(db: Session, on: bool) -> None:
    _put_setting(db, NOTIFY_KEY, on)


def current_values(db: Session, sample: DbMetricSample) -> dict[str, float | None]:
    conn = db.connection()
    last_ok = db.scalar(
        select(DbBackup.finished_at)
        .where(DbBackup.status == "ok")
        .order_by(DbBackup.finished_at.desc())
        .limit(1)
    )
    first = db.scalar(select(DbMetricSample.taken_at).order_by(DbMetricSample.taken_at).limit(1))
    if last_ok is not None:
        backup_age: float | None = (utcnow() - last_ok).total_seconds() / 3600
    elif first is not None:
        # No backup ever: count from when monitoring started, so a new install isn't red at once.
        backup_age = (utcnow() - first).total_seconds() / 3600
    else:
        backup_age = None
    return {
        "connections_pct": round(100 * sample.connections / sample.max_connections, 1)
        if sample.max_connections
        else None,
        "running": float(sample.running),
        "avg_latency_ms": sample.avg_latency_ms,
        "slow_per_min": sample.slow_per_min,
        "buffer_hit_pct": sample.buffer_hit_pct,
        "long_query_s": _try(lambda: float(longest_query_s(conn)), None),
        "lock_waits": _try(lambda: float(current_lock_waits(conn)), None),
        "backup_age_h": round(backup_age, 1) if backup_age is not None else None,
        "size_gb": round(sample.size_bytes / 1024**3, 3),
    }


def severity(rule: dict[str, Any], value: float | None) -> str | None:
    if value is None or not rule["enabled"]:
        return None
    up = rule["dir"] == "up"
    if value >= rule["critical"] if up else value <= rule["critical"]:
        return "critical"
    if value >= rule["warning"] if up else value <= rule["warning"]:
        return "warning"
    return None


Notify = Callable[[DbAlert], None]


def evaluate(db: Session, sample: DbMetricSample, notify: Notify | None = None) -> list[DbAlert]:
    """Open, raise or close alerts against the rules. Returns the alerts opened now."""
    values = current_values(db, sample)
    opened: list[DbAlert] = []
    open_alerts = {
        a.rule: a for a in db.scalars(select(DbAlert).where(DbAlert.resolved_at.is_(None)))
    }
    for key, rule in rules(db).items():
        value = values.get(key)
        sev = severity(rule, value)
        alert = open_alerts.get(key)
        if sev is None:
            if alert is not None:
                alert.resolved_at = utcnow()
            continue
        assert value is not None
        threshold = rule[sev]
        if alert is None:
            alert = DbAlert(
                id=str(uuid.uuid4()),
                rule=key,
                severity=sev,
                value=value,
                peak=value,
                threshold=threshold,
                message=f"{key}={value}",
                notified=False,
            )
            db.add(alert)
            opened.append(alert)
        else:
            alert.value = value
            worse = (
                value > (alert.peak or value)
                if rule["dir"] == "up"
                else value < (alert.peak or value)
            )
            if worse:
                alert.peak = value
            if sev == "critical" and alert.severity != "critical":
                alert.severity, alert.threshold, alert.notified = "critical", threshold, False
                alert.acknowledged_at = None
                opened.append(alert)
    db.flush()
    if notify is not None:
        for a in opened:
            if not a.notified:
                try:
                    notify(a)
                    a.notified = True
                except Exception:
                    log.exception("Could not send the database alert email")
    return opened


# ----------------------------------------------------------------------------- health


def health_checks(db: Session, sample: DbMetricSample) -> list[dict[str, Any]]:
    """What needs a look now, worst first: live rule checks plus structural findings."""
    out: list[dict[str, Any]] = []
    values = current_values(db, sample)
    for key, rule in rules(db).items():
        sev = severity(rule, values.get(key))
        if sev:
            out.append({"key": key, "level": sev, "value": values.get(key), "threshold": rule[sev]})
    conn = db.connection()
    no_pk = _try(
        lambda: [
            r["name"]
            for r in _rows(
                conn,
                (
                    "SELECT t.table_name AS name FROM information_schema.tables t WHERE"
                    " t.table_schema = DATABASE()"
                    " AND t.table_type = 'BASE TABLE' AND NOT EXISTS (SELECT 1 FROM"
                    " information_schema.table_constraints c"
                    " WHERE c.table_schema = t.table_schema AND c.table_name = t.table_name AND"
                    " c.constraint_type = 'PRIMARY KEY')"
                ),
            )
        ],
        [],
    )
    if no_pk:
        out.append(
            {"key": "no_primary_key", "level": "warning", "value": len(no_pk), "items": no_pk[:10]}
        )
    frag = _try(
        lambda: [
            r["name"]
            for r in _rows(
                conn,
                (
                    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema ="
                    " DATABASE()"
                    " AND data_free > 64 * 1024 * 1024 AND data_free > 0.2 * (data_length +"
                    " index_length)"
                ),
            )
        ],
        [],
    )
    if frag:
        out.append({"key": "fragmented", "level": "info", "value": len(frag), "items": frag[:10]})
    full = _try(
        lambda: int(
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM performance_schema.events_statements_summary_by_digest"  # noqa: S608
                    " WHERE schema_name = DATABASE() AND sum_no_index_used > 0 AND avg_timer_wait"
                    " > 10 * 1e9" + _NOISE
                )
            ).scalar()
            or 0
        ),
        0,
    )
    if full:
        out.append({"key": "full_scans", "level": "info", "value": full})
    ps = _try(lambda: variables(conn, ("performance_schema",)).get("performance_schema"), None)
    if ps in ("OFF", "0"):
        out.append({"key": "ps_off", "level": "warning", "value": None})
    order = {"critical": 0, "warning": 1, "info": 2}
    return sorted(out, key=lambda c: order.get(c["level"], 3))


def score(checks: list[dict[str, Any]]) -> int:
    s = 100
    for c in checks:
        s -= {"critical": 30, "warning": 10, "info": 2}.get(c["level"], 0)
    return max(0, min(100, s))


def server_facts(db: Session) -> dict[str, Any]:
    conn = db.connection()
    st = status(conn)
    var = variables(
        conn,
        ("version", "version_comment", "hostname", "max_connections", "innodb_buffer_pool_size"),
    )
    tables_n = _try(
        lambda: int(
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()"
                )
            ).scalar()
            or 0
        ),
        0,
    )
    rows_n = _try(
        lambda: int(
            conn.execute(
                text(
                    "SELECT COALESCE(SUM(table_rows), 0) FROM information_schema.tables WHERE"
                    " table_schema = DATABASE()"
                )
            ).scalar()
            or 0
        ),
        0,
    )
    data = _try(
        lambda: _rows(
            conn,
            (
                "SELECT COALESCE(SUM(data_length), 0) AS d, COALESCE(SUM(index_length), 0) AS i,"
                " COALESCE(SUM(data_free), 0) AS f FROM information_schema.tables WHERE"
                " table_schema = DATABASE()"
            ),
        )[0],
        {"d": 0, "i": 0, "f": 0},
    )
    return {
        "version": var.get("version"),
        "flavour": var.get("version_comment"),
        "hostname": var.get("hostname"),
        "uptime_s": st.get("Uptime", 0),
        "max_connections": int(var.get("max_connections") or 0),
        "max_used_connections": st.get("Max_used_connections", 0),
        "buffer_pool_bytes": int(var.get("innodb_buffer_pool_size") or 0),
        "tables": tables_n,
        "rows": rows_n,
        "data_bytes": int(data["d"]),
        "index_bytes": int(data["i"]),
        "free_bytes": int(data["f"]),
        "aborted_connects": st.get("Aborted_connects", 0),
        "bytes_in": st.get("Bytes_received", 0),
        "bytes_out": st.get("Bytes_sent", 0),
        "mix": {k: st.get(f"Com_{k}", 0) for k in ("select", "insert", "update", "delete")},
    }


def size_growth(db: Session) -> float | None:
    """Bytes per day, from the oldest kept sample to now."""
    first = db.scalar(select(DbMetricSample).order_by(DbMetricSample.taken_at).limit(1))
    last = db.scalar(select(DbMetricSample).order_by(DbMetricSample.taken_at.desc()).limit(1))
    if first is None or last is None:
        return None
    days = (last.taken_at - first.taken_at).total_seconds() / 86400
    if days < 0.04:  # under an hour of history says nothing
        return None
    return (last.size_bytes - first.size_bytes) / days


# ----------------------------------------------------------------------------- backups


SCHEDULE_KEY = "db.backup_schedule"
DEFAULT_SCHEDULE: dict[str, Any] = {
    "enabled": False,
    "every": "daily",
    "time": "02:00",
    "weekday": 6,
    "timezone": "UTC",
    "keep_days": 14,
    "keep_count": 14,
}
EVERY_HOURS = {"6h": 6, "12h": 12, "daily": 24, "weekly": 168}


def schedule(db: Session) -> dict[str, Any]:
    saved = _setting(db, SCHEDULE_KEY)
    return {**DEFAULT_SCHEDULE, **(saved if isinstance(saved, dict) else {})}


def save_schedule(db: Session, value: dict[str, Any]) -> None:
    if value["every"] not in EVERY_HOURS or not re.match(
        r"^([01]\d|2[0-3]):[0-5]\d$", value["time"]
    ):
        raise ValueError("bad_schedule")
    ZoneInfo(value["timezone"])  # raises on an unknown zone
    _put_setting(db, SCHEDULE_KEY, {k: value[k] for k in DEFAULT_SCHEDULE})


def next_run(sched: dict[str, Any], after: datetime) -> datetime | None:
    """The next scheduled time after `after` (UTC), or None when switched off."""
    if not sched.get("enabled"):
        return None
    tz = ZoneInfo(sched.get("timezone") or "UTC")
    hh, mm = (int(x) for x in sched["time"].split(":"))
    local = after.astimezone(tz)
    hours = EVERY_HOURS[sched["every"]]
    anchor = local.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if hours == 168:
        anchor += timedelta(days=(int(sched.get("weekday", 6)) - anchor.weekday()) % 7)
    while anchor - timedelta(hours=hours) > local:
        anchor -= timedelta(hours=hours)
    while anchor <= local:
        anchor += timedelta(hours=hours)
    return anchor.astimezone(UTC)


def due(db: Session, now: datetime) -> bool:
    sched = schedule(db)
    if not sched["enabled"]:
        return False
    last = db.scalar(
        select(DbBackup.started_at)
        .where(DbBackup.trigger == "scheduled")
        .order_by(DbBackup.started_at.desc())
        .limit(1)
    )
    if last is None:
        # First run: wait for the scheduled time rather than backing up the moment it's switched on.
        nxt = next_run(sched, now - timedelta(minutes=2))
        return nxt is not None and nxt <= now
    nxt = next_run(sched, last)
    return nxt is not None and nxt <= now


class BackupBusyError(RuntimeError):
    pass


_job_lock = threading.Lock()


@dataclass
class Job:
    kind: str  # backup, restore
    backup_id: str
    started_at: datetime
    progress_bytes: int = 0


JOB: dict[str, Job | None] = {"current": None}


def busy() -> Job | None:
    return JOB["current"]


def _dump_cmd(cfg: DatabaseConfig) -> list[str]:
    exe = shutil.which("mysqldump")
    if exe is None:
        raise RuntimeError("mysqldump_missing")
    return [
        exe,
        f"--host={cfg.host}",
        f"--port={cfg.port}",
        f"--user={cfg.user}",
        "--single-transaction",
        "--hex-blob",
        "--quick",
        "--routines",
        "--triggers",
        "--no-tablespaces",
        "--set-gtid-purged=OFF",
        "--default-character-set=utf8mb4",
        # The panel's own bookkeeping stays out of backups, so restoring an old backup keeps
        # the list of backups (and the monitoring history) as it is now.
        *(f"--ignore-table={cfg.database}.{t}" for t in OWN_TABLES),
        cfg.database,
    ]


OWN_TABLES = ("db_backups", "db_metric_samples", "db_alerts")


def _env(cfg: DatabaseConfig) -> dict[str, str]:
    return {**os.environ, "MYSQL_PWD": cfg.password}


def _safe_file(directory: Path, name: str) -> Path:
    path = (directory / name).resolve()
    if path.parent != directory.resolve():
        raise ValueError("bad_file")
    return path


def file_path(directory: Path, backup: DbBackup) -> Path | None:
    if not backup.file_name:
        return None
    path = _safe_file(directory, backup.file_name)
    return path if path.is_file() else None


SessionFactory = Callable[[], Session]


def start_backup(
    session: SessionFactory,
    cfg: DatabaseConfig,
    directory: Path,
    *,
    trigger: str,
    by: str | None,
    note: str | None = None,
    wait: bool = False,
) -> str:
    """Start a backup in the background (or wait for it). Returns the backup's id."""
    if not _job_lock.acquire(blocking=False):
        raise BackupBusyError
    backup_id = str(uuid.uuid4())
    try:
        with session() as db:
            db.add(
                DbBackup(id=backup_id, status="running", trigger=trigger, created_by=by, note=note)
            )
            db.commit()
        JOB["current"] = Job("backup", backup_id, utcnow())
    except Exception:
        _job_lock.release()
        raise

    def run() -> None:
        try:
            _do_backup(session, cfg, directory, backup_id)
        finally:
            JOB["current"] = None
            _job_lock.release()

    if wait:
        run()
    else:
        threading.Thread(target=run, name="db-backup", daemon=True).start()
    return backup_id


def _do_backup(
    session: SessionFactory, cfg: DatabaseConfig, directory: Path, backup_id: str
) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    name = f"{cfg.database}-{utcnow():%Y%m%d-%H%M%S}-{backup_id[:8]}.sql.gz"
    path = _safe_file(directory, name)
    error: str | None = None
    tables_n: int | None = None
    try:
        with session() as db:
            tables_n = int(
                db.execute(
                    text(
                        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema ="
                        " DATABASE()"
                    )
                ).scalar()
                or 0
            )
        proc = subprocess.Popen(  # noqa: S603
            _dump_cmd(cfg), stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=_env(cfg)
        )
        assert proc.stdout is not None and proc.stderr is not None
        with gzip.open(path, "wb", compresslevel=6) as out:
            while chunk := proc.stdout.read(1024 * 256):
                out.write(chunk)
                job = JOB["current"]
                if job is not None:
                    job.progress_bytes += len(chunk)
        err = proc.stderr.read().decode(errors="replace")
        if proc.wait() != 0:
            error = (err.strip() or f"mysqldump exited with {proc.returncode}")[:2000]
    except Exception as exc:
        error = str(exc)[:2000]
    with session() as db:
        b = db.get(DbBackup, backup_id)
        if b is None:
            return
        b.finished_at = utcnow()
        b.tables = tables_n
        if error:
            b.status, b.error = "failed", error
            path.unlink(missing_ok=True)
        else:
            b.status, b.file_name, b.size_bytes = "ok", name, path.stat().st_size
        db.commit()


def prune(db: Session, directory: Path) -> int:
    """Delete backups past the schedule's keep rules (manual ones count too). Returns how many."""
    sched = schedule(db)
    ok = list(
        db.scalars(
            select(DbBackup).where(DbBackup.status == "ok").order_by(DbBackup.started_at.desc())
        )
    )
    cutoff = utcnow() - timedelta(days=int(sched["keep_days"]))
    removed = 0
    for i, b in enumerate(ok):
        if i < int(sched["keep_count"]) and b.started_at >= cutoff:
            continue
        if i < 1:
            continue  # always keep the newest good backup
        remove(db, directory, b)
        removed += 1
    db.execute(
        delete(DbBackup).where(
            DbBackup.status == "failed", DbBackup.started_at < utcnow() - timedelta(days=30)
        )
    )
    return removed


def remove(db: Session, directory: Path, b: DbBackup) -> None:
    path = file_path(directory, b)
    if path is not None:
        path.unlink(missing_ok=True)
    db.delete(b)


def start_restore(
    session: SessionFactory,
    cfg: DatabaseConfig,
    directory: Path,
    backup_id: str,
    *,
    by: str | None,
) -> str:
    """Back up what's there now, then load the chosen backup over it (in the background)."""
    with session() as db:
        b = db.get(DbBackup, backup_id)
        if b is None or b.status != "ok":
            raise ValueError("not_found")
        path = file_path(directory, b)
        if path is None:
            raise ValueError("file_missing")
        label = f"{b.started_at:%Y-%m-%d %H:%M} UTC"
    exe = shutil.which("mysql")
    if exe is None:
        raise RuntimeError("mysql_missing")
    if not _job_lock.acquire(blocking=False):
        raise BackupBusyError
    safety_id = str(uuid.uuid4())
    try:
        with session() as db:
            db.add(
                DbBackup(
                    id=safety_id,
                    status="running",
                    trigger="restore",
                    created_by=by,
                    note=f"Before restoring {label}",
                )
            )
            db.commit()
        JOB["current"] = Job("restore", backup_id, utcnow())
    except Exception:
        _job_lock.release()
        raise

    def run() -> None:
        try:
            _do_backup(session, cfg, directory, safety_id)
            with session() as db:
                safety = db.get(DbBackup, safety_id)
                if safety is None or safety.status != "ok":
                    log.error("Restore cancelled: the safety backup failed")
                    return
            cmd = [
                exe,
                f"--host={cfg.host}",
                f"--port={cfg.port}",
                f"--user={cfg.user}",
                "--default-character-set=utf8mb4",
                cfg.database,
            ]
            proc = subprocess.Popen(  # noqa: S603
                cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, env=_env(cfg)
            )
            assert proc.stdin is not None and proc.stderr is not None
            with gzip.open(path, "rb") as src:
                while chunk := src.read(1024 * 256):
                    proc.stdin.write(chunk)
            proc.stdin.close()
            err = proc.stderr.read().decode(errors="replace")
            code = proc.wait()
            with session() as db:
                safety = db.get(DbBackup, safety_id)
                if safety is not None:
                    safety.note = (
                        f"Before restoring {label}: restored"
                        if code == 0
                        else f"Before restoring {label}: restore failed: {err.strip()[:120]}"
                    )
                    db.commit()
        except Exception:
            log.exception("Restore failed")
        finally:
            JOB["current"] = None
            _job_lock.release()

    threading.Thread(target=run, name="db-restore", daemon=True).start()
    return safety_id
