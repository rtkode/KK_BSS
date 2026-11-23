"""Settings > Database server: the control panel (Super Admin only).

Health with graphs, what makes the database slow, tables, server settings, backups and alerts.
Moving to another server stays in database_router (the switch wizard).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.deps import DbDep, MetaDep, SettingsDep
from app.models import DbAlert, DbBackup, DbMetricSample
from app.models.base import utcnow
from app.modules.system.database_router import AdminCtx, Confirm, _reauth, _record
from app.services import db_monitor as mon

router = APIRouter(prefix="/system/database", tags=["system"])

Range = Literal["1h", "6h", "24h", "7d"]


# ----------------------------------------------------------------------------- schemas


class DbPoint(BaseModel):
    t: datetime
    v: float | None
    flag: bool


class SpikeOut(BaseModel):
    metric: str
    start: datetime
    end: datetime
    peak: float
    baseline: float
    kind: str


class SeriesOut(BaseModel):
    metric: str
    baseline: float | None
    points: list[DbPoint]
    warning: float | None
    critical: float | None


class DbCheckOut(BaseModel):
    key: str
    level: str
    value: float | None = None
    threshold: float | None = None
    items: list[str] = []


class NowOut(BaseModel):
    taken_at: datetime
    qps: float
    connections: int
    max_connections: int
    running: int
    avg_latency_ms: float | None
    buffer_hit_pct: float | None
    slow_per_min: float
    lock_waits: float
    size_bytes: int


class ServerOut(BaseModel):
    version: str | None
    flavour: str | None
    hostname: str | None
    uptime_s: int
    max_connections: int
    max_used_connections: int
    buffer_pool_bytes: int
    tables: int
    rows: int
    data_bytes: int
    index_bytes: int
    free_bytes: int
    aborted_connects: int
    bytes_in: int
    bytes_out: int
    mix: dict[str, int]


class BackupBrief(BaseModel):
    last_ok_at: datetime | None
    last_status: str | None
    next_at: datetime | None
    count: int
    total_bytes: int


class AlertBrief(BaseModel):
    open: int
    critical: int
    unacknowledged: int


class HealthOut(BaseModel):
    score: int
    status: Literal["healthy", "degraded", "critical"]
    now: NowOut
    server: ServerOut
    checks: list[DbCheckOut]
    series: list[SeriesOut]
    spikes: list[SpikeOut]
    growth_bytes_per_day: float | None
    history_from: datetime | None
    backup: BackupBrief
    alerts: AlertBrief
    monitor_running: bool


class StatementOut(BaseModel):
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


class RunningOut(BaseModel):
    id: int
    user: str | None
    host: str | None
    db: str | None
    command: str | None
    time: int
    state: str | None
    info: str | None


class LockWaitOut(BaseModel):
    wait_age_secs: int | None
    locked_table: str | None
    locked_type: str | None
    waiting_pid: int | None
    waiting_query: str | None
    blocking_pid: int | None
    blocking_query: str | None


class QueriesOut(BaseModel):
    statements: list[StatementOut] | None
    running: list[RunningOut] | None
    lock_waits: list[LockWaitOut] | None


class KillIn(BaseModel):
    pid: int = Field(ge=1)
    connection: bool = False


class TableOut(BaseModel):
    name: str
    engine: str | None
    est_rows: int | None
    data_bytes: int | None
    index_bytes: int | None
    free_bytes: int | None
    frag_pct: float
    collation: str | None
    create_time: datetime | None
    update_time: datetime | None
    auto_increment: int | None
    has_pk: bool
    indexes: int
    full_scan_rows: int
    unused_indexes: list[str]


class TableActionOut(BaseModel):
    table: str
    action: str
    messages: list[str]


class VariableOut(BaseModel):
    name: str
    group: str
    value: str | None
    editable: bool
    advice: str | None
    level: str


class VariableIn(BaseModel):
    value: str = Field(min_length=1, max_length=40)


class BackupOut(BaseModel):
    id: str
    started_at: datetime
    finished_at: datetime | None
    status: str
    trigger: str
    file_name: str | None
    size_bytes: int | None
    tables: int | None
    error: str | None
    created_by: str | None
    note: str | None
    file_present: bool


class ScheduleIO(BaseModel):
    enabled: bool
    every: Literal["6h", "12h", "daily", "weekly"]
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    weekday: int = Field(ge=0, le=6)
    timezone: str = Field(min_length=1, max_length=64)
    keep_days: int = Field(ge=1, le=3650)
    keep_count: int = Field(ge=1, le=1000)


class JobOut(BaseModel):
    kind: str
    backup_id: str
    started_at: datetime
    progress_bytes: int


class BackupsOut(BaseModel):
    schedule: ScheduleIO
    next_at: datetime | None
    items: list[BackupOut]
    job: JobOut | None
    directory: str
    tools_ok: bool
    free_disk_bytes: int | None


class RuleIO(BaseModel):
    enabled: bool
    warning: float
    critical: float


class RuleOut(RuleIO):
    key: str
    dir: str
    current: float | None
    level: str | None


class AlertOut(BaseModel):
    id: str
    rule: str
    severity: str
    opened_at: datetime
    resolved_at: datetime | None
    acknowledged_at: datetime | None
    acknowledged_by: str | None
    value: float | None
    peak: float | None
    threshold: float | None
    notified: bool


class AlertsOut(BaseModel):
    rules: list[RuleOut]
    email: bool
    items: list[AlertOut]


class RulesIn(BaseModel):
    rules: dict[str, RuleIO]
    email: bool


class RestoreIn(Confirm):
    pass


class DbJobStarted(BaseModel):
    id: str


# ----------------------------------------------------------------------------- helpers


def _session_factory(request: Request) -> mon.SessionFactory:
    return request.app.state.database.session  # type: ignore[no-any-return]


def _bad(detail: str, code: int = status.HTTP_422_UNPROCESSABLE_CONTENT) -> HTTPException:
    return HTTPException(code, detail)


def _backup_out(b: DbBackup, directory: Any) -> BackupOut:
    return BackupOut(
        id=b.id,
        started_at=b.started_at,
        finished_at=b.finished_at,
        status=b.status,
        trigger=b.trigger,
        file_name=b.file_name,
        size_bytes=b.size_bytes,
        tables=b.tables,
        error=b.error,
        created_by=b.created_by,
        note=b.note,
        file_present=mon.file_path(directory, b) is not None,
    )


# ----------------------------------------------------------------------------- health


@router.get("/health", response_model=HealthOut)
def health(
    db: DbDep, settings: SettingsDep, ctx: AdminCtx, range: Annotated[Range, Query()] = "6h"
) -> HealthOut:
    sample = mon.fresh_sample(db)
    rules = mon.rules(db)
    checks = mon.health_checks(db, sample)
    sc = mon.score(checks)
    span = mon.RANGES[range]
    all_series = mon.series(db, span, rules)
    rule_of = {
        "avg_latency_ms": "avg_latency_ms",
        "slow_per_min": "slow_per_min",
        "buffer_hit_pct": "buffer_hit_pct",
        "running": "running",
    }
    series_out = []
    for s in all_series:
        r = rules.get(rule_of.get(s.metric, ""), {})
        on = bool(r.get("enabled"))
        series_out.append(
            SeriesOut(
                metric=s.metric,
                baseline=s.baseline,
                points=[
                    DbPoint(t=t, v=v, flag=f) for (t, v), f in zip(s.points, s.flagged, strict=True)
                ],
                warning=r.get("warning") if on else None,
                critical=r.get("critical") if on else None,
            )
        )
    spikes = sorted(
        (sp for s in all_series for sp in s.spikes), key=lambda x: x.start, reverse=True
    )
    ok = list(db.scalars(select(DbBackup).where(DbBackup.status == "ok")))
    last = db.scalar(select(DbBackup).order_by(DbBackup.started_at.desc()).limit(1))
    last_ok = max((b.finished_at for b in ok if b.finished_at), default=None)
    open_alerts = list(db.scalars(select(DbAlert).where(DbAlert.resolved_at.is_(None))))
    first = db.scalar(select(DbMetricSample.taken_at).order_by(DbMetricSample.taken_at).limit(1))
    level = (
        "critical"
        if any(c["level"] == "critical" for c in checks)
        else ("degraded" if any(c["level"] == "warning" for c in checks) else "healthy")
    )
    return HealthOut(
        score=sc,
        status=level,
        now=NowOut(
            taken_at=sample.taken_at,
            qps=sample.qps,
            connections=sample.connections,
            max_connections=sample.max_connections,
            running=sample.running,
            avg_latency_ms=sample.avg_latency_ms,
            buffer_hit_pct=sample.buffer_hit_pct,
            slow_per_min=sample.slow_per_min,
            lock_waits=sample.lock_waits,
            size_bytes=sample.size_bytes,
        ),
        server=ServerOut(**mon.server_facts(db)),
        checks=[DbCheckOut(**c) for c in checks],
        series=series_out,
        spikes=[SpikeOut(**sp.__dict__) for sp in spikes[:20]],
        growth_bytes_per_day=mon.size_growth(db),
        history_from=first,
        backup=BackupBrief(
            last_ok_at=last_ok,
            last_status=last.status if last else None,
            next_at=mon.next_run(mon.schedule(db), utcnow()),
            count=len(ok),
            total_bytes=sum(b.size_bytes or 0 for b in ok),
        ),
        alerts=AlertBrief(
            open=len(open_alerts),
            critical=sum(a.severity == "critical" for a in open_alerts),
            unacknowledged=sum(a.acknowledged_at is None for a in open_alerts),
        ),
        monitor_running=bool(settings.db_monitor and settings.app_env != "test"),
    )


# ----------------------------------------------------------------------------- queries


@router.get("/queries", response_model=QueriesOut)
def queries(
    db: DbDep,
    ctx: AdminCtx,
    order: Annotated[Literal["total", "avg", "count", "rows"], Query()] = "total",
) -> QueriesOut:
    st = mon.top_statements(db, order)
    run = mon.running(db)
    locks = mon.lock_waits(db)
    return QueriesOut(
        statements=[StatementOut(**s.__dict__) for s in st] if st is not None else None,
        running=[RunningOut(**{**r, "time": int(r["time"] or 0)}) for r in run]
        if run is not None
        else None,
        lock_waits=[LockWaitOut(**r) for r in locks] if locks is not None else None,
    )


@router.post("/queries/kill", status_code=status.HTTP_204_NO_CONTENT)
def kill_query(form: KillIn, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> None:
    try:
        mon.kill(db, form.pid, connection=form.connection)
    except ValueError as exc:
        raise _bad(str(exc)) from None
    except Exception as exc:
        raise _bad("kill_failed", status.HTTP_409_CONFLICT) from exc
    _record(db, meta, ctx, "database.query_killed", pid=form.pid, connection=form.connection)
    db.commit()


@router.post("/queries/reset", status_code=status.HTTP_204_NO_CONTENT)
def reset_stats(db: DbDep, meta: MetaDep, ctx: AdminCtx) -> None:
    try:
        mon.reset_statement_stats(db)
    except Exception as exc:
        raise _bad("reset_failed", status.HTTP_409_CONFLICT) from exc
    _record(db, meta, ctx, "database.query_stats_reset")
    db.commit()


# ----------------------------------------------------------------------------- tables and settings


@router.get("/tables", response_model=list[TableOut])
def list_tables(db: DbDep, ctx: AdminCtx) -> list[TableOut]:
    return [TableOut(**r) for r in mon.tables(db)]


@router.post("/tables/{name}/{action}", response_model=TableActionOut)
def table_action(
    name: str,
    action: Literal["analyze", "optimize", "check"],
    db: DbDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> TableActionOut:
    try:
        rows = mon.table_action(db, name, action)
    except ValueError:
        raise _bad("unknown_table", status.HTTP_404_NOT_FOUND) from None
    _record(db, meta, ctx, f"database.table_{action}", table=name)
    db.commit()
    msgs = [f"{r.get('msg_type', '')}: {r.get('msg_text', '')}".strip(": ") for r in rows]
    return TableActionOut(table=name, action=action, messages=msgs)


@router.get("/variables", response_model=list[VariableOut])
def list_variables(db: DbDep, ctx: AdminCtx) -> list[VariableOut]:
    return [VariableOut(**v) for v in mon.settings_view(db)]


@router.put("/variables/{name}", response_model=list[VariableOut])
def set_variable(
    name: str, form: VariableIn, db: DbDep, meta: MetaDep, ctx: AdminCtx
) -> list[VariableOut]:
    before = next((v["value"] for v in mon.settings_view(db) if v["name"] == name), None)
    try:
        mon.set_variable(db, name, form.value)
    except ValueError as exc:
        raise _bad(str(exc)) from None
    except Exception as exc:
        raise _bad("set_failed", status.HTTP_409_CONFLICT) from exc
    _record(db, meta, ctx, "database.variable_set", name=name, before=before, value=form.value)
    db.commit()
    return [VariableOut(**v) for v in mon.settings_view(db)]


# ----------------------------------------------------------------------------- backups


@router.get("/job", response_model=JobOut | None)
def current_job() -> JobOut | None:
    """Whether a backup or restore is running. Open to anyone and touches no table, so the
    screen can follow a restore while every other request is paused."""
    job = mon.busy()
    return JobOut(**job.__dict__) if job else None


@router.get("/backups", response_model=BackupsOut)
def list_backups(db: DbDep, settings: SettingsDep, ctx: AdminCtx) -> BackupsOut:
    import shutil

    d = settings.backup_dir
    items = list(db.scalars(select(DbBackup).order_by(DbBackup.started_at.desc()).limit(200)))
    job = mon.busy()
    try:
        free = shutil.disk_usage(d if d.exists() else d.parent).free
    except OSError:
        free = None
    sched = mon.schedule(db)
    return BackupsOut(
        schedule=ScheduleIO(**sched),
        next_at=mon.next_run(sched, utcnow()),
        items=[_backup_out(b, d) for b in items],
        job=JobOut(**job.__dict__) if job else None,
        directory=str(d),
        tools_ok=bool(shutil.which("mysqldump") and shutil.which("mysql")),
        free_disk_bytes=free,
    )


@router.put("/backups/schedule", response_model=ScheduleIO)
def save_schedule(form: ScheduleIO, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> ScheduleIO:
    try:
        mon.save_schedule(db, form.model_dump())
    except Exception:
        raise _bad("bad_schedule") from None
    _record(db, meta, ctx, "database.backup_schedule_saved", **form.model_dump())
    db.commit()
    return ScheduleIO(**mon.schedule(db))


@router.post("/backups", response_model=DbJobStarted, status_code=status.HTTP_202_ACCEPTED)
def run_backup(
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
    wait: Annotated[bool, Query()] = False,
) -> DbJobStarted:
    cfg = request.app.state.db_config
    try:
        bid = mon.start_backup(
            _session_factory(request),
            cfg,
            settings.backup_dir,
            trigger="manual",
            by=ctx.user.email,
            wait=wait,
        )
    except mon.BackupBusyError:
        raise _bad("backup_busy", status.HTTP_409_CONFLICT) from None
    _record(db, meta, ctx, "database.backup_started", backup_id=bid)
    db.commit()
    return DbJobStarted(id=bid)


@router.get("/backups/{backup_id}/download")
def download_backup(
    backup_id: str, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: AdminCtx
) -> FileResponse:
    b = db.get(DbBackup, backup_id)
    path = mon.file_path(settings.backup_dir, b) if b else None
    if b is None or path is None:
        raise _bad("not_found", status.HTTP_404_NOT_FOUND)
    _record(db, meta, ctx, "database.backup_downloaded", backup_id=backup_id)
    db.commit()
    return FileResponse(path, media_type="application/gzip", filename=b.file_name)


@router.delete("/backups/{backup_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_backup(
    backup_id: str, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: AdminCtx
) -> None:
    b = db.get(DbBackup, backup_id)
    if b is None:
        raise _bad("not_found", status.HTTP_404_NOT_FOUND)
    if b.status == "running":
        raise _bad("backup_busy", status.HTTP_409_CONFLICT)
    mon.remove(db, settings.backup_dir, b)
    _record(db, meta, ctx, "database.backup_deleted", backup_id=backup_id)
    db.commit()


@router.post(
    "/backups/{backup_id}/restore",
    response_model=DbJobStarted,
    status_code=status.HTTP_202_ACCEPTED,
)
def restore_backup(
    backup_id: str,
    form: RestoreIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> DbJobStarted:
    """Load a backup over the live database. A fresh backup is taken first, so this can be
    undone by restoring that one. Needs the password (and code) again."""
    _reauth(request, db, settings, ctx.user, form)
    try:
        sid = mon.start_restore(
            _session_factory(request),
            request.app.state.db_config,
            settings.backup_dir,
            backup_id,
            by=ctx.user.email,
        )
    except mon.BackupBusyError:
        raise _bad("backup_busy", status.HTTP_409_CONFLICT) from None
    except (ValueError, RuntimeError) as exc:
        raise _bad(
            str(exc), status.HTTP_404_NOT_FOUND if "not_found" in str(exc) else 422
        ) from None
    _record(db, meta, ctx, "database.restore_started", backup_id=backup_id, safety_backup_id=sid)
    db.commit()
    return DbJobStarted(id=sid)


# ----------------------------------------------------------------------------- alerts


def _alerts_out(db: DbDep) -> AlertsOut:
    sample = mon.fresh_sample(db)
    values = mon.current_values(db, sample)
    rules = mon.rules(db)
    items = list(db.scalars(select(DbAlert).order_by(DbAlert.opened_at.desc()).limit(100)))
    return AlertsOut(
        rules=[
            RuleOut(
                key=k,
                enabled=r["enabled"],
                warning=r["warning"],
                critical=r["critical"],
                dir=r["dir"],
                current=values.get(k),
                level=mon.severity(r, values.get(k)),
            )
            for k, r in rules.items()
        ],
        email=mon.notify_on(db),
        items=[
            AlertOut(
                id=a.id,
                rule=a.rule,
                severity=a.severity,
                opened_at=a.opened_at,
                resolved_at=a.resolved_at,
                acknowledged_at=a.acknowledged_at,
                acknowledged_by=a.acknowledged_by,
                value=a.value,
                peak=a.peak,
                threshold=a.threshold,
                notified=a.notified,
            )
            for a in items
        ],
    )


@router.get("/alerts", response_model=AlertsOut)
def list_alerts(db: DbDep, ctx: AdminCtx) -> AlertsOut:
    return _alerts_out(db)


@router.put("/alerts/rules", response_model=AlertsOut)
def save_rules(form: RulesIn, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> AlertsOut:
    try:
        mon.save_rules(db, {k: v.model_dump() for k, v in form.rules.items()})
    except ValueError as exc:
        raise _bad(str(exc)) from None
    mon.set_notify(db, form.email)
    _record(db, meta, ctx, "database.alert_rules_saved", email=form.email)
    db.commit()
    # Check right away, so a changed limit opens or closes alerts without waiting a minute.
    mon.evaluate(db, mon.fresh_sample(db))
    db.commit()
    return _alerts_out(db)


@router.post("/alerts/{alert_id}/ack", response_model=AlertsOut)
def acknowledge(alert_id: str, db: DbDep, ctx: AdminCtx) -> AlertsOut:
    a = db.get(DbAlert, alert_id)
    if a is None:
        raise _bad("not_found", status.HTTP_404_NOT_FOUND)
    a.acknowledged_at, a.acknowledged_by = utcnow(), ctx.user.email
    db.commit()
    return _alerts_out(db)


@router.post("/alerts/check", response_model=AlertsOut)
def check_now(db: DbDep, ctx: AdminCtx) -> AlertsOut:
    sample = mon.take_sample(db)
    mon.evaluate(db, sample)
    db.commit()
    return _alerts_out(db)
