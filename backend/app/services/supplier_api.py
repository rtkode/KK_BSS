"""Calling suppliers' APIs: from a saved connection to an adapter, a result and a log row.

Two ways in:
  * run(...)          one named operation on one connection (the API console);
  * run_standard(...) a standard operation ("suspend", "assign_plan"...) for a supplier,
                      on its active connection whose adapter can do it. This is what partner
                      and reseller flows call, so they never need to know which supplier
                      API sits behind a SIM.

Every call is written to supplier_api_calls with the inputs and each HTTP exchange, masked.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.integrations.suppliers import (
    ConnectionConfig,
    OperationResult,
    SupplierAdapter,
    allowed_for,
    get_adapter,
    own_adapter,
)
from app.integrations.suppliers.base import Masker
from app.models import Supplier, SupplierApiCall, SupplierConnection
from app.models.base import utcnow
from app.services import supplier_env
from app.services import suppliers as supplier_svc

MESSAGE_LIMIT = 500


def adapter_key(c: SupplierConnection) -> str | None:
    """The connection's adapter. A supplier only ever uses its own integration (or a generic
    one): a web API connection with none chosen, or with another supplier's, uses the
    supplier's own when there is one. An sFTP connection uses the sFTP one by default."""
    s = c.supplier
    names = (s.name, s.legal_name, s.code) if s is not None else ()
    chosen = get_adapter(c.adapter)
    if chosen is not None and (not names or allowed_for(chosen, *names)):
        return chosen.key
    if c.protocol == "sftp":
        return "sftp"
    own = own_adapter(*names) if names else None
    return own.key if own is not None and c.protocol in own.protocols else None


def config_for(c: SupplierConnection, settings: Settings) -> ConnectionConfig:
    """The connection as an adapter sees it. Credentials named as .env variables are read now;
    otherwise a value saved earlier in the database (encrypted) is used."""
    box = supplier_svc.crypto(settings)
    username = supplier_env.lookup(c.username_env) if c.username_env else c.username
    if c.secret_env:
        secret = supplier_env.lookup(c.secret_env)
    else:
        secret = box.decrypt(c.secret_enc) if c.secret_enc else None
    if c.private_key_env:
        private_key = supplier_env.private_key(c.private_key_env)
    else:
        private_key = box.decrypt(c.private_key_enc) if c.private_key_enc else None
    config = ConnectionConfig(
        connection_id=c.id, supplier_id=c.supplier_id, name=c.name, environment=c.environment,
        protocol=c.protocol, base_url=c.base_url, auth_type=c.auth_type, username=username,
        secret=secret, header_name=c.header_name, token_url=c.token_url, scope=c.scope,
        private_key=private_key, settings=dict(c.settings or {}),
        timeout_seconds=c.timeout_seconds,
    )  # fmt: skip
    cls = get_adapter(adapter_key(c))
    return apply_env(config, cls, settings) if cls else config


def env_value(settings: Settings, name: str) -> str | None:
    """A server environment value (declared in core/config.py), as plain text."""
    v = getattr(settings, name.lower(), None)
    if isinstance(v, SecretStr):
        v = v.get_secret_value()
    if v is None:
        return None
    return str(v).strip() or None


def apply_env(
    config: ConnectionConfig, cls: type[SupplierAdapter], settings: Settings
) -> ConnectionConfig:
    """Fill what the connection leaves empty from the server's environment (.env), as the
    adapter asks (SupplierAdapter.env_fallbacks); with env_first, the environment wins."""
    used: list[str] = []
    for target, var in cls.env_fallbacks.items():
        value = env_value(settings, var)
        if not value:
            continue
        kind, _, name = target.partition(":") if ":" in target else ("field", "", target)
        force = cls.env_first
        if kind == "setting":
            if force or config.settings.get(name) in (None, ""):
                config.settings[name] = value
                used.append(target)
        elif kind == "secret":
            if force or not config.extra_secrets.get(name):
                config.extra_secrets[name] = value
                used.append(target)
        elif force or not getattr(config, target, None):
            setattr(config, target, value)
            used.append(target)
    config.from_env = tuple(used)
    return config


def env_ready(cls: type[SupplierAdapter] | None, settings: Settings) -> list[str]:
    """The adapter's environment variables that are set on this server."""
    if cls is None:
        return []
    return [v for v in cls.env_fallbacks.values() if env_value(settings, v)]


def env_names(c: SupplierConnection) -> dict[str, str]:
    """The .env variables this connection reads, by credential: {"secret": "ROAM_PASSWORD"}."""
    names = {"username": c.username_env, "secret": c.secret_env}
    if c.auth_type == "ssh_key":
        names["private_key"] = c.private_key_env
    return {k: v for k, v in names.items() if v}


def missing_env(c: SupplierConnection) -> list[str]:
    """Variables the connection names that are not set on the server."""
    return [n for n in env_names(c).values() if not supplier_env.is_set(n)]


def build(c: SupplierConnection, settings: Settings) -> SupplierAdapter | None:
    cls = get_adapter(adapter_key(c))
    return cls(config_for(c, settings)) if cls else None


