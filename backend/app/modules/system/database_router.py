"""Super Admin wizard to move the platform to a different MySQL server (see services/db_switch)."""

from __future__ import annotations

import logging
import socket
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.core.crypto import Encryptor
from app.core.database import Database
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.core.instance import DatabaseConfig, save_database_config
from app.core.security import verify_password, verify_totp
from app.models import User
from app.models.base import utcnow
from app.services import audit, db_switch, email_code, security
from app.services.audit import RequestMeta
from app.services.bootstrap import start_sandbox
from app.services.db_switch import Step, SwitchError, SwitchState

log = logging.getLogger(__name__)
router = APIRouter(prefix="/system/database", tags=["system"])


def super_admin(
    ctx: Annotated[SessionContext, Depends(require("platform.settings.manage"))],
) -> SessionContext:
    if not ctx.is_super_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


AdminCtx = Annotated[SessionContext, Depends(super_admin)]


class ServerForm(BaseModel):
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=3306, ge=1, le=65535)
    user: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)
    database: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_]+$")


class Confirm(BaseModel):
    """Re-entered credentials: proof that the signed-in Super Admin really wants this step."""

    password: str = Field(min_length=1, max_length=256)
    code: str | None = Field(default=None, min_length=6, max_length=8)
    confirm: Literal[True]


class ServerInfo(BaseModel):
    host: str
    port: int
    database: str
    user: str


class TableCountOut(BaseModel):
    table: str
    source: int
    target: int
    matches: bool


class Location(BaseModel):
    """Where this app (and so "Current server") runs, so 127.0.0.1 isn't mistaken for a laptop."""

    kind: Literal["this_computer", "server"]
    address: str  # the address the browser used to reach this app, e.g. 3.25.118.87
    machine: str  # the machine's own name
    database_on_same_machine: bool


class DatabaseState(BaseModel):
    current: ServerInfo
    location: Location
    current_version: str | None
    managed_by_environment: bool
    step: Step
    read_only: bool
    target: ServerInfo | None
    target_version: str | None
    counts: list[TableCountOut]
    all_match: bool
    started_by: str | None
    updated_at: datetime | None


def _info(c: DatabaseConfig) -> ServerInfo:
    return ServerInfo(host=c.host, port=c.port, database=c.database, user=c.user)


def _state(request: Request) -> SwitchState:
    state: SwitchState = request.app.state.db_switch
    return state


LOCAL_NAMES = {"localhost", "127.0.0.1", "::1", "[::1]"}


def _location(request: Request, current: DatabaseConfig) -> Location:
    # The address in the browser: a proxy (nginx on the server) may rewrite Host to its own
    # upstream 127.0.0.1:8000, so the forwarded host or the page's Referer come first.
    fwd = request.headers.get("x-forwarded-host", "").split(",")[0].strip()
    referer = urlsplit(request.headers.get("referer", "")).netloc
    address = (fwd or referer or request.headers.get("host") or "").strip()
    bare = address.rsplit(":", 1)[0] if address.count(":") == 1 else address
    return Location(
        kind="this_computer" if bare.lower() in LOCAL_NAMES else "server",
        address=address,
        machine=socket.gethostname(),
        database_on_same_machine=current.host.strip().lower() in LOCAL_NAMES,
    )


def _out(request: Request, settings: SettingsDep) -> DatabaseState:
    s = _state(request)
    current: DatabaseConfig = request.app.state.db_config
    counts = [
        TableCountOut(table=c.table, source=c.source, target=c.target, matches=c.matches)
        for c in s.counts
    ]
    return DatabaseState(
        current=_info(current),
        location=_location(request, current),
        current_version=request.app.state.db_version,
        managed_by_environment=settings.env_database_configured,
        step=s.step,
        read_only=s.read_only,
        target=_info(s.target) if s.target else None,
        target_version=s.server_version,
        counts=counts,
        all_match=bool(counts) and all(c.matches for c in counts),
        started_by=s.started_by,
        updated_at=s.updated_at,
    )


def _reauth(request: Request, db: DbDep, settings: SettingsDep, user: User, form: Confirm) -> None:
    if not request.app.state.mfa_limiter.allow(f"reauth:{user.id}"):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    if not verify_password(user.password_hash, form.password):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "current_password_incorrect")
    if user.totp_enabled and user.totp_secret_enc and security.two_factor_enabled(db):
        secret = Encryptor(settings.app_secret_key.get_secret_value(), "totp").decrypt(
            user.totp_secret_enc
        )
        step = verify_totp(secret, form.code or "", last_step=user.totp_last_step)
        if step is None:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid_code")
        user.totp_last_step = step
    elif (
        user.email_mfa_enabled
        and security.two_factor_enabled(db)
        and not email_code.check(db, settings, user, form.code or "")
    ):
        db.commit()  # keep the wrong-guess count
        raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid_code")


