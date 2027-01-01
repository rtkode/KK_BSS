"""Application factory."""

from __future__ import annotations

import html
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import Settings, get_settings
from app.core.crypto import new_token
from app.core.database import Database, check_connection
from app.core.instance import load_database_config
from app.core.ratelimit import RateLimiter
from app.models import ApiRequestLog
from app.modules.accounts.router import router as accounts_router
from app.modules.api_access.router import router as api_access_router
from app.modules.audit.router import router as audit_router
from app.modules.auth.router import router as auth_router
from app.modules.automation.router import router as automation_router
from app.modules.b2c_api.access import B2C_API_PREFIX
from app.modules.b2c_api.router import router as b2c_api_router
from app.modules.billing.router import router as billing_router
from app.modules.branding.router import router as branding_router
from app.modules.campaigns.external import router as campaign_external_router
from app.modules.campaigns.mail_settings import router as marketing_mail_router
from app.modules.campaigns.public import router as campaign_public_router
from app.modules.campaigns.router import router as campaigns_router
from app.modules.campaigns.segments import router as campaign_segments_router
from app.modules.catalogues.router import router as catalogues_router
from app.modules.customers.alarms import router as esim_alarms_router
from app.modules.customers.router import router as customers_router
from app.modules.dashboard.commerce import router as commerce_router
from app.modules.dashboard.router import router as dashboard_router
from app.modules.devtools.router import router as devtools_router
from app.modules.engagement.public import router as engagement_public_router
from app.modules.engagement.router import router as engagement_router
from app.modules.geo.networks import router as geo_networks_router
from app.modules.geo.router import router as geo_router
from app.modules.iam.router import router as iam_router
from app.modules.inventory.router import router as inventory_router
from app.modules.inventory.withdrawals import router as inventory_withdrawals_router
from app.modules.licenses.router import public as license_public_router
from app.modules.licenses.router import router as licenses_router
from app.modules.mail.router import router as mail_router
from app.modules.mvno.router import router as mvno_router
from app.modules.mvno.store import router as mvno_store_router
from app.modules.mvno.subscribers import router as mvno_subscribers_router
from app.modules.partner_api.router import (
    PARTNER_API_PREFIX,
    PartnerApiError,
    error_response,
)
from app.modules.partner_api.router import router as partner_api_router
from app.modules.partners.hub import router as partner_hub_router
from app.modules.partners.invoices import router as partner_invoices_router
from app.modules.partners.rates import router as partner_rates_router
from app.modules.partners.router import router as partners_router
from app.modules.partners.signin import router as partner_signin_router
from app.modules.payments.router import router as payments_router
from app.modules.payments.webhooks import router as payment_webhooks_router
from app.modules.promo_esims.claim import router as promo_claim_router
from app.modules.promo_esims.designs import router as promo_designs_router
from app.modules.promo_esims.router import router as promo_esims_router
from app.modules.promotions.router import router as promotions_router
from app.modules.reports.router import router as reports_router
from app.modules.resellers.activity import router as reseller_activity_router
from app.modules.resellers.held import router as reseller_held_router
from app.modules.resellers.pnl import router as reseller_pnl_router
from app.modules.resellers.router import router as resellers_router
from app.modules.resellers.stock import router as reseller_stock_router
from app.modules.resellers.vouchers import router as reseller_vouchers_router
from app.modules.service.flows import router as service_flows_router
from app.modules.service.public import router as chat_public_router
from app.modules.service.router import router as service_router
from app.modules.service.support_public import router as support_public_router
from app.modules.service.tickets import router as support_router
from app.modules.service.whatsapp import router as whatsapp_router
from app.modules.setup.router import router as setup_router
from app.modules.storefronts.account import router as store_account_router
from app.modules.storefronts.builder import router as storefront_builder_router
from app.modules.storefronts.public import router as store_public_router
from app.modules.storefronts.router import router as storefronts_router
from app.modules.suppliers.api_console import router as supplier_api_router
from app.modules.suppliers.cdr import router as supplier_cdr_router
from app.modules.suppliers.charges import router as supplier_charges_router
from app.modules.suppliers.rates import router as supplier_rates_router
from app.modules.suppliers.router import router as suppliers_router
from app.modules.suppliers.s2p import router as s2p_router
from app.modules.system.data_removal_router import router as data_removal_router
from app.modules.system.database_router import router as database_router
from app.modules.system.db_admin_router import router as db_admin_router
from app.modules.system.fresh_start_router import router as fresh_start_router
from app.modules.system.menu_router import router as menu_router
from app.modules.system.router import router as system_router
from app.modules.system.security_router import router as security_router
from app.modules.tenants.router import router as tenants_router
from app.modules.tokens.router import router as tokens_router
from app.modules.usage.router import router as usage_router
from app.modules.view_as.router import router as view_as_router
from app.modules.wallets.router import router as wallets_router
from app.services import (
    api_guard,
    automation,
    campaign_bounces,
    cdr_import,
    db_monitor,
    db_worker,
    engagement,
    esim_rescue,
    geoip,
    licensing,
    mvno_billing,
    service_monitor,
    sessions,
    store_security,
    view_as,
)
from app.services import campaigns as campaign_svc
from app.services import partners as partners_svc
from app.services.bootstrap import bootstrap, start_sandbox
from app.services.db_switch import SwitchState

