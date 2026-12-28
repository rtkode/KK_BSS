"""The B2B API: an account's own systems buy plans and manage eSIMs, with an API key.

This is a separate surface from the admin API (/api/v1) and from the B2C API (the account's own
storefront, modules/b2c_api). Requests carry `Authorization: Bearer kk_test_...` (Development)
or `kk_live_...` (Production). The key decides what a request does:

- Both see the account's real plans and prices.
- A Production order is paid from the prepaid wallet and takes a real eSIM from stock.
- A Development order is only written to the sandbox database: no money, no stock, no email, and
  a made-up eSIM back.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import Database
from app.core.deps import DbDep, MailerDep, SettingsDep, client_ip
from app.models import ApiCredential, ApiEnvironment, Tenant, TenantProfile
from app.models.base import utcnow
from app.services import api_keys, api_sandbox, b2b_orders, fulfilment, wallets
from app.services.tenancy import is_active_chain
from app.services.tenants import module_enabled

PARTNER_API_PREFIX = "/partner-api/v1"

router = APIRouter(prefix=PARTNER_API_PREFIX, tags=["partner api"])

_MESSAGES = {
    "missing_key": "Send your API key as: Authorization: Bearer <key>.",
    "invalid_key": "The API key is not valid.",
    "key_revoked": "This API key has been revoked.",
    "key_expired": "This API key has expired.",
    "key_paused": "This API key is switched off for now.",
    "ip_not_allowed": "Requests from this IP address are not allowed for this key.",
    "rate_limited": "Too many requests. Slow down and retry shortly.",
    "account_suspended": "This account is suspended.",
    "api_not_enabled": "This API is not switched on for this account.",
    "live_not_approved": "Production access has not been approved for this account.",
    "wrong_api": "This key belongs to the other API (B2B and B2C keys are separate).",
    "not_found": "Not found.",
    "scope_missing": "This API key does not have the scope needed for this call.",
    "sandbox_unavailable": "The sandbox is temporarily unavailable.",
}
_STATUS = {
    "missing_key": 401,
    "invalid_key": 401,
    "key_revoked": 401,
    "key_expired": 401,
    "key_paused": 403,
    "ip_not_allowed": 403,
    "rate_limited": 429,
    "account_suspended": 403,
    "api_not_enabled": 403,
    "live_not_approved": 403,
    "scope_missing": 403,
    "sandbox_unavailable": 503,
    "wrong_api": 403,
    "not_found": 404,
}


class PartnerApiError(Exception):
    """An answer of the B2B or B2C API: {"error": {"code", "message"}}."""

    def __init__(self, code: str, message: str | None = None, status: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.message = message or _MESSAGES[code]
        self.status = status or _STATUS[code]


def error_response(request: Request, exc: PartnerApiError) -> JSONResponse:
    request.state.api_error = exc.code
    headers = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else {}
    if exc.code == "rate_limited":
        headers["Retry-After"] = "60"
    return JSONResponse(
        {"error": {"code": exc.code, "message": exc.message}},
        status_code=exc.status,
        headers=headers,
    )


@dataclass
class PartnerContext:
    credential: ApiCredential
    tenant: Tenant

    @property
    def environment(self) -> ApiEnvironment:
        return self.credential.environment


def check_key(request: Request, db: Session, token: str, api: str) -> PartnerContext:
    """The account behind a key of this API (`b2b` or `b2c`), or why it can't be used."""
    parsed = api_keys.parse(token)
    if parsed is not None and parsed[0] != api:
        raise PartnerApiError("wrong_api")
    cred, problem = api_keys.verify(db, token)
    if cred is not None:
        request.state.api_credential = (cred.id, cred.tenant_id, cred.environment.value)
    ip = client_ip(request)
    if problem is not None or cred is None:
        # Someone trying keys, or a forgotten job hammering with an old one.
        if not request.app.state.api_fail_limiter.allow(ip or "?"):
            raise PartnerApiError("rate_limited")
        raise PartnerApiError(problem or "invalid_key")
    if not api_keys.ip_allowed(cred, ip):
        raise PartnerApiError("ip_not_allowed")
    # A B2C key sits in web pages: each visitor counts on their own.
    who = f"{cred.public_id}:{ip}" if request.headers.get("origin") else cred.public_id
    limiter = request.app.state.partner_limiter
    limit = cred.rate_per_minute or limiter.limit
    allowed, left = limiter.take(who, limit)
    request.state.api_rate = (limit, left)
    if not allowed:
        raise PartnerApiError("rate_limited")
    tenant = db.get(Tenant, cred.tenant_id)
    if tenant is None or not is_active_chain(db, tenant.id):
        raise PartnerApiError("account_suspended")
    if not module_enabled(db, tenant.id, api_keys.MODULE[api]):
        raise PartnerApiError("api_not_enabled")
    if cred.environment is ApiEnvironment.LIVE and not api_keys.live_approved(tenant, api):
        raise PartnerApiError("live_not_approved")
    now = utcnow()
    if cred.last_used_at is None or now - cred.last_used_at > timedelta(minutes=1):
        cred.last_used_at, cred.last_used_ip = now, ip
    return PartnerContext(cred, tenant)