def _record(
    db: DbDep, meta: RequestMeta, ctx: SessionContext, action: str, **after: object
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="database",
        after=dict(after) or None,
    )


@router.get("", response_model=DatabaseState)
def database_state(request: Request, settings: SettingsDep, ctx: AdminCtx) -> DatabaseState:
    return _out(request, settings)


@router.post("/switch/test", response_model=DatabaseState)
async def test_new_server(
    form: ServerForm,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> DatabaseState:
    """Step 1: check the new server. Nothing is copied or changed."""
    if settings.env_database_configured:
        raise HTTPException(status.HTTP_409_CONFLICT, "database_managed_by_environment")
    s = _state(request)
    if s.step is Step.COPIED:
        raise HTTPException(status.HTTP_409_CONFLICT, "switch_in_progress")
    target = DatabaseConfig(form.host.strip(), form.port, form.user, form.password, form.database)
    try:
        version = await run_in_threadpool(
            db_switch.test_target, request.app.state.db_config, target
        )
    except SwitchError as exc:
        s.reset()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    s.reset()
    s.step, s.target, s.server_version, s.started_by = Step.TESTED, target, version, ctx.user.email
    _record(db, meta, ctx, "database.switch_tested", host=target.host, database=target.database)
    return _out(request, settings)


@router.post("/switch/copy", response_model=DatabaseState)
def copy_to_new_server(
    form: Confirm,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> DatabaseState:
    """Step 2: go read-only, create the schema on the new server and copy every table."""
    s = _state(request)
    if not s.lock.acquire(blocking=False):
        raise HTTPException(status.HTTP_409_CONFLICT, "switch_in_progress")
    try:
        if s.step is not Step.TESTED or s.target is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "test_connection_first")
        _reauth(request, db, settings, ctx.user, form)
        _record(db, meta, ctx, "database.switch_copy_started", host=s.target.host)
        db.commit()  # everything up to here must be in the copy
        s.step = Step.COPIED  # read-only from here on
        try:
            s.counts = db_switch.copy_all(request.app.state.database.engine, s.target)
        except Exception as exc:
            log.exception("Copy to the new database server failed")
            target = s.target
            s.reset()
            s.step, s.target = Step.TESTED, target
            reason = str(getattr(exc, "orig", exc)).replace(target.password, "***")
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                [f"Copying failed and nothing was switched: {reason[:300]}"],
            ) from None
        s.updated_at = utcnow()
        return _out(request, settings)
    finally:
        s.lock.release()


@router.post("/switch/activate", response_model=DatabaseState)
def activate_new_server(
    form: Confirm,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: AdminCtx,
) -> DatabaseState:
    """Step 3: check counts again, save the new connection and switch to it."""
    s = _state(request)
    if not s.lock.acquire(blocking=False):
        raise HTTPException(status.HTTP_409_CONFLICT, "switch_in_progress")
    try:
        if s.step is not Step.COPIED or s.target is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "copy_data_first")
        _reauth(request, db, settings, ctx.user, form)
        database: Database = request.app.state.database
        target_engine = db_switch.engine_for(s.target)
        try:
            s.counts = db_switch.compare(database.engine, target_engine)
        finally:
            target_engine.dispose()
        if not all(c.matches for c in s.counts) or not db_switch.target_metadata_matches(s.target):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                ["The copy no longer matches the current database. Cancel and copy again."],
            )
        old = request.app.state.db_config
        _record(
            db, meta, ctx, "database.switched_away", host=s.target.host, database=s.target.database
        )
        db.commit()

        save_database_config(settings, s.target)
        database.init(s.target)
        request.app.state.db_config = s.target
        request.app.state.db_version = s.server_version
        # Record the switch (and the used 2FA step) on the new server too.
        with database.session() as new_db:
            user = new_db.get(User, ctx.user.id)
            if user is not None:
                user.totp_last_step = ctx.user.totp_last_step
            _record(
                new_db,
                meta,
                ctx,
                "database.switched",
                from_host=old.host,
                from_database=old.database,
                to_host=s.target.host,
                to_database=s.target.database,
            )
            new_db.commit()
        start_sandbox(request.app.state.sandbox_database, settings, s.target)
        s.step, s.updated_at = Step.DONE, utcnow()
        log.info("Switched to database %s on %s", s.target.database, s.target.host)
        return _out(request, settings)
    finally:
        s.lock.release()


@router.post("/switch/cancel", response_model=DatabaseState)
def cancel_switch(
    request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: AdminCtx
) -> DatabaseState:
    """Stop at any point before the switch: the platform keeps using the current server."""
    s = _state(request)
    if not s.lock.acquire(blocking=False):
        raise HTTPException(status.HTTP_409_CONFLICT, "switch_in_progress")
    try:
        if s.step in (Step.TESTED, Step.COPIED):
            _record(db, meta, ctx, "database.switch_cancelled", step=s.step.value)
        s.reset()
        return _out(request, settings)
    finally:
        s.lock.release()
