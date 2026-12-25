"""Settings > Database server > Fresh start: clear test data before going live (Super Admin).

1. GET  /cleanup          the groups, what each holds now and what is kept by default
2. POST /cleanup/preview  exactly what would be removed for a choice of groups to keep
3. POST /cleanup/code     email a one-time code to the Super Admin
4. POST /cleanup/run      code + typed confirmation (+ optional backup first), then clear
"""

from __future__ import annotations

import shutil
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import Engine
from starlette.concurrency import run_in_threadpool

from app.core.crypto import Encryptor
from app.core.deps import DbDep, MetaDep, SettingsDep
from app.core.security import verify_totp
from app.models import DbBackup
from app.modules.system.database_router import AdminCtx, _record
from app.services import db_monitor as mon
from app.services import email_code
from app.services import fresh_start as fs

router = APIRouter(prefix="/system/database/cleanup", tags=["system"])

CONFIRM_WORD = "FRESH START"


class CleanupGroupOut(BaseModel):
    key: str
    kind: Literal["activity", "master"]
    tables: list[str]
    requires: list[str]
    keep_by_default: bool
    rows: int


class CleanupInfo(BaseModel):
    groups: list[CleanupGroupOut]
    always_kept: list[str]
    confirm_word: str
    code_by_email: bool
    has_app: bool
    backups_ok: bool
    last_backup_at: datetime | None


class CleanupKeepIn(BaseModel):
    keep: list[str] = Field(default_factory=list, max_length=50)


class CleanupTableOut(BaseModel):
    table: str
    group: str | None
    before: int
    removed: int


class CleanupPreviewOut(BaseModel):
    keep: list[str]
    removed_total: int
    groups: dict[str, int]
    tables: list[CleanupTableOut]


class CleanupCodeOut(BaseModel):
    via: Literal["email", "app"]
    sent_to: str | None
    valid_minutes: int
    resend_after: int


class CleanupRunIn(CleanupKeepIn):
    code: str = Field(min_length=4, max_length=8)
    confirm_word: str = Field(max_length=40)
    backup_first: bool = True
    confirm: Literal[True]


class CleanupRunOut(CleanupPreviewOut):
    backup_id: str | None


def engine_of(request: Request) -> Engine:
    return request.app.state.database.engine  # type: ignore[no-any-return]


def guard(ctx: AdminCtx) -> None:
    if ctx.view is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "view_as_read_only")


def error(exc: fs.CleanupError) -> HTTPException:
    code = status.HTTP_409_CONFLICT if exc.detail == "cleanup_busy" else 422
    return HTTPException(code, exc.detail)


def outcome(keep: set[str], r: fs.Result) -> CleanupPreviewOut:
    groups: dict[str, int] = {}
    for t in r.tables:
        k = t.group if t.group and t.group not in keep else "linked"
        groups[k] = groups.get(k, 0) + t.removed
    return CleanupPreviewOut(
        keep=sorted(keep),
        removed_total=r.removed_total,
        groups=groups,
        tables=[CleanupTableOut(**t.__dict__) for t in r.tables],
    )


@router.get("", response_model=CleanupInfo)
def cleanup_info(request: Request, db: DbDep, settings: SettingsDep, ctx: AdminCtx) -> CleanupInfo:
    with engine_of(request).connect() as conn:
        sizes = fs.group_sizes(conn)
    last = (
        db.query(DbBackup)
        .filter(DbBackup.status == "ok")
        .order_by(DbBackup.finished_at.desc())
        .first()
    )
    return CleanupInfo(
        groups=[
            CleanupGroupOut(
                key=g.key,
                kind=g.kind,
                tables=list(dict.fromkeys((*g.tables, *g.extra_tables))),
                requires=list(g.requires),
                keep_by_default=g.key in fs.DEFAULT_KEEP,
                rows=sizes[g.key],
            )
            for g in fs.GROUPS
        ],
        always_kept=list(fs.ALWAYS_KEPT),
        confirm_word=CONFIRM_WORD,
        code_by_email=email_code.available(db, ctx.user, "cleanup"),
        has_app=bool(ctx.user.totp_enabled and ctx.user.totp_secret_enc),
        backups_ok=bool(shutil.which("mysqldump") and shutil.which("mysql")),
        last_backup_at=last.finished_at if last else None,
    )


