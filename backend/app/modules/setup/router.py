"""First-run setup wizard: test and save the MySQL connection.

Protected by a one-time setup token (SETUP_TOKEN, or a random token printed in the server log),
so nobody who merely finds a fresh install can point it at their own database. Once a database
is configured, every endpoint here except /status is closed for good.
"""

from __future__ import annotations

import logging
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database, check_connection
from app.core.deps import get_database, get_settings_dep
from app.core.instance import DatabaseConfig, save_database_config
from app.models import SystemSetting
from app.services.bootstrap import BOOTSTRAP_DONE_KEY, bootstrap, start_sandbox

log = logging.getLogger(__name__)
router = APIRouter(prefix="/setup", tags=["setup"])


class SetupStatus(BaseModel):
    configured: bool
    super_admin_configured: bool


class DatabaseForm(BaseModel):
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=3306, ge=1, le=65535)
    user: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)
    database: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_]+$")

    def to_config(self) -> DatabaseConfig:
        return DatabaseConfig(self.host, self.port, self.user, self.password, self.database)


class ConnectionResult(BaseModel):
    ok: bool
    server_version: str | None = None
    error: str | None = None


def _check_token(request: Request, token: str | None) -> None:
    expected: str = request.app.state.setup_token
    if not token or not secrets.compare_digest(token.encode(), expected.encode()):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid_setup_token")


def _ensure_unconfigured(database: Database) -> None:
    if database.configured:
        raise HTTPException(status.HTTP_409_CONFLICT, "already_configured")


@router.get("/status", response_model=SetupStatus)
def setup_status(database: Annotated[Database, Depends(get_database)]) -> SetupStatus:
    if not database.configured:
        return SetupStatus(configured=False, super_admin_configured=False)
    with Session(database.engine) as db:
        done = db.get(SystemSetting, BOOTSTRAP_DONE_KEY) is not None
    return SetupStatus(configured=True, super_admin_configured=done)


@router.post("/database/test", response_model=ConnectionResult)
def test_database(
    form: DatabaseForm,
    request: Request,
    database: Annotated[Database, Depends(get_database)],
    x_setup_token: Annotated[str | None, Header()] = None,
) -> ConnectionResult:
    _ensure_unconfigured(database)
    _check_token(request, x_setup_token)
    result = check_connection(form.to_config())
    return ConnectionResult(ok=result.ok, server_version=result.version, error=result.error)


@router.post("/database/save", response_model=ConnectionResult)
def save_database(
    form: DatabaseForm,
    request: Request,
    database: Annotated[Database, Depends(get_database)],
    settings: Annotated[Settings, Depends(get_settings_dep)],
    x_setup_token: Annotated[str | None, Header()] = None,
) -> ConnectionResult:
    """Verify the connection again, save it encrypted, create the schema and the Super Admin."""
    _ensure_unconfigured(database)
    _check_token(request, x_setup_token)
    config = form.to_config()
    result = check_connection(config)
    if not result.ok:
        return ConnectionResult(ok=False, server_version=result.version, error=result.error)

    database.init(config)
    try:
        with database.session() as db:
            bootstrap(database.engine, db, settings)
    except Exception:
        log.exception("Setup failed while preparing the database")
        database.dispose()
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, "database_setup_failed"
        ) from None
    save_database_config(settings, config)
    request.app.state.db_config = config
    request.app.state.db_version = result.version
    start_sandbox(request.app.state.sandbox_database, settings, config)
    log.info("Database connection verified and saved; setup wizard closed")
    return ConnectionResult(ok=True, server_version=result.version)