log = logging.getLogger("app")

API_PREFIX = "/api/v1"
STORE_API_PREFIX = "/store-api/"
# Paths that work before the database is configured.
SETUP_OPEN_PATHS = (f"{API_PREFIX}/setup", f"{API_PREFIX}/health", "/docs", "/openapi.json")
# While data is being moved to a new database server, only reads and the wizard itself work.
READ_ONLY_ALLOWED = (f"{API_PREFIX}/system/database",)
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# Machine paths: a "Not Found" there stays the API's JSON answer.
MACHINE_PATHS = (API_PREFIX, "/partner-api/", STORE_API_PREFIX, "/s/", "/_storefront", "/docs",
                 "/openapi.json")  # fmt: skip

# A browser opened an app page on the API's own address (a link or bookmark to the server
# itself). A plain page that sends the person to the app beats a raw JSON error.
_PAGE_MISSING = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Page not found</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f5f2;color:#1f1e1b}
main{max-width:26rem;padding:2rem;text-align:center}h1{font-size:1.4rem;margin:0 0 .5rem}
p{color:#5f5d57;margin:0 0 1.5rem}a{display:inline-block;padding:.6rem 1.2rem;border-radius:.6rem;
background:#1f1e1b;color:#fff;text-decoration:none;font-weight:600}</style></head>
<body><main><h1>This page isn't here</h1>
<p>The link may be old, or the page has moved. Sign in to carry on.</p>
<a href="{home}">Go to sign in</a></main></body></html>
"""


def _browser_page(request: Request) -> bool:
    """A person's browser opening a page, not a program calling the API."""
    if request.method not in ("GET", "HEAD") or request.url.path.startswith(MACHINE_PATHS):
        return False
    dest = request.headers.get("sec-fetch-dest")
    if dest:
        return dest == "document"
    return "text/html" in request.headers.get("accept", "")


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
    app.state.db_config = config
    app.state.db_version = check.version
    start_sandbox(app.state.sandbox_database, settings, config)


def _log_partner_call(
    database: Database, request: Request, status_code: int, started: float, request_id: str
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
                request_id=request_id,
            )
        )
        db.commit()