def get_partner(request: Request, db: DbDep) -> PartnerContext:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise PartnerApiError("missing_key")
    return check_key(request, db, token.strip(), "b2b")


PartnerDep = Annotated[PartnerContext, Depends(get_partner)]


def require_scope(scope: str) -> Callable[[PartnerContext], PartnerContext]:
    def checker(partner: PartnerDep) -> PartnerContext:
        if scope not in partner.credential.scopes:
            raise PartnerApiError("scope_missing")
        return partner

    return checker


def get_data_db(request: Request, partner: PartnerDep) -> Iterator[Session]:
    """The data plane for this key: the live database, or the separate sandbox database."""
    if partner.environment is ApiEnvironment.LIVE:
        database: Database = request.app.state.database
    else:
        database = request.app.state.sandbox_database
        if not database.configured:
            raise PartnerApiError("sandbox_unavailable")
    yield from database.session_scope()


DataDep = Annotated[Session, Depends(get_data_db)]


@contextmanager
def sandbox_session(request: Request) -> Iterator[Session]:
    """The sandbox database, for what a Development key writes and reads back."""
    database: Database = request.app.state.sandbox_database
    if not database.configured:
        raise PartnerApiError("sandbox_unavailable")
    yield from database.session_scope()


class Ping(BaseModel):
    ok: bool
    environment: ApiEnvironment
    key_name: str
    time: datetime