@router.post("/preview", response_model=CleanupPreviewOut)
async def cleanup_preview(
    form: CleanupKeepIn, request: Request, ctx: AdminCtx
) -> CleanupPreviewOut:
    """What would go, counted by doing it and rolling back. Nothing is changed."""
    guard(ctx)
    keep = set(form.keep)
    try:
        r = await run_in_threadpool(fs.preview, engine_of(request), keep, ctx.user.id.bytes)
    except fs.CleanupError as exc:
        raise error(exc) from None
    return outcome(keep, r)


@router.post("/code", response_model=CleanupCodeOut)
def cleanup_code(
    request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: AdminCtx
) -> CleanupCodeOut:
    """Email a one-time code to the Super Admin. With no mail server set up, the code from
    the authenticator app is asked for instead."""
    guard(ctx)
    user = ctx.user
    if not email_code.available(db, user, "cleanup"):
        if user.totp_enabled and user.totp_secret_enc:
            return CleanupCodeOut(via="app", sent_to=None, valid_minutes=0, resend_after=0)
        raise HTTPException(status.HTTP_409_CONFLICT, "email_unavailable")
    try:
        email_code.send(db, settings, user, fallback_url=str(request.base_url), purpose="cleanup")
    except email_code.CodeError as exc:
        if exc.retry_after is not None:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                exc.detail,
                headers={"Retry-After": str(exc.retry_after)},
            ) from None
        code = 502 if exc.detail == "email_failed" else status.HTTP_409_CONFLICT
        raise HTTPException(code, exc.detail) from None
    _record(db, meta, ctx, "database.cleanup_code_sent")
    db.commit()
    return CleanupCodeOut(
        via="email",
        sent_to=email_code.mask(user.email),
        valid_minutes=email_code.VALID_MINUTES,
        resend_after=email_code.RESEND_SECONDS,
    )


def check_code(
    request: Request, db: DbDep, settings: SettingsDep, ctx: AdminCtx, code: str
) -> None:
    user = ctx.user
    if not request.app.state.mfa_limiter.allow(f"cleanup:{user.id}"):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    if user.email_code_hash is not None and email_code.check(db, settings, user, code, "cleanup"):
        return
    db.commit()  # keep the wrong-guess count
    if not email_code.available(db, user, "cleanup") and user.totp_enabled and user.totp_secret_enc:
        secret = Encryptor(settings.app_secret_key.get_secret_value(), "totp").decrypt(
            user.totp_secret_enc
        )
        step = verify_totp(secret, code, last_step=user.totp_last_step)
        if step is not None:
            user.totp_last_step = step
            return
    raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid_code")


def backup_first(
    request: Request, db: DbDep, settings: SettingsDep, ctx: AdminCtx, note: str
) -> str:
    """Take a backup and wait for it; the clean-up stops when it fails."""
    try:
        backup_id = mon.start_backup(
            request.app.state.database.session,
            request.app.state.db_config,
            settings.backup_dir,
            trigger="manual",
            by=ctx.user.email,
            note=note,
            wait=True,
        )
    except mon.BackupBusyError:
        raise HTTPException(status.HTTP_409_CONFLICT, "backup_busy") from None
    db.expire_all()
    b = db.get(DbBackup, backup_id)
    if b is None or b.status != "ok":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "cleanup_backup_failed")
    return backup_id


@router.post("/run", response_model=CleanupRunOut)
def cleanup_run(
    form: CleanupRunIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> CleanupRunOut:
    """Clear the data. Needs the one-time code and the confirmation words; takes a backup
    first unless told not to, and stops if that backup fails."""
    guard(ctx)
    keep = set(form.keep)
    try:
        fs.check_keep(keep)
    except fs.CleanupError as exc:
        raise error(exc) from None
    if form.confirm_word.strip().upper() != CONFIRM_WORD:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "confirm_word_mismatch")
    if mon.busy() is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "backup_busy")
    check_code(request, db, settings, ctx, form.code)
    db.commit()  # the used code (and 2FA step) is spent whatever happens next

    backup_id: str | None = None
    if form.backup_first:
        backup_id = backup_first(request, db, settings, ctx, "Before fresh start")

    db.commit()  # nothing of ours holds a transaction open while the big one runs
    try:
        r = fs.run(engine_of(request), keep, ctx.user.id.bytes)
    except fs.CleanupError as exc:
        raise error(exc) from None
    out = outcome(keep, r)
    _record(
        db,
        meta,
        ctx,
        "database.fresh_start",
        kept=sorted(keep),
        cleared=sorted(set(fs.BY_KEY) - keep),
        removed_total=r.removed_total,
        removed=out.groups,
        backup_id=backup_id,
    )
    db.commit()
    return CleanupRunOut(**out.model_dump(), backup_id=backup_id)