@dataclass
class CallOutcome:
    call: SupplierApiCall
    result: OperationResult


def run(
    db: Session,
    settings: Settings,
    c: SupplierConnection,
    operation: str,
    params: dict[str, Any],
    *,
    actor_email: str | None,
    source: str = "console",
    tenant_id: uuid.UUID | None = None,
) -> CallOutcome:
    """Run one operation. With tenant_id (working for that account), the account's own reseller
    id at this supplier replaces the connection's (services/supplier_reseller.py)."""
    adapter = build(c, settings)
    if adapter is not None and tenant_id is not None:
        from app.services import supplier_reseller

        rid = supplier_reseller.for_tenant(db, tenant_id, c.supplier_id)
        if rid:
            adapter.config.settings[supplier_reseller.SETTING] = rid
    if adapter is None:
        if operation == "test_connection":
            return _plain_check(db, c, actor_email, source)
        result = OperationResult(False, "This connection has no integration chosen yet.")
        changes = False
    else:
        op = adapter.operations.get(operation)
        changes = bool(op and op.changes_service)
        missing = missing_env(c)
        if missing:
            result = OperationResult(
                False,
                f"Not set in the server's .env: {', '.join(missing)}. Add "
                f"{'it' if len(missing) == 1 else 'them'} and restart the backend.",
            )
        else:
            result = adapter.run(operation, params)
    masker = adapter.masker if adapter else Masker()
    row = SupplierApiCall(
        supplier_id=c.supplier_id, connection_id=c.id, connection_name=c.name,
        adapter=adapter_key(c), operation=operation, source=source, changes_service=changes,
        params=masker.value(params), ok=result.ok, http_status=result.http_status,
        duration_ms=result.duration_ms, message=result.message[:MESSAGE_LIMIT],
        exchanges=[e.as_dict() for e in result.exchanges], actor_email=actor_email,
        created_at=utcnow(),
    )  # fmt: skip
    db.add(row)
    if operation == "test_connection":
        c.last_test_at, c.last_test_ok = utcnow(), result.ok
        c.last_test_message = result.message[:255]
    db.flush()
    return CallOutcome(row, result)


def _plain_check(
    db: Session, c: SupplierConnection, actor_email: str | None, source: str
) -> CallOutcome:
    """No integration chosen: only check the address answers (no sign-in)."""
    if c.protocol == "sftp" or c.base_url.lower().startswith(("sftp://", "ftp")):
        check = supplier_svc.CheckResult(False, "Only web (http/https) addresses can be checked.")
    else:
        check = supplier_svc.check_url(c.base_url, c.timeout_seconds)
    result = OperationResult(check.ok, check.message)
    row = SupplierApiCall(
        supplier_id=c.supplier_id, connection_id=c.id, connection_name=c.name, adapter=None,
        operation="test_connection", source=source, changes_service=False, params={},
        ok=check.ok, http_status=None, duration_ms=0, message=check.message[:MESSAGE_LIMIT],
        exchanges=[], actor_email=actor_email, created_at=utcnow(),
    )  # fmt: skip
    db.add(row)
    c.last_test_at, c.last_test_ok, c.last_test_message = utcnow(), check.ok, check.message[:255]
    db.flush()
    return CallOutcome(row, result)


class NoConnection(Exception):
    """The supplier has no active connection that can do this operation."""


def connection_for(
    db: Session, supplier_id: str, standard: str, *, environment: str = "production"
) -> tuple[SupplierConnection, str]:
    """The supplier's active connection whose adapter fulfils a standard operation, and the
    adapter's operation key for it."""
    supplier = db.get(Supplier, supplier_id)
    if supplier is None:
        raise NoConnection(f"Unknown supplier {supplier_id}.")
    rows = db.scalars(
        select(SupplierConnection)
        .where(
            SupplierConnection.supplier_id == supplier_id,
            SupplierConnection.is_active.is_(True),
            SupplierConnection.environment == environment,
        )
        .order_by(SupplierConnection.sort_order)
    )
    for c in rows:
        cls = get_adapter(adapter_key(c))
        op = cls.for_standard(standard) if cls else None
        if op is not None:
            return c, op.key
    raise NoConnection(f"{supplier.name} has no active {environment} API that can '{standard}'.")


def run_standard(
    db: Session,
    settings: Settings,
    supplier_id: str,
    standard: str,
    params: dict[str, Any],
    *,
    environment: str = "production",
    actor_email: str | None = None,
    tenant_id: uuid.UUID | None = None,
) -> CallOutcome:
    """Do a standard operation at a supplier, e.g. run_standard(db, s, id, "suspend",
    {"subscriberId": 123}). Logged with source "system". Pass the partner it is done for as
    tenant_id so its own reseller id at the supplier is used."""
    c, key = connection_for(db, supplier_id, standard, environment=environment)
    return run(
        db, settings, c, key, params, actor_email=actor_email, source="system",
        tenant_id=tenant_id,
    )  # fmt: skip
