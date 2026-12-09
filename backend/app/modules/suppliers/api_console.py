"""Suppliers & Inventory > API console: try each supplier's API before the platform uses it.

Pick a supplier connection, test it (sign-in for an API, log-in and folder for sFTP), or run
one of its operations with your own inputs, and see every request and response (secrets
masked), the HTTP status and how long it took. Every run is kept in the call log.

Operations that change a live service (suspend, assign a package...) on a production
connection only run when the request says so (confirm=true): the page asks first.

Platform users with suppliers.api only.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.config import Settings
from app.core.deps import CurrentDep, DbDep, MetaDep, SessionContext, SettingsDep, require
from app.integrations.suppliers import ADAPTERS, STANDARD_OPERATIONS, Param, SupplierAdapter
from app.models import Supplier, SupplierApiCall, SupplierConnection, Tenant, TenantType
from app.services import audit, supplier_api

router = APIRouter(prefix="/supplier-api", tags=["supplier-api"])


def _console(
    ctx: Annotated[SessionContext, Depends(require("suppliers.api"))], db: DbDep
) -> SessionContext:
    tenant = db.get(Tenant, ctx.user.tenant_id)
    if tenant is None or tenant.type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


ConsoleCtx = Annotated[SessionContext, Depends(_console)]


def _catalog_reader(ctx: CurrentDep, db: DbDep) -> SessionContext:
    """The list of integrations is also needed while setting up a supplier."""
    if not {"suppliers.api", "suppliers.view"} & set(ctx.permissions):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    tenant = db.get(Tenant, ctx.user.tenant_id)
    if tenant is None or tenant.type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


# ---------------------------------------------------------------- shapes


class ParamOut(BaseModel):
    name: str
    label: str
    type: str
    required: bool
    default: Any = None
    help: str | None = None
    options: list[str] = []
    placeholder: str | None = None
    setting: str | None = None


class OperationOut(BaseModel):
    key: str
    label: str
    group: str
    description: str
    method: str
    path: str
    params: list[ParamOut]
    changes_service: bool
    standard: str | None


class AdapterOut(BaseModel):
    key: str
    name: str
    description: str
    auth_types: list[str]
    protocols: list[str]
    settings_fields: list[ParamOut]
    operations: list[OperationOut]
    # Server environment variables (.env) the integration falls back on, e.g. TATA_CLIENT_ID.
    env_vars: list[str] = []
    # Words of the supplier's name it belongs to; empty for a generic one (sFTP).
    supplier_names: list[str] = []


class StandardOut(BaseModel):
    key: str
    label: str


class CatalogOut(BaseModel):
    adapters: list[AdapterOut]
    standard_operations: list[StandardOut]


class ConsoleConnection(BaseModel):
    id: str
    name: str
    purpose: str
    environment: str
    protocol: str
    base_url: str
    auth_type: str
    adapter: str | None  # the one in use (sFTP connections use "sftp" by default)
    username_set: bool
    secret_set: bool
    private_key_set: bool
    # The integration's environment variables that are set on this server (values never sent).
    env_set: list[str] = []
    # Credentials read from the server's .env: {"secret": "ROAM_PASSWORD"}, and those not set.
    env_names: dict[str, str]
    missing_env: list[str]
    settings: dict[str, Any]
    missing_settings: list[str]
    is_active: bool
    last_test_at: datetime | None
    last_test_ok: bool | None
    last_test_message: str | None


class ConsoleSupplier(BaseModel):
    id: str
    code: str
    name: str
    status: str
    connections: list[ConsoleConnection]


class RunForm(BaseModel):
    operation: str = Field(min_length=1, max_length=60)
    params: dict[str, Any] = Field(default_factory=dict)
    # Needed for an operation that changes a live service on a production connection.
    confirm: bool = False


class ExchangeOut(BaseModel):
    label: str
    method: str
    url: str
    request_headers: dict[str, str]
    request_body: Any = None
    status: int | None
    response_headers: dict[str, str]
    response_body: Any = None
    duration_ms: int
    error: str | None


class CallSummary(BaseModel):
    id: str
    supplier_id: str
    supplier_name: str | None
    connection_id: str | None
    connection_name: str | None
    adapter: str | None
    operation: str
    source: str
    changes_service: bool
    ok: bool
    http_status: int | None
    duration_ms: int
    message: str | None
    actor_email: str | None
    created_at: datetime


class CallDetail(CallSummary):
    params: dict[str, Any]
    exchanges: list[ExchangeOut]
    data: Any = None


# ---------------------------------------------------------------- helpers


def _param(p: Param) -> ParamOut:
    return ParamOut(
        name=p.name, label=p.label, type=p.type, required=p.required, default=p.default,
        help=p.help, options=list(p.options), placeholder=p.placeholder, setting=p.setting,
    )  # fmt: skip


def _adapter(a: type[SupplierAdapter]) -> AdapterOut:
    return AdapterOut(
        key=a.key, name=a.name, description=a.description, auth_types=list(a.auth_types),
        protocols=list(a.protocols), settings_fields=[_param(p) for p in a.settings_fields],
        operations=[OperationOut(
            key=o.key, label=o.label, group=o.group, description=o.description,
            method=o.method, path=o.path, params=[_param(p) for p in o.params],
            changes_service=o.changes_service, standard=o.standard,
        ) for o in a.operations.values()],
        env_vars=list(a.env_fallbacks.values()),
        supplier_names=list(a.supplier_names),
    )  # fmt: skip


def _connection(c: SupplierConnection, settings: Settings) -> ConsoleConnection:
    key = supplier_api.adapter_key(c)
    cls = ADAPTERS.get(key or "")
    missing = [
        f.label for f in (cls.settings_fields if cls else ()) if f.required
        and (c.settings or {}).get(f.name) in (None, "")
    ]  # fmt: skip
    env_set = supplier_api.env_ready(cls, settings)
    from_env = {t for t, v in (cls.env_fallbacks if cls else {}).items() if v in env_set}
    names = supplier_api.env_names(c)
    missing_env = supplier_api.missing_env(c)

    def has(field: str, stored: object) -> bool:
        name = names.get(field)
        if name:
            return name not in missing_env
        return bool(stored) or field in from_env

    return ConsoleConnection(
        id=c.id, name=c.name, purpose=c.purpose, environment=c.environment, protocol=c.protocol,
        base_url=c.base_url, auth_type=c.auth_type, adapter=key,
        username_set=has("username", c.username), secret_set=has("secret", c.secret_enc),
        private_key_set=has("private_key", c.private_key_enc), env_set=env_set,
        env_names=names, missing_env=missing_env, settings=c.settings or {},
        missing_settings=missing, is_active=c.is_active,
        last_test_at=c.last_test_at, last_test_ok=c.last_test_ok,
        last_test_message=c.last_test_message,
    )  # fmt: skip


def _summary(r: SupplierApiCall, names: dict[str, str]) -> CallSummary:
    return CallSummary(
        id=r.id, supplier_id=r.supplier_id, supplier_name=names.get(r.supplier_id),
        connection_id=r.connection_id, connection_name=r.connection_name, adapter=r.adapter,
        operation=r.operation, source=r.source, changes_service=r.changes_service, ok=r.ok,
        http_status=r.http_status, duration_ms=r.duration_ms, message=r.message,
        actor_email=r.actor_email, created_at=r.created_at,
    )  # fmt: skip


def _detail(r: SupplierApiCall, name: str | None, data: Any = None) -> CallDetail:
    return CallDetail(
        **_summary(r, {r.supplier_id: name or ""}).model_dump(), params=r.params or {},
        exchanges=[ExchangeOut(**e) for e in r.exchanges or []], data=data,
    )  # fmt: skip


def _get_connection(db: DbDep, connection_id: str) -> SupplierConnection:
    c = db.get(SupplierConnection, connection_id.strip())
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


# ---------------------------------------------------------------- routes


@router.get("/adapters", response_model=CatalogOut)
def adapters(ctx: Annotated[SessionContext, Depends(_catalog_reader)]) -> CatalogOut:
    """Every integration, its settings and operations; and the standard operations."""
    return CatalogOut(
        adapters=[_adapter(a) for a in ADAPTERS.values()],
        standard_operations=[StandardOut(key=k, label=v) for k, v in STANDARD_OPERATIONS.items()],
    )


@router.get("/suppliers", response_model=list[ConsoleSupplier])
def suppliers(db: DbDep, settings: SettingsDep, ctx: ConsoleCtx) -> list[ConsoleSupplier]:
    """Suppliers with at least one connection, and their connections."""
    rows = db.scalars(
        select(Supplier).where(Supplier.kind != "s2p_profile").order_by(Supplier.name)
    )
    return [
        ConsoleSupplier(
            id=s.id,
            code=s.code,
            name=s.name,
            status=s.status,
            connections=[_connection(c, settings) for c in s.connections],
        )
        for s in rows
        if s.connections
    ]


@router.post("/connections/{connection_id}/run", response_model=CallDetail)
def run_operation(
    connection_id: str,
    form: RunForm,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ConsoleCtx,
) -> CallDetail:
    c = _get_connection(db, connection_id)
    cls = ADAPTERS.get(supplier_api.adapter_key(c) or "")
    op = cls.operations.get(form.operation) if cls else None
    if form.operation != "test_connection" and op is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown_operation")
    if op and op.changes_service and c.environment == "production" and not form.confirm:
        raise HTTPException(status.HTTP_409_CONFLICT, "confirm_live_change")
    out = supplier_api.run(db, settings, c, form.operation, form.params, actor_email=ctx.user.email)
    if out.call.changes_service:
        audit.record(
            db, action="supplier.api_operation", meta=meta, tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="supplier",
            entity_id=c.supplier_id, before=None,
            after={"connection": c.name, "operation": form.operation,
                   "params": out.call.params, "ok": out.result.ok,
                   "message": out.result.message},
        )  # fmt: skip
    supplier = db.get(Supplier, c.supplier_id)
    return _detail(out.call, supplier.name if supplier else None, out.result.data)


@router.post("/connections/{connection_id}/test", response_model=CallDetail)
def test_connection(
    connection_id: str, db: DbDep, settings: SettingsDep, ctx: ConsoleCtx
) -> CallDetail:
    c = _get_connection(db, connection_id)
    out = supplier_api.run(db, settings, c, "test_connection", {}, actor_email=ctx.user.email)
    supplier = db.get(Supplier, c.supplier_id)
    return _detail(out.call, supplier.name if supplier else None, out.result.data)


@router.get("/calls", response_model=list[CallSummary])
def calls(
    db: DbDep,
    ctx: ConsoleCtx,
    supplier_id: str | None = None,
    connection_id: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[CallSummary]:
    q = select(SupplierApiCall).order_by(SupplierApiCall.created_at.desc()).limit(limit)
    if supplier_id:
        q = q.where(SupplierApiCall.supplier_id == supplier_id)
    if connection_id:
        q = q.where(SupplierApiCall.connection_id == connection_id)
    rows = list(db.scalars(q))
    ids = {r.supplier_id for r in rows}
    names: dict[str, str] = {
        sid: name
        for sid, name in db.execute(select(Supplier.id, Supplier.name).where(Supplier.id.in_(ids)))
    }
    return [_summary(r, names) for r in rows]


@router.get("/calls/{call_id}", response_model=CallDetail)
def call_detail(call_id: str, db: DbDep, ctx: ConsoleCtx) -> CallDetail:
    r = db.get(SupplierApiCall, call_id)
    if r is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    supplier = db.get(Supplier, r.supplier_id)
    data = r.exchanges[-1].get("response_body") if r.exchanges else None
    return _detail(r, supplier.name if supplier else None, data)
