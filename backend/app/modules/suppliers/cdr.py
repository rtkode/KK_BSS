"""Supplier CDRs over sFTP: sync status, "Sync now", the files fetched and their records.

The local folder and schedule are settings of the sFTP connection (Suppliers > setup, API step);
the work is done by app/services/cdr_import.py.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbDep, MetaDep, SettingsDep
from app.models import (
    RatedCharge,
    Supplier,
    SupplierCdrFile,
    SupplierCdrRun,
    SupplierConnection,
    Tenant,
    UsageDaily,
    UsageRecord,
)
from app.models.base import utcnow
from app.modules.suppliers.router import ManageCtx, ViewCtx, _record
from app.modules.usage.schemas import UsageOut
from app.services import cdr_import as svc
from app.services import rating, usage_view

router = APIRouter(prefix="/supplier-cdr", tags=["supplier-cdr"])


class FolderOut(BaseModel):
    path: str | None
    exists: bool
    writable: bool
    error: str | None
    default: bool


class RunOut(BaseModel):
    id: str
    trigger: str
    started_at: datetime
    finished_at: datetime | None
    ok: bool
    files_found: int
    files_downloaded: int
    files_imported: int
    files_failed: int
    rows_imported: int
    rows_duplicate: int
    rows_bad: int
    message: str | None
    actor_email: str | None
    usage: UsageOut | None = None


class CdrStatus(BaseModel):
    connection_id: str
    connection_name: str
    supplier_id: str
    supplier_name: str
    environment: str
    is_active: bool
    address: str
    folder: FolderOut
    sync_every: int
    next_sync: datetime | None
    files: dict[str, int]
    records: int
    unmatched: int
    last_run: RunOut | None
    runs: list[RunOut]


class CdrConnections(BaseModel):
    connections: list[CdrStatus]


class FileOut(BaseModel):
    id: str
    supplier_id: str
    supplier_name: str | None = None
    connection_id: str | None
    name: str
    source: str
    remote_path: str | None
    remote_modified: datetime | None
    local_path: str
    size: int
    status: str
    rows_total: int
    rows_imported: int
    rows_duplicate: int
    rows_bad: int
    rows_unmatched: int
    bad_lines: list[dict[str, Any]]
    error: str | None
    downloaded_at: datetime | None
    imported_at: datetime | None
    usage: UsageOut | None = None
    # Rated usage of the file: owed to the supplier (level 0) and billed to the partners under
    # the platform (level 1); records with no rate yet.
    rated_cost: float | None = None
    rated_billed: float | None = None
    rated_missing: int = 0
    rated_currency: str | None = None


def _with_rated(db: Session, items: list[FileOut]) -> list[FileOut]:
    got = rating.file_totals(db, [f.id for f in items])
    return [
        f.model_copy(update={
            "rated_cost": float(r.cost), "rated_billed": float(r.billed),
            "rated_missing": r.missing, "rated_currency": r.currency,
        }) if (r := got.get(f.id)) is not None else f
        for f in items
    ]  # fmt: skip


class FilesPage(BaseModel):
    total: int
    items: list[FileOut]


class RecordOut(BaseModel):
    # Rated: owed to the supplier (level 0), billed to the partner under the platform (level 1).
    rated_cost: float | None = None
    rated_billed: float | None = None
    rated_missing: int = 0
    id: str
    supplier_id: str
    file_id: str | None
    line_no: int | None
    supplier_event_id: str | None
    usage_type: str
    started_at: datetime
    ended_at: datetime | None
    iccid: str | None
    imsi: str | None
    msisdn: str | None
    sim_id: str | None
    tenant_id: uuid.UUID | None
    country_iso2: str | None
    mccmnc: str | None
    network: str | None
    bytes_total: int
    bytes_billable: int | None
    supplier_charge: Decimal | None
    seconds: int
    events: int
    match_status: str
    active_addon_id: str | None
    active_addon_name: str | None
    customer_service_id: str | None


class RecordsPage(BaseModel):
    total: int
    items: list[RecordOut]


class DailyOut(BaseModel):
    day: date
    usage_type: str
    country_iso2: str
    records: int
    unmatched: int
    bytes_total: int
    seconds: int
    events: int


class SyncIn(BaseModel):
    download: bool = True


def _run_records(db: Session, r: SupplierCdrRun) -> list[Any] | None:
    """Conditions for the records a sync added: from the files it read, created while it ran."""
    if not r.rows_imported or r.finished_at is None:
        return None
    files = db.scalars(
        select(SupplierCdrFile.id).where(
            SupplierCdrFile.connection_id == r.connection_id,
            SupplierCdrFile.imported_at >= r.started_at,
            SupplierCdrFile.imported_at <= r.finished_at,
        )
    ).all()
    if not files:
        return None
    return [UsageRecord.file_id.in_(files), UsageRecord.created_at >= r.started_at,
            UsageRecord.created_at <= r.finished_at]  # fmt: skip


def _run_out(db: DbDep, r: SupplierCdrRun) -> RunOut:
    out = RunOut.model_validate(r, from_attributes=True)
    conds = _run_records(db, r)
    if conds is None:
        return out
    t = usage_view.one(db, conds, cost=True, countries=True)
    return out.model_copy(update={"usage": UsageOut(**t.out(cost=True, countries=True))})


def _connection(db: DbDep, supplier_id: str, connection_id: str) -> SupplierConnection:
    c = db.get(SupplierConnection, connection_id)
    if c is None or c.supplier_id != supplier_id or c.protocol != "sftp":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


def _status(db: DbDep, settings: SettingsDep, c: SupplierConnection) -> CdrStatus:
    st = svc.status(db, settings, c)
    runs = db.scalars(
        select(SupplierCdrRun)
        .where(SupplierCdrRun.connection_id == c.id)
        .order_by(SupplierCdrRun.started_at.desc())
        .limit(10)
    ).all()
    out = [_run_out(db, r) for r in runs]
    return CdrStatus(
        connection_id=c.id, connection_name=c.name, supplier_id=c.supplier_id,
        supplier_name=c.supplier.name, environment=c.environment, is_active=c.is_active,
        address=c.base_url, folder=FolderOut(**st["folder"]), sync_every=st["sync_every"],
        next_sync=st["next_sync"], files=st["files"], records=st["records"],
        unmatched=st["unmatched"], last_run=out[0] if out else None, runs=out,
    )  # fmt: skip


@router.get("/connections", response_model=CdrConnections)
def list_connections(db: DbDep, settings: SettingsDep, ctx: ViewCtx) -> CdrConnections:
    """Every sFTP connection of every supplier, with its sync status."""
    rows = db.scalars(
        select(SupplierConnection)
        .join(Supplier, Supplier.id == SupplierConnection.supplier_id)
        .where(SupplierConnection.protocol == "sftp")
        .order_by(Supplier.name, SupplierConnection.sort_order)
    ).all()
    return CdrConnections(connections=[_status(db, settings, c) for c in rows])


@router.get("/suppliers/{supplier_id}/connections/{connection_id}", response_model=CdrStatus)
def connection_status(
    supplier_id: str, connection_id: str, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> CdrStatus:
    return _status(db, settings, _connection(db, supplier_id, connection_id))


@router.post("/suppliers/{supplier_id}/connections/{connection_id}/sync", response_model=CdrStatus)
async def sync_now(
    supplier_id: str,
    connection_id: str,
    body: SyncIn,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> CdrStatus:
    """Download new files from the sFTP server to the local folder and read them in (or, with
    download=false, only read what waits in the local folder)."""
    c = _connection(db, supplier_id, connection_id)
    try:
        run = await run_in_threadpool(
            svc.sync, db, settings, c, trigger="manual", actor=ctx.user.email,
            download=body.download,
        )  # fmt: skip
    except svc.CdrError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, exc.message) from exc
    _record(db, meta, ctx, "supplier.cdr_synced", c.supplier_id, None,
            {"connection": c.name, "ok": run.ok, "message": run.message})  # fmt: skip
    db.commit()
    return _status(db, settings, c)


class ScheduleIn(BaseModel):
    # Minutes between syncs ("" = off): each sync downloads new files, then reads them in.
    sync_every: Literal["", "15", "60", "360", "720", "1440"]


@router.put(
    "/suppliers/{supplier_id}/connections/{connection_id}/schedule", response_model=CdrStatus
)
def set_schedule(
    supplier_id: str,
    connection_id: str,
    body: ScheduleIn,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> CdrStatus:
    """Set how often the connection syncs on its own (the same setting as in the sFTP
    connection's settings)."""
    c = _connection(db, supplier_id, connection_id)
    before = str((c.settings or {}).get("sync_every") or "")
    c.settings = {**(c.settings or {}), "sync_every": body.sync_every}
    db.flush()
    _record(db, meta, ctx, "supplier.cdr_schedule_set", c.supplier_id, {"sync_every": before},
            {"connection": c.name, "sync_every": body.sync_every})  # fmt: skip
    db.commit()
    return _status(db, settings, c)


@router.get("/files", response_model=FilesPage)
def list_files(
    db: DbDep,
    ctx: ViewCtx,
    supplier_id: str | None = None,
    connection_id: str | None = None,
    file_status: Literal["downloaded", "imported", "failed", "duplicate"] | None = Query(
        None, alias="status"
    ),
    q: str | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
) -> FilesPage:
    conds = []
    if supplier_id:
        conds.append(SupplierCdrFile.supplier_id == supplier_id)
    if connection_id:
        conds.append(SupplierCdrFile.connection_id == connection_id)
    if file_status:
        conds.append(SupplierCdrFile.status == file_status)
    if q and q.strip():
        conds.append(SupplierCdrFile.name.contains(q.strip()))
    total = db.scalar(select(func.count()).select_from(SupplierCdrFile).where(*conds)) or 0
    rows = db.execute(
        select(SupplierCdrFile, Supplier.name)
        .join(Supplier, Supplier.id == SupplierCdrFile.supplier_id)
        .where(*conds)
        .order_by(func.coalesce(SupplierCdrFile.downloaded_at, SupplierCdrFile.created_at).desc())
        .offset(offset)
        .limit(limit)
    ).all()
    ids = [f.id for f, _ in rows if f.rows_imported or f.status == "imported"]
    used = usage_view.usage(db, [UsageRecord.file_id.in_(ids)], by=UsageRecord.file_id,
                            cost=True) if ids else {}  # fmt: skip
    items = [
        FileOut.model_validate(f, from_attributes=True).model_copy(update={
            "supplier_name": n,
            "usage": UsageOut(**used[f.id].out(cost=True)) if f.id in used else None,
        })
        for f, n in rows
    ]  # fmt: skip
    return FilesPage(total=total, items=_with_rated(db, items))


@router.post("/files/{file_id}/import", response_model=FileOut)
async def import_again(
    file_id: str, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> FileOut:
    """Read a file again (after a failure, or once the file was fixed in the local folder).
    Records already imported are skipped."""
    f = db.get(SupplierCdrFile, file_id)
    if f is None or f.connection_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    c = db.get(SupplierConnection, f.connection_id)
    if c is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "The file's sFTP connection was removed.")
    await run_in_threadpool(svc.import_file, db, settings, c, f)
    _record(db, meta, ctx, "supplier.cdr_file_imported", c.supplier_id, None,
            {"file": f.name, "status": f.status, "records": f.rows_imported})  # fmt: skip
    db.commit()
    name = c.supplier.name if c.supplier else None
    out = FileOut.model_validate(f, from_attributes=True).model_copy(update={"supplier_name": name})
    return _with_rated(db, [out])[0]


@router.get("/records", response_model=RecordsPage)
def list_records(
    db: DbDep,
    ctx: ViewCtx,
    supplier_id: str | None = None,
    file_id: str | None = None,
    match: Literal["matched", "unmatched"] | None = None,
    usage_type: Literal["data", "voice", "sms"] | None = None,
    q: str | None = Query(None, description="ICCID, IMSI or MSISDN (start of)"),
    day_from: date | None = Query(None, description="UTC; default 7 days back (not for a file)"),
    day_to: date | None = Query(None, description="UTC, inclusive; default today"),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
) -> RecordsPage:
    """Usage records, newest first. Always for a period (the table is partitioned by month,
    so only those months are read): the given days, or the last 7 days, or a file's."""
    conds = []
    if not file_id:
        today = utcnow().date()
        day_to = day_to or today
        day_from = day_from or day_to - timedelta(days=6)
    if day_from:
        conds.append(UsageRecord.started_at >= datetime.combine(day_from, datetime.min.time()))
    if day_to:
        end = datetime.combine(day_to + timedelta(days=1), datetime.min.time())
        conds.append(UsageRecord.started_at < end)
    if supplier_id:
        conds.append(UsageRecord.supplier_id == supplier_id)
    if file_id:
        conds.append(UsageRecord.file_id == file_id)
    if match:
        # Permanent (MVNO) SIMs have a status of their own, and are matched too.
        found = ("matched", "mvno") if match == "matched" else (match,)
        conds.append(UsageRecord.match_status.in_(found))
    if usage_type:
        conds.append(UsageRecord.usage_type == usage_type)
    if q and q.strip():
        d = q.strip()
        conds.append(or_(UsageRecord.iccid.startswith(d), UsageRecord.imsi.startswith(d),
                         UsageRecord.msisdn.startswith(d)))  # fmt: skip
    total = db.scalar(select(func.count()).select_from(UsageRecord).where(*conds)) or 0
    rows = db.scalars(
        select(UsageRecord)
        .where(*conds)
        .order_by(UsageRecord.started_at.desc(), UsageRecord.line_no)
        .offset(offset)
        .limit(limit)
    ).all()
    rated = rating.record_totals(db, [r.id for r in rows])
    items = []
    for r in rows:
        out = RecordOut.model_validate(r, from_attributes=True)
        if (x := rated.get(r.id)) is not None:
            out = out.model_copy(update={"rated_cost": float(x.cost),
                                         "rated_billed": float(x.billed),
                                         "rated_missing": x.missing})  # fmt: skip
        items.append(out)
    return RecordsPage(total=total, items=items)


@router.get("/daily", response_model=list[DailyOut])
def daily(
    db: DbDep,
    ctx: ViewCtx,
    supplier_id: str | None = None,
    day_from: date | None = None,
    day_to: date | None = None,
) -> list[DailyOut]:
    """Usage per day (UTC), type and country, from the running totals (default: 30 days)."""
    day_to = day_to or utcnow().date()
    day_from = day_from or day_to - timedelta(days=29)
    conds = [UsageDaily.day >= day_from, UsageDaily.day <= day_to]
    if supplier_id:
        conds.append(UsageDaily.supplier_id == supplier_id)
    rows = db.execute(
        select(
            UsageDaily.day, UsageDaily.usage_type, UsageDaily.country_iso2,
            func.sum(UsageDaily.records), func.sum(UsageDaily.unmatched),
            func.sum(UsageDaily.bytes_total), func.sum(UsageDaily.seconds),
            func.sum(UsageDaily.events),
        )
        .where(*conds)
        .group_by(UsageDaily.day, UsageDaily.usage_type, UsageDaily.country_iso2)
        .order_by(UsageDaily.day.desc(), UsageDaily.usage_type, UsageDaily.country_iso2)
    ).all()  # fmt: skip
    return [
        DailyOut(day=d, usage_type=u, country_iso2=c, records=int(r or 0),
                 unmatched=int(m or 0), bytes_total=int(b or 0), seconds=int(sec or 0),
                 events=int(e or 0))
        for d, u, c, r, m, b, sec, e in rows
    ]  # fmt: skip


# ---------------------------------------------------------------- usage without a rate


class SupplierGap(BaseModel):
    """Usage the supplier's rate card did not price (nor a charge in the CDR)."""

    supplier_id: str
    supplier_name: str
    country_iso2: str | None
    usage_type: str
    records: int
    bytes_total: int
    seconds: int
    sms: int
    first_day: date | None
    last_day: date | None
    reason: str  # no_country | no_rate | no_service_rate
    networks: list[str]


class PartnerGap(BaseModel):
    """Usage an account's rate card (from the account above) did not price."""

    level: int
    payer_id: uuid.UUID
    payer_name: str
    payee_id: uuid.UUID | None
    payee_name: str | None
    supplier_id: str
    country_iso2: str | None
    kind: str
    records: int
    first_day: date | None
    last_day: date | None


class MissingRates(BaseModel):
    suppliers: list[SupplierGap]
    partners: list[PartnerGap]


@router.get("/missing-rates", response_model=MissingRates)
def missing_rates(
    db: DbDep, ctx: ViewCtx, file_id: str | None = None, run_id: str | None = None
) -> MissingRates:
    """Countries (and usage types) in a file's or a sync's records that have no rate: on the
    supplier's rate card, and on the partners' rate cards when the usage was rated for them."""
    if file_id:
        conds: list[Any] = [UsageRecord.file_id == file_id]
    elif run_id and (r := db.get(SupplierCdrRun, run_id)) is not None:
        got = _run_records(db, r)
        if got is None:
            return MissingRates(suppliers=[], partners=[])
        conds = got
    else:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Give a file or a sync.")
    gaps = usage_view.unpriced(db, conds)
    rows = db.execute(
        select(RatedCharge.level, RatedCharge.payer_id, RatedCharge.payee_id,
               RatedCharge.supplier_id, RatedCharge.country_iso2, RatedCharge.kind,
               func.count(), func.min(RatedCharge.occurred_at), func.max(RatedCharge.occurred_at))
        .join(UsageRecord, UsageRecord.id == RatedCharge.usage_id)
        .where(*conds, RatedCharge.status == "missing_rate", RatedCharge.level >= 1)
        .group_by(RatedCharge.level, RatedCharge.payer_id, RatedCharge.payee_id,
                  RatedCharge.supplier_id, RatedCharge.country_iso2, RatedCharge.kind)
    ).all()  # fmt: skip
    sup_ids = {g.supplier_id for g in gaps}
    suppliers = dict(db.execute(select(Supplier.id, Supplier.name).where(
        Supplier.id.in_(sup_ids or {""}))).tuples().all())  # fmt: skip
    accounts = {x for r in rows for x in (r[1], r[2]) if x is not None}
    names = dict(db.execute(select(Tenant.id, Tenant.name).where(
        Tenant.id.in_(accounts))).tuples().all()) if accounts else {}  # fmt: skip

    def day(v: Any) -> date | None:
        return v.date() if isinstance(v, datetime) else v

    return MissingRates(
        suppliers=[SupplierGap(
            supplier_id=g.supplier_id, supplier_name=suppliers.get(g.supplier_id, g.supplier_id),
            country_iso2=g.country_iso2, usage_type=g.usage_type, records=g.records,
            bytes_total=g.bytes_total, seconds=g.seconds, sms=g.sms, first_day=g.first_day,
            last_day=g.last_day, reason=g.reason, networks=sorted(g.networks),
        ) for g in gaps],
        partners=sorted((PartnerGap(
            level=lv, payer_id=payer, payer_name=names.get(payer, "—"), payee_id=payee,
            payee_name=names.get(payee) if payee else None, supplier_id=sid,
            country_iso2=iso2, kind=kind, records=int(n), first_day=day(lo), last_day=day(hi),
        ) for lv, payer, payee, sid, iso2, kind, n, lo, hi in rows),
            key=lambda g: (g.level, g.payer_name, -g.records)),
    )  # fmt: skip