RESTORE_WATCH = f"{API_PREFIX}/system/database/job"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        _start_database(app, settings)
        geoip.update_in_background(settings)
        worker = None
        if settings.db_monitor and settings.app_env != "test" and app.state.db_config is not None:
            worker = db_worker.Worker(app.state, settings)
            worker.start()
        sender = bounces = None
        if settings.campaign_worker and settings.app_env != "test" and app.state.db_config:
            sender = campaign_svc.Worker(app.state, settings)
            sender.start()
            app.state.campaign_worker = sender
            bounces = campaign_bounces.Worker(app.state, settings)
            bounces.start()
        monitor = None
        if settings.service_worker and settings.app_env != "test" and app.state.db_config:
            monitor = service_monitor.Worker(app.state, settings)
            monitor.start()
        agents = None
        if settings.automation_worker and settings.app_env != "test" and app.state.db_config:
            agents = automation.Worker(app.state, settings)
            agents.start()
        rescue = None
        if settings.esim_rescue_worker and settings.app_env != "test" and app.state.db_config:
            rescue = esim_rescue.Worker(app.state, settings)
            rescue.start()
        guard = None
        if settings.api_guard_worker and settings.app_env != "test" and app.state.db_config:
            guard = api_guard.Worker(app.state, settings)
            guard.start()
        cdr = None
        if settings.cdr_worker and settings.app_env != "test" and app.state.db_config:
            cdr = cdr_import.Worker(app.state, settings)
            cdr.start()
        mvno = None
        if settings.mvno_worker and settings.app_env != "test" and app.state.db_config:
            mvno = mvno_billing.Worker(app.state, settings)
            mvno.start()
        engage = None
        if settings.engagement_worker and settings.app_env != "test" and app.state.db_config:
            engage = engagement.Worker(app.state, settings)
            engage.start()
        yield
        if engage is not None:
            engage.shutdown()
        if mvno is not None:
            mvno.shutdown()
        if rescue is not None:
            rescue.shutdown()
        if guard is not None:
            guard.shutdown()
        if cdr is not None:
            cdr.shutdown()
        if agents is not None:
            agents.shutdown()
        if monitor is not None:
            monitor.shutdown()
        if worker is not None:
            worker.shutdown()
        if bounces is not None:
            bounces.shutdown()
        if sender is not None:
            sender.shutdown()
        app.state.database.dispose()
        app.state.sandbox_database.dispose()

    show_docs = settings.app_env != "production" and not (
        settings.public_base_url or ""
    ).lower().startswith("https://")
    app = FastAPI(
        title="KK BSS API",
        version="0.1.0",
        lifespan=lifespan,
        # The API's own description is for developers, never published on a live server.
        docs_url="/docs" if show_docs else None,
        openapi_url="/openapi.json" if show_docs else None,
        redoc_url=None,
    )
    app.state.settings = settings
    app.state.database = Database()
    app.state.sandbox_database = Database()
    app.state.db_config = None
    app.state.db_version = None
    app.state.db_switch = SwitchState()
    app.state.setup_token = (
        settings.setup_token.get_secret_value() if settings.setup_token else new_token(16)
    )
    app.state.login_limiter = RateLimiter(settings.login_rate_limit_per_minute)
    app.state.mfa_limiter = RateLimiter(10)
    app.state.api_fail_limiter = RateLimiter(30)
    app.state.partner_limiter = RateLimiter(settings.partner_api_rate_limit_per_minute)
    app.state.store_limiter = RateLimiter(settings.store_rate_limit_per_minute)
    app.state.store_quote_limiter = RateLimiter(30)
    app.state.store_checkout_limiter = RateLimiter(10)
    app.state.store_esim_limiter = RateLimiter(10)
    app.state.shop_hosts = store_security.ShopHosts()
    app.state.chat_write_limiter = RateLimiter(40)
    app.state.license_limiter = RateLimiter(10)
    licensing.CONFIG_ENFORCED = settings.licensing_enforced
    partners_svc.SHOP_NEEDS_ENFORCED = settings.shop_onboarding_enforced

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
        read_only = app.state.db_switch.read_only and (
            path.startswith((PARTNER_API_PREFIX, B2C_API_PREFIX))
            or (request.method not in SAFE_METHODS and not path.startswith(READ_ONLY_ALLOWED))
        )
        job = db_monitor.busy()
        restoring = job is not None and job.kind == "restore"
        if not app.state.database.configured and not path.startswith(SETUP_OPEN_PATHS):
            response: Response = JSONResponse({"detail": "setup_required"}, status_code=503)
        elif (
            restoring
            and path.startswith((API_PREFIX, PARTNER_API_PREFIX, B2C_API_PREFIX))
            and path != RESTORE_WATCH
        ):
            # Tables are being reloaded: answer nothing until they're whole again.
            response = JSONResponse(
                {"detail": "database_restoring"}, status_code=503, headers={"Retry-After": "30"}
            )
        elif read_only:
            response = JSONResponse(
                {"detail": "maintenance_read_only"}, status_code=503, headers={"Retry-After": "300"}
            )
        elif (
            app.state.database.configured
            and store_security.ShopHosts.closed(path)
            and await run_in_threadpool(
                app.state.shop_hosts.is_shop,
                app.state.database,
                settings,
                request.headers.get("host"),
            )
        ):
            # A shop's own domain serves the shop only, never the admin or partner API.
            response = JSONResponse({"detail": "Not Found"}, status_code=404)
        else:
            response = await call_next(request)
        if path.startswith((PARTNER_API_PREFIX, B2C_API_PREFIX)):
            request_id = uuid.uuid4().hex
            response.headers["X-Request-Id"] = request_id
            if rate := getattr(request.state, "api_rate", None):
                response.headers["X-RateLimit-Limit"] = str(rate[0])
                response.headers["X-RateLimit-Remaining"] = str(rate[1])
            if app.state.database.configured and not restoring:
                try:
                    await run_in_threadpool(
                        _log_partner_call,
                        app.state.database,
                        request,
                        response.status_code,
                        started,
                        request_id,
                    )
                except Exception:
                    log.exception("Could not write the partner API request log")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if path.startswith((API_PREFIX, PARTNER_API_PREFIX)):
            response.headers.setdefault("Cache-Control", "no-store")
        if path.startswith((*store_security.SHOP_PATHS, API_PREFIX, PARTNER_API_PREFIX)):
            store_security.add_headers(request, response)
        return response

    admin_routers = (
        setup_router,
        auth_router,
        branding_router,
        audit_router,
        automation_router,
        system_router,
        tenants_router,
        iam_router,
        api_access_router,
        database_router,
        licenses_router,
        devtools_router,
        license_public_router,
        db_admin_router,
        fresh_start_router,
        data_removal_router,
        mail_router,
        security_router,
        menu_router,
        geo_router,
        geo_networks_router,
        supplier_charges_router,
        supplier_rates_router,
        partner_rates_router,
        partner_invoices_router,
        catalogues_router,
        promotions_router,
        storefront_builder_router,
        storefronts_router,
        payments_router,
        wallets_router,
        tokens_router,
        reports_router,
        accounts_router,
        billing_router,
        partner_hub_router,
        partner_signin_router,
        partners_router,
        s2p_router,
        suppliers_router,
        supplier_api_router,
        supplier_cdr_router,
        usage_router,
        inventory_router,
        inventory_withdrawals_router,
        promo_designs_router,  # before the issues: /designs is not an issue
        promo_esims_router,
        reseller_activity_router,
        reseller_held_router,
        reseller_pnl_router,
        resellers_router,
        reseller_stock_router,
        reseller_vouchers_router,
        dashboard_router,
        commerce_router,
        marketing_mail_router,
        campaign_segments_router,
        campaign_external_router,
        campaigns_router,
        campaign_public_router,
        engagement_public_router,
        service_router,
        support_router,
        view_as_router,
        customers_router,
        esim_alarms_router,
        engagement_router,
        service_flows_router,
        mvno_router,
        mvno_subscribers_router,
    )
    for router in admin_routers:
        app.include_router(router, prefix=API_PREFIX)
    app.include_router(partner_api_router)
    app.include_router(b2c_api_router)
    app.include_router(store_public_router)
    app.include_router(store_account_router)
    app.include_router(promo_claim_router, prefix=f"{STORE_API_PREFIX}v1")
    app.include_router(mvno_store_router)
    app.include_router(chat_public_router)
    app.include_router(whatsapp_router)
    app.include_router(support_public_router)
    app.include_router(payment_webhooks_router)

    @app.middleware("http")
    async def store_api_cors(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        """The Store API is cookie-free. A shop's own pages may call it (sandboxed ones have no
        origin on the platform's address), and origins in STORE_ALLOWED_ORIGINS; pages of other
        websites are refused. The B2C API is for servers only: no browser may read its answers.
        Chat and support stay open to partners' own websites."""
        path = request.url.path
        if path.startswith(B2C_API_PREFIX):
            response = await call_next(request)
            response.headers.setdefault("Cache-Control", "no-store")
            return response
        if not path.startswith(STORE_API_PREFIX):
            return await call_next(request)
        if path.startswith(f"{STORE_API_PREFIX}v1/payments/"):
            return await call_next(request)  # payment providers' servers, never a web page
        if store_security.guards_origin(path) and not store_security.origin_allowed(
            app.state.settings, request
        ):
            return JSONResponse(
                {"detail": "origin_not_allowed"},
                status_code=403,
                headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
            )
        if request.method == "OPTIONS":
            response = Response(status_code=204)
        else:
            try:
                response = await call_next(request)
            except Exception:
                # Without this the browser only sees "Failed to fetch" (no CORS headers on the
                # server's own error page); the shop can then say what went wrong.
                logging.getLogger("app.store_api").exception(
                    "Store API %s %s failed", request.method, request.url.path
                )
                response = JSONResponse(
                    {"detail": ["Something went wrong on our side. Please try again."]},
                    status_code=500,
                )
        response.headers["Access-Control-Allow-Origin"] = "*"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = "authorization, content-type"
        response.headers["Access-Control-Max-Age"] = "600"
        response.headers["Access-Control-Expose-Headers"] = (
            "x-request-id, x-ratelimit-limit, x-ratelimit-remaining, retry-after"
        )
        response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.exception_handler(StarletteHTTPException)
    async def page_not_found(request: Request, exc: StarletteHTTPException) -> Response:
        if exc.status_code == 404 and _browser_page(request):
            home = html.escape(settings.public_base_url or "/", quote=True)
            return HTMLResponse(
                _PAGE_MISSING.replace("{home}", home),
                status_code=404,
                headers={"Cache-Control": "no-store"},
            )
        return await http_exception_handler(request, exc)

    @app.exception_handler(view_as.ReadOnlyViolation)
    async def view_as_read_only(request: Request, exc: view_as.ReadOnlyViolation) -> Response:
        """A write slipped past the request check while viewing as a partner: refuse it."""
        log.warning("Refused a write while viewing as a partner: %s %s (%s)",
                    request.method, request.url.path, exc)  # fmt: skip
        return JSONResponse({"detail": "view_as_read_only"}, status_code=403)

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