class Account(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    environment: ApiEnvironment
    scopes: list[str]
    rate_limit_per_minute: int


@router.get("/ping", response_model=Ping)
def ping(partner: PartnerDep, data: DataDep) -> Ping:
    """Check the key works and the environment's data plane is reachable."""
    data.execute(text("SELECT 1"))
    return Ping(
        ok=True, environment=partner.environment, key_name=partner.credential.name, time=utcnow()
    )


@router.get("/account", response_model=Account)
def account(
    request: Request,
    partner: Annotated[PartnerContext, Depends(require_scope("account.read"))],
) -> Account:
    return Account(
        id=partner.tenant.id,
        name=partner.tenant.name,
        type=partner.tenant.type.value,
        environment=partner.environment,
        scopes=list(partner.credential.scopes),
        rate_limit_per_minute=partner.credential.rate_per_minute
        or request.app.state.partner_limiter.limit,
    )


class WalletState(BaseModel):
    billing: str  # wallet (sales are paid from the prepaid wallet) or the account's other terms
    currency: str | None = None
    balance: float | None = None
    held: float | None = None  # held for payments in progress
    available: float | None = None
    low_balance_threshold: float | None = None
    state: str | None = None  # ok, low, paused (new sales are turned away until a top-up)


class WalletTransaction(BaseModel):
    id: int
    created_at: datetime
    type: str  # top_up, sale, refund, adjustment
    amount: float
    balance_after: float
    currency: str
    order_number: str | None
    description: str | None
    reference: str | None


WalletScope = Annotated[PartnerContext, Depends(require_scope("wallet.read"))]


@router.get("/wallet", response_model=WalletState)
def wallet(partner: WalletScope, db: DbDep) -> WalletState:
    """The account's prepaid wallet: what is left for new sales. Always the real wallet, for
    sandbox keys too (it is the account's billing, not test data)."""
    tid = partner.tenant.id
    if not wallets.on_wallet(db, tid):
        p = db.get(TenantProfile, tid)
        return WalletState(billing=p.billing_model if p is not None else "prepaid")
    w = wallets.ensure(db, tid)
    return WalletState(
        billing="wallet", currency=w.currency, balance=float(wallets.cents(w.balance)),
        held=float(wallets.cents(w.reserved)), available=float(wallets.available(w)),
        low_balance_threshold=float(w.low_balance_threshold)
        if w.low_balance_threshold is not None else None,
        state=wallets.state(w),
    )  # fmt: skip


@router.get("/wallet/transactions", response_model=list[WalletTransaction])
def wallet_transactions(
    partner: WalletScope, db: DbDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    before: Annotated[int | None, Query(ge=1, description="Ids below this (next page)")] = None,
) -> list[WalletTransaction]:  # fmt: skip
    """The wallet's ledger, newest first. Page with `before` = the last id you got."""
    return [
        WalletTransaction(
            id=e.id,
            created_at=e.created_at,
            type=e.kind,
            amount=float(e.amount),
            balance_after=float(e.balance_after),
            currency=e.currency,
            order_number=e.order_number,
            description=e.description,
            reference=e.reference,
        )
        for e in wallets.entries(db, partner.tenant.id, before=before, limit=limit)
    ]


# ---------------------------------------------------------------- plans


class B2BPlan(BaseModel):
    id: str
    name: str
    catalogue: str
    region: str | None
    service: str  # data, or full (data, calls and texts)
    data: str
    data_mb: float | None  # null: unlimited
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int | None
    countries: list[str]
    currency: str
    price: float  # what the order takes from the wallet
    retail_price: float  # the price in the account's catalogue


ReadPlans = Annotated[PartnerContext, Depends(require_scope("catalogue.read"))]
ReadOrders = Annotated[PartnerContext, Depends(require_scope("orders.read"))]
WriteOrders = Annotated[PartnerContext, Depends(require_scope("orders.write"))]
ReadEsims = Annotated[PartnerContext, Depends(require_scope("esim.read"))]


@router.get("/plans", response_model=list[B2BPlan])
def plans(
    partner: ReadPlans, db: DbDep,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
) -> list[B2BPlan]:  # fmt: skip
    """The plans the account has on sale, with what each costs it. Same in both environments."""
    return [B2BPlan(**p) for p in b2b_orders.plans(db, partner.tenant, country)]


@router.get("/plans/{plan_id}", response_model=B2BPlan)
def b2b_plan(plan_id: str, partner: ReadPlans, db: DbDep) -> B2BPlan:
    for p in b2b_orders.plans(db, partner.tenant):
        if p["id"] == plan_id:
            return B2BPlan(**p)
    raise PartnerApiError("not_found")


# ---------------------------------------------------------------- orders


class B2BCustomer(BaseModel):
    email: EmailStr
    first_name: str | None = Field(default=None, max_length=80)
    last_name: str | None = Field(default=None, max_length=80)


class B2BOrderIn(BaseModel):
    plan_id: str = Field(max_length=80)
    # The caller's own order number. Sending it again gives the same order back, never a second.
    reference: str = Field(min_length=1, max_length=80)
    customer: B2BCustomer
    country: str | None = Field(default=None, min_length=2, max_length=2)
    # Email the eSIM to the customer in the account's branding. Off: the caller delivers it.
    email_customer: bool = False
    # Development only: which answer to play.
    simulate: Literal["delivered", "awaiting_stock", "insufficient_balance"] = "delivered"


class B2BInstall(BaseModel):
    activation_code: str
    smdp_address: str
    matching_id: str
    ios_install_url: str


class B2BOrder(BaseModel):
    id: str
    number: str
    reference: str | None
    environment: ApiEnvironment
    status: str  # delivered, awaiting_stock, processing, cancelled
    plan_id: str
    plan_name: str
    data: str | None
    validity_days: int | None
    country: str | None
    price: float
    currency: str
    customer_email: str
    created_at: datetime
    iccid: str | None
    # Only with the esim.read scope.
    install: B2BInstall | None


class B2BEsimPlan(BaseModel):
    order_number: str | None
    plan_name: str
    status: str
    data_mb: float | None
    data_used_mb: float | None  # null: no usage received from the network yet
    validity_days: int | None
    activated_at: datetime | None
    expires_at: datetime | None
    last_used_at: datetime | None


class B2BEsim(BaseModel):
    iccid: str
    status: str
    install: B2BInstall | None
    plans: list[B2BEsimPlan]


def _refusal(exc: b2b_orders.OrderError) -> PartnerApiError:
    return PartnerApiError(exc.code, str(exc), exc.status)


def _test_out(partner: PartnerContext, o: Any) -> B2BOrder:
    show = "esim.read" in partner.credential.scopes
    d = dict(o.data)
    install = d.pop("install", None)
    return B2BOrder(
        **d, id=o.id, reference=o.reference, status=o.status, created_at=o.created_at,
        environment=ApiEnvironment.SANDBOX,
        install=B2BInstall(**install) if install and show and o.status == "delivered" else None,
    )  # fmt: skip


def _live_out(partner: PartnerContext, db: Session, settings: Any, o: Any) -> B2BOrder:
    show = "esim.read" in partner.credential.scopes
    return B2BOrder(**b2b_orders.out(db, settings, o, show), environment=ApiEnvironment.LIVE)


@router.post("/orders", response_model=B2BOrder, status_code=201)
def create_order(
    body: B2BOrderIn, request: Request, partner: WriteOrders, db: DbDep, settings: SettingsDep,
    mailer: MailerDep,
) -> B2BOrder | JSONResponse:  # fmt: skip
    """Buy a plan. Production: the plan's price leaves the prepaid wallet and an eSIM is taken
    from stock at once. The same `reference` always gives the same order."""
    t = partner.tenant
    if partner.environment is ApiEnvironment.SANDBOX:
        with sandbox_session(request) as box:
            old = api_sandbox.by_reference(box, t.id, "b2b", body.reference)
            if old is not None:
                if old.data["plan_id"] != body.plan_id:
                    raise _refusal(b2b_orders.REUSED)
                return _test_out(partner, old)
            try:
                b2b_orders.check(db, t, body.plan_id)
            except b2b_orders.OrderError as e:
                raise _refusal(e) from None
            if body.simulate == "insufficient_balance":
                raise _refusal(b2b_orders.NO_BALANCE)
            offer = b2b_orders.offer(db, t, body.plan_id)
            o = api_sandbox.b2b_order(
                box, t.id, offer, reference=body.reference, email=str(body.customer.email),
                country=b2b_orders.country_of(offer, body.country), status=body.simulate,
            )  # fmt: skip
            return _test_out(partner, o)
    try:
        order = b2b_orders.place(
            db, t, partner.credential, plan_id=body.plan_id, reference=body.reference,
            email=str(body.customer.email), first_name=body.customer.first_name,
            last_name=body.customer.last_name, country=body.country,
            email_customer=body.email_customer,
        )  # fmt: skip
    except b2b_orders.OrderError as e:
        # Answered, not raised, so the wallet's warning emails still go out.
        wallets.send_alerts(db, mailer.send)
        return error_response(request, _refusal(e))
    db.commit()  # paid: whatever happens next, the order stands
    wallets.send_alerts(db, mailer.send)
    fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=order.id)
    db.commit()
    db.refresh(order)
    return _live_out(partner, db, settings, order)


