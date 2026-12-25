"""Settings > Database server > Remove data: chosen partners, resellers and suppliers, each with
everything that belongs to it (Super Admin). The one-time code is Fresh start's
(POST /cleanup/code); it is optional here while CODE_REQUIRED is off.

1. GET  /removal          every partner, reseller and supplier, with what goes along with each
2. POST /removal/preview  exactly what would be removed for a choice
3. POST /removal/run      (code +) typed confirmation (+ optional backup first), then remove
"""

from __future__ import annotations

import shutil
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbDep, MetaDep, SettingsDep
from app.models import DbBackup
from app.modules.system import fresh_start_router as fresh
from app.modules.system.database_router import AdminCtx, _record
from app.services import data_removal as svc
from app.services import db_monitor as mon
from app.services import email_code
from app.services import fresh_start as fs
from app.services.media import media_url

router = APIRouter(prefix="/system/database/removal", tags=["system"])

# Off while the data is still test data. Turn on to ask for the one-time code every time; a code
# that is given is checked either way.
CODE_REQUIRED = False


class RemovalAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: Literal["partner", "reseller"]
    status: str
    parent_name: str | None
    depth: int
    logo_url: str | None
    accounts_below: int
    customers: int
    sims: int
    live_paid_orders: int


class RemovalSupplier(BaseModel):
    id: str
    code: str
    name: str
    kind: str
    status: str
    parent_name: str | None
    partners: int
    catalogues: int
    sims: int
    live_paid_orders: int


class RemovalInfo(BaseModel):
    accounts: list[RemovalAccount]
    suppliers: list[RemovalSupplier]
    code_required: bool
    code_by_email: bool
    has_app: bool
    backups_ok: bool
    last_backup_at: datetime | None


class RemovalIn(BaseModel):
    accounts: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    suppliers: list[str] = Field(default_factory=list, max_length=500)
    # SIMs still free in a removed account's stock: back to the account above, or deleted too.
    free_sims: Literal["return", "delete"] = "return"


class RemovalPreviewOut(fresh.CleanupPreviewOut):
    accounts: list[str]
    suppliers: list[str]
    sims_returned: int
    live_paid_orders: int
    confirm_word: str


class RemovalRunIn(RemovalIn):
    code: str | None = Field(default=None, min_length=4, max_length=8)
    confirm_word: str = Field(max_length=250)
    backup_first: bool = True
    confirm: Literal[True]


class RemovalRunOut(RemovalPreviewOut):
    backup_id: str | None


def _err(exc: svc.RemovalError) -> HTTPException:
    return HTTPException(404 if exc.detail == "not_found" else 422, exc.detail)


def _plan(db: DbDep, form: RemovalIn) -> svc.Plan:
    try:
        return svc.resolve(db, form.accounts, form.suppliers)
    except svc.RemovalError as exc:
        raise _err(exc) from None


def _out(o: svc.Outcome, word: str) -> RemovalPreviewOut:
    return RemovalPreviewOut(
        **fresh.outcome(set(), o.result).model_dump(),
        accounts=o.accounts,
        suppliers=o.suppliers,
        sims_returned=o.sims_returned,
        live_paid_orders=o.live_paid_orders,
        confirm_word=word,
    )


@router.get("", response_model=RemovalInfo)
def removal_info(db: DbDep, ctx: AdminCtx) -> RemovalInfo:
    last = (
        db.query(DbBackup)
        .filter(DbBackup.status == "ok")
        .order_by(DbBackup.finished_at.desc())
        .first()
    )
    accounts = []
    for a in svc.list_accounts(db):
        row = dict(a.__dict__)
        accounts.append(RemovalAccount(logo_url=media_url(row.pop("logo_file")), **row))
    return RemovalInfo(
        accounts=accounts,
        suppliers=[RemovalSupplier(**s.__dict__) for s in svc.list_suppliers(db)],
        code_required=CODE_REQUIRED,
        code_by_email=email_code.available(db, ctx.user, "cleanup"),
        has_app=bool(ctx.user.totp_enabled and ctx.user.totp_secret_enc),
        backups_ok=bool(shutil.which("mysqldump") and shutil.which("mysql")),
        last_backup_at=last.finished_at if last else None,
    )


@router.post("/preview", response_model=RemovalPreviewOut)
async def removal_preview(
    form: RemovalIn, request: Request, db: DbDep, ctx: AdminCtx
) -> RemovalPreviewOut:
    """What would go, counted by doing it and rolling back. Nothing is changed."""
    fresh.guard(ctx)

    def work() -> RemovalPreviewOut:
        word = svc.confirm_word(_plan(db, form))
        db.commit()  # nothing of ours holds a transaction open while the big one runs
        o = svc.preview(fresh.engine_of(request), form.accounts, form.suppliers, form.free_sims)
        return _out(o, word)

    try:
        return await run_in_threadpool(work)
    except svc.RemovalError as exc:
        raise _err(exc) from None
    except fs.CleanupError as exc:
        raise fresh.error(exc) from None


@router.post("/run", response_model=RemovalRunOut)
def removal_run(
    form: RemovalRunIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> RemovalRunOut:
    """Remove them. Needs the confirmation words, and the one-time code when it is required;
    takes a backup first unless told not to, and stops if that backup fails."""
    fresh.guard(ctx)
    word = svc.confirm_word(_plan(db, form))
    if form.confirm_word.strip().casefold() != word.casefold():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "confirm_word_mismatch")
    if mon.busy() is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "backup_busy")
    if form.code is not None:
        fresh.check_code(request, db, settings, ctx, form.code)
    elif CODE_REQUIRED:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid_code")
    db.commit()  # the used code (and 2FA step) is spent whatever happens next

    backup_id: str | None = None
    if form.backup_first:
        backup_id = fresh.backup_first(request, db, settings, ctx, "Before removing data")
    db.commit()
    try:
        o = svc.run(
            fresh.engine_of(request), form.accounts, form.suppliers, form.free_sims, ctx.user.email
        )
    except svc.RemovalError as exc:
        raise _err(exc) from None
    except fs.CleanupError as exc:
        raise fresh.error(exc) from None
    out = _out(o, word)
    _record(
        db,
        meta,
        ctx,
        "database.data_removed",
        accounts=o.accounts,
        account_ids=[str(x) for x in form.accounts],
        suppliers=o.suppliers,
        supplier_ids=form.suppliers,
        free_sims=form.free_sims,
        sims_returned=o.sims_returned,
        live_paid_orders=o.live_paid_orders,
        removed_total=out.removed_total,
        removed=out.groups,
        backup_id=backup_id,
        with_code=form.code is not None,
    )
    db.commit()
    return RemovalRunOut(**out.model_dump(), backup_id=backup_id)
