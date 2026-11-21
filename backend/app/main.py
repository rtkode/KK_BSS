"""Application factory."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import Settings, get_settings
from app.core.crypto import new_token
from app.core.database import Database, check_connection
from app.core.instance import load_database_config
from app.core.ratelimit import RateLimiter
from app.modules.audit.router import router as audit_router
from app.modules.auth.router import router as auth_router
from app.modules.branding.router import router as branding_router
from app.modules.setup.router import router as setup_router
from app.modules.system.router import router as system_router
from app.services import sessions
from app.services.bootstrap import bootstrap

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


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        _start_database(app, settings)
        yield
        app.state.database.dispose()

    app = FastAPI(
        title="KK BSS API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/docs" if settings.app_env != "production" else None,
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.database = Database()
    app.state.setup_token = (
        settings.setup_token.get_secret_value() if settings.setup_token else new_token(16)
    )
    app.state.login_limiter = RateLimiter(settings.login_rate_limit_per_minute)
    app.state.mfa_limiter = RateLimiter(10)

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
        if not app.state.database.configured and not path.startswith(SETUP_OPEN_PATHS):
            response: Response = JSONResponse({"detail": "setup_required"}, status_code=503)
        else:
            response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if path.startswith(API_PREFIX):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    for router in (setup_router, auth_router, branding_router, audit_router, system_router):
        app.include_router(router, prefix=API_PREFIX)

    return app


def factory() -> FastAPI:
    """Entry point for uvicorn: `uvicorn --factory app.main:factory`."""
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    return create_app()
