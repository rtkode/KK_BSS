"""Application factory."""

from __future__ import annotations

import dataclasses
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from app.core.config import Settings, get_settings
from app.core.crypto import new_token
from app.core.database import Database, check_connection, ensure_database
from app.core.instance import DatabaseConfig, load_database_config
from app.core.ratelimit import RateLimiter
from app.models import ApiRequestLog
from app.modules.api_access.router import router as api_access_router
from app.modules.audit.router import router as audit_router
from app.modules.auth.router import router as auth_router
from app.modules.branding.router import router as branding_router
from app.modules.iam.router import router as iam_router
from app.modules.partner_api.router import (
    PARTNER_API_PREFIX,
    PartnerApiError,
    error_response,
)
from app.modules.partner_api.router import router as partner_api_router
from app.modules.setup.router import router as setup_router
from app.modules.system.router import router as system_router
from app.modules.tenants.router import router as tenants_router
from app.services import sessions
from app.services.bootstrap import bootstrap, run_migrations

log = logging.getLogger("app")

API_PREFIX = "/api/v1"
# Paths that work before the database is configured.
SETUP_OPEN_PATHS = (f"{API_PREFIX}/setup", f"{API_PREFIX}/health", "/docs", "/openapi.json")


def _start_database(app: FastAPI, settings: Settings) -> None:
    database: Database = app.state.database
    config = load_database_config(settings)
    if config is None:
        if settings.setup_token is None:
            log.warning(
                "No database configured: running in setup mode. Setup token: %s",
                app.state.setup_token,
            )
        else:
            log.warning("No database configured: running in setup mode (token from SETUP_TOKEN).")
        return
    check = check_connection(config)
    if not check.ok:
        # Fail loudly rather than reopening the setup wizard on a configured install.
        raise RuntimeError(f"Database connection failed: {check.error}")
    database.init(config)
    with database.session() as db:
        bootstrap(database.engine, db, settings)
        sessions.purge_expired(db)
        db.commit()
    log.info("Connected to MySQL %s", check.version)
    _start_sandbox(app, settings, config)


def _start_sandbox(app: FastAPI, settings: Settings, config: DatabaseConfig) -> None:
    """The Partner API sandbox database. Optional: if it fails, only sandbox calls fail."""
    sandbox = dataclasses.replace(
        config, database=settings.sandbox_db_name or f"{config.database}_sandbox"
    )
    try:
        ensure_database(sandbox)
        app.state.sandbox_database.init(sandbox)
        run_migrations(app.state.sandbox_database.engine)
        log.info("Partner API sandbox database ready (%s)", sandbox.database)
    except Exception as exc:
        app.state.sandbox_database.dispose()
        log.warning("Partner API sandbox unavailable: %s", type(exc).__name__)


def _log_partner_call(
    database: Database, request: Request, status_code: int, started: float
) -> None:
    cred = getattr(request.state, "api_credential", None)
    if cred is None:
        return  # unknown key: nothing to attribute the call to
    credential_id, tenant_id, environment = cred
    with database.session() as db:
        db.add(
            ApiRequestLog(
                credential_id=credential_id,
                tenant_id=tenant_id,
                environment=environment,
                method=request.method,
                path=request.url.path[:255],
                status_code=status_code,
                duration_ms=int((time.perf_counter() - started) * 1000),
                ip=request.client.host if request.client else None,
                error=getattr(request.state, "api_error", None),
            )
        )
        db.commit()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        _start_database(app, settings)
        yield
        app.state.database.dispose()
        app.state.sandbox_database.dispose()

    app = FastAPI(
        title="KK BSS API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if settings.app_env != "production" else None,
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.database = Database()
    app.state.sandbox_database = Database()
    app.state.setup_token = (
        settings.setup_token.get_secret_value() if settings.setup_token else new_token(16)
    )
    app.state.login_limiter = RateLimiter(settings.login_rate_limit_per_minute)
    app.state.mfa_limiter = RateLimiter(10)
    app.state.partner_limiter = RateLimiter(settings.partner_api_rate_limit_per_minute)

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "DELETE"],
            allow_headers=["content-type", "x-csrf-token", "x-setup-token"],
        )

    @app.middleware("http")
    async def setup_gate_and_headers(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.url.path
        started = time.perf_counter()
        if not app.state.database.configured and not path.startswith(SETUP_OPEN_PATHS):
            response: Response = JSONResponse({"detail": "setup_required"}, status_code=503)
        else:
            response = await call_next(request)
        if path.startswith(PARTNER_API_PREFIX):
            response.headers["X-Request-Id"] = uuid.uuid4().hex
            if app.state.database.configured:
                try:
                    await run_in_threadpool(
                        _log_partner_call,
                        app.state.database,
                        request,
                        response.status_code,
                        started,
                    )
                except Exception:
                    log.exception("Could not write the partner API request log")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if path.startswith((API_PREFIX, PARTNER_API_PREFIX)):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    admin_routers = (
        setup_router,
        auth_router,
        branding_router,
        audit_router,
        system_router,
        tenants_router,
        iam_router,
        api_access_router,
    )
    for router in admin_routers:
        app.include_router(router, prefix=API_PREFIX)
    app.include_router(partner_api_router)

    @app.exception_handler(PartnerApiError)
    async def partner_api_error(request: Request, exc: PartnerApiError) -> Response:
        return error_response(request, exc)

    return app


def factory() -> FastAPI:
    """Entry point for uvicorn: `uvicorn --factory app.main:factory`."""
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    return create_app()
