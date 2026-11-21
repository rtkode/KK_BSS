"""The Partner API: backend-to-backend access for partners, authenticated by API key.

This is a separate surface from the admin API (/api/v1). Requests carry
`Authorization: Bearer kk_test_...` (sandbox) or `kk_live_...` (live). The key decides which
data plane a request uses: sandbox keys only ever touch the sandbox database and simulated
suppliers, live keys the real ones. Endpoint definitions are added module by module; for now
there is a connectivity check (/ping) and the account the key belongs to (/account).
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import Database
from app.core.deps import DbDep, client_ip
from app.models import ApiCredential, ApiEnvironment, Tenant
from app.models.base import utcnow
from app.services import api_keys
from app.services.tenancy import is_active_chain
from app.services.tenants import module_enabled

PARTNER_API_PREFIX = "/partner-api/v1"

router = APIRouter(prefix=PARTNER_API_PREFIX, tags=["partner api"])

_MESSAGES = {
    "missing_key": "Send your API key as: Authorization: Bearer <key>.",
    "invalid_key": "The API key is not valid.",
    "key_revoked": "This API key has been revoked.",
    "key_expired": "This API key has expired.",
    "ip_not_allowed": "Requests from this IP address are not allowed for this key.",
    "rate_limited": "Too many requests. Slow down and retry shortly.",
    "account_suspended": "This account is suspended.",
    "api_not_enabled": "The Partner API is not switched on for this account.",
    "live_not_approved": "Live access has not been approved for this account.",
    "scope_missing": "This API key does not have the scope needed for this call.",
    "sandbox_unavailable": "The sandbox is temporarily unavailable.",
}
_STATUS = {
    "missing_key": 401,
    "invalid_key": 401,
    "key_revoked": 401,
    "key_expired": 401,
    "ip_not_allowed": 403,
    "rate_limited": 429,
    "account_suspended": 403,
    "api_not_enabled": 403,
    "live_not_approved": 403,
    "scope_missing": 403,
    "sandbox_unavailable": 503,
}


class PartnerApiError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def error_response(request: Request, exc: PartnerApiError) -> JSONResponse:
    request.state.api_error = exc.code
    headers = {"WWW-Authenticate": "Bearer"} if _STATUS[exc.code] == 401 else {}
    if exc.code == "rate_limited":
        headers["Retry-After"] = "60"
    return JSONResponse(
        {"error": {"code": exc.code, "message": _MESSAGES[exc.code]}},
        status_code=_STATUS[exc.code],
        headers=headers,
    )


@dataclass
class PartnerContext:
    credential: ApiCredential
    tenant: Tenant

    @property
    def environment(self) -> ApiEnvironment:
        return self.credential.environment


def get_partner(request: Request, db: DbDep) -> PartnerContext:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise PartnerApiError("missing_key")
    cred, problem = api_keys.verify(db, token.strip())
    if cred is not None:
        request.state.api_credential = (cred.id, cred.tenant_id, cred.environment.value)
    if problem is not None or cred is None:
        raise PartnerApiError(problem or "invalid_key")
    ip = client_ip(request)
    if not api_keys.ip_allowed(cred, ip):
        raise PartnerApiError("ip_not_allowed")
    if not request.app.state.partner_limiter.allow(cred.public_id):
        raise PartnerApiError("rate_limited")
    tenant = db.get(Tenant, cred.tenant_id)
    if tenant is None or not is_active_chain(db, tenant.id):
        raise PartnerApiError("account_suspended")
    if not module_enabled(db, tenant.id, "partner_api"):
        raise PartnerApiError("api_not_enabled")
    if cred.environment is ApiEnvironment.LIVE and tenant.live_api_approved_at is None:
        raise PartnerApiError("live_not_approved")
    now = utcnow()
    if cred.last_used_at is None or now - cred.last_used_at > timedelta(minutes=1):
        cred.last_used_at, cred.last_used_ip = now, ip
    return PartnerContext(cred, tenant)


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
        rate_limit_per_minute=request.app.state.settings.partner_api_rate_limit_per_minute,
    )