@router.get("/orders", response_model=list[B2BOrder])
def list_orders(
    request: Request, partner: ReadOrders, db: DbDep, settings: SettingsDep,
    reference: Annotated[str | None, Query(max_length=80)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> list[B2BOrder]:  # fmt: skip
    """The orders placed through this API, newest first."""
    if partner.environment is ApiEnvironment.SANDBOX:
        with sandbox_session(request) as box:
            rows = api_sandbox.recent(box, partner.tenant.id, "b2b", reference, limit, offset)
            return [_test_out(partner, o) for o in rows]
    found = b2b_orders.recent(db, partner.tenant.id, reference, limit, offset)
    return [_live_out(partner, db, settings, o) for o in found]


@router.get("/orders/{order_id}", response_model=B2BOrder)
def get_order(
    order_id: str, request: Request, partner: ReadOrders, db: DbDep, settings: SettingsDep
) -> B2BOrder:
    if partner.environment is ApiEnvironment.SANDBOX:
        with sandbox_session(request) as box:
            o = api_sandbox.get(box, partner.tenant.id, "b2b", order_id)
            if o is None:
                raise PartnerApiError("not_found")
            return _test_out(partner, o)
    order = b2b_orders.get(db, partner.tenant.id, order_id)
    if order is None:
        raise PartnerApiError("not_found")
    return _live_out(partner, db, settings, order)


@router.post("/orders/{order_id}/cancel", response_model=B2BOrder)
def cancel_order(
    order_id: str, request: Request, partner: WriteOrders, db: DbDep, settings: SettingsDep
) -> B2BOrder:
    """Cancel an order still waiting for an eSIM. Its price goes back to the wallet. Once the
    eSIM is issued an order can't be cancelled here."""
    try:
        if partner.environment is ApiEnvironment.SANDBOX:
            with sandbox_session(request) as box:
                o = api_sandbox.get(box, partner.tenant.id, "b2b", order_id)
                if o is None:
                    raise PartnerApiError("not_found")
                if o.status == "delivered":
                    raise b2b_orders.ISSUED
                o.status = "cancelled"
                box.flush()
                return _test_out(partner, o)
        order = b2b_orders.cancel(db, partner.tenant.id, order_id)
    except b2b_orders.OrderError as e:
        raise _refusal(e) from None
    if order is None:
        raise PartnerApiError("not_found")
    return _live_out(partner, db, settings, order)


@router.get("/esims/{iccid}", response_model=B2BEsim)
def get_esim(
    iccid: str, request: Request, partner: ReadEsims, db: DbDep, settings: SettingsDep
) -> B2BEsim:
    """An eSIM of one of the account's customers: how to install it, its plans and their usage."""
    if partner.environment is ApiEnvironment.SANDBOX:
        with sandbox_session(request) as box:
            found = api_sandbox.esim(box, partner.tenant.id, iccid)
    else:
        found = b2b_orders.esim(db, settings, partner.tenant.id, iccid)
    if found is None:
        raise PartnerApiError("not_found")
    return B2BEsim(**found)
