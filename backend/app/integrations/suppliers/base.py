"""What every supplier integration ("adapter") has in common.

An adapter speaks one supplier's API. It is built from one saved supplier connection (base
URL, sign-in, settings) and offers a list of operations. Each operation:

  * describes its inputs (so the API console can draw a form for it),
  * says whether it changes a live service (suspend, assign a plan...) or only reads,
  * may fulfil one of the platform's standard operations (STANDARD_OPERATIONS), which is how
    the rest of the system (fulfilment, partner flows) calls any supplier the same way,
  * records every HTTP request and response it makes, with secrets masked.

Adapters never touch the database: the caller (app/services/supplier_api.py) turns a saved
connection into a ConnectionConfig, runs the operation and keeps the log.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from typing import Any, ClassVar, Literal

ParamType = Literal["string", "text", "integer", "number", "boolean", "date", "select", "json"]

# The operations the platform knows by name, whichever supplier carries them out. Partner and
# reseller flows call these; each adapter says which of its operations fulfils which.
STANDARD_OPERATIONS: dict[str, str] = {
    "test_connection": "Check the connection and sign-in",
    "sim_details": "Read a SIM's details",
    "subscriber_details": "Read a subscriber's details",
    "set_services": "Switch data, voice and SMS on or off",
    "suspend": "Suspend a subscriber",
    "reactivate": "Reactivate a suspended subscriber",
    "terminate": "Disconnect a subscriber for good",
    "assign_plan": "Give a subscriber a plan / package",
    "expire_plan": "End a plan / package early",
    "list_plans": "List a subscriber's plans / packages",
    "plan_catalogue": "List the plans the supplier offers",
    "send_sms": "Send an SMS to a subscriber",
    "account_balance": "Read our account balance with the supplier",
    "list_files": "List files waiting on the supplier's server (CDRs)",
}

MASK = "••••••"
_SECRET_KEY = re.compile(
    r"(pass(word)?|secret|token|jwt|authorization|api[-_]?key|private[-_]?key|passphrase|"
    r"subscription[-_]?key|activation[-_]?code|matching[-_]?id|\bpin\b|\bpuk\b|cookie)",
    re.IGNORECASE,
)
BODY_LIMIT = 64_000  # characters of a request/response body kept in the log


class SupplierApiError(Exception):
    """An operation could not be done. The message is shown to the person running it."""

    def __init__(self, message: str, *, http_status: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.http_status = http_status


class InputError(SupplierApiError):
    """The inputs given to an operation are missing or wrong."""


@dataclass(frozen=True)
class Param:
    name: str
    label: str
    type: ParamType = "string"
    required: bool = False
    default: Any = None
    help: str | None = None
    options: tuple[str, ...] = ()
    placeholder: str | None = None
    # When left empty, the value comes from this connection setting (e.g. "reseller_id").
    setting: str | None = None


@dataclass(frozen=True)
class Operation:
    key: str
    label: str
    group: str
    description: str
    method: str  # shown in the console: "POST /subscriber-info/api/suspend"
    path: str
    params: tuple[Param, ...] = ()
    changes_service: bool = False
    standard: str | None = None


@dataclass
class ConnectionConfig:
    """A saved connection, decrypted, as an adapter sees it."""

    connection_id: str
    supplier_id: str
    name: str
    environment: str
    protocol: str
    base_url: str
    auth_type: str = "none"
    username: str | None = None
    secret: str | None = None
    header_name: str | None = None
    token_url: str | None = None
    scope: str | None = None
    private_key: str | None = None
    settings: dict[str, Any] = field(default_factory=dict)
    timeout_seconds: int = 30
    # Other secrets the adapter needs (subscription keys...), e.g. read from the server's .env.
    extra_secrets: dict[str, str] = field(default_factory=dict)
    # Which values came from the server's environment rather than the saved connection.
    from_env: tuple[str, ...] = ()

    def secrets(self) -> list[str]:
        return [s for s in (self.secret, self.private_key, *self.extra_secrets.values()) if s]


@dataclass
class Exchange:
    """One request to the supplier and what came back, masked."""

    label: str
    method: str
    url: str
    request_headers: dict[str, str] = field(default_factory=dict)
    request_body: Any = None
    status: int | None = None
    response_headers: dict[str, str] = field(default_factory=dict)
    response_body: Any = None
    duration_ms: int = 0
    error: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class OperationResult:
    ok: bool
    message: str
    data: Any = None
    http_status: int | None = None
    duration_ms: int = 0
    exchanges: list[Exchange] = field(default_factory=list)


# ---------------------------------------------------------------- masking


class Masker:
    """Hides secrets in what is logged or shown: by key name, and wherever a known secret
    (password, token, key) appears in text."""

    def __init__(self, secrets: Iterable[str] = ()) -> None:
        self._secrets: set[str] = {s for s in secrets if s and len(s) >= 4}

    def add(self, secret: str | None) -> None:
        if secret and len(secret) >= 4:
            self._secrets.add(secret)

    def text(self, value: str) -> str:
        for s in sorted(self._secrets, key=len, reverse=True):
            value = value.replace(s, MASK)
        return value

    def value(self, value: Any, key: str | None = None) -> Any:
        if key is not None and _SECRET_KEY.search(key) and value not in (None, "", [], {}):
            if isinstance(value, str) and key.lower() == "authorization":
                scheme = value.split(" ", 1)[0] if " " in value else ""
                return f"{scheme} {MASK}".strip()
            if isinstance(value, dict | list):
                return self.value(value)
            return MASK
        if isinstance(value, dict):
            return {k: self.value(v, str(k)) for k, v in value.items()}
        if isinstance(value, list):
            return [self.value(v) for v in value]
        if isinstance(value, str):
            return self.text(value)
        return value

    def headers(self, headers: dict[str, str]) -> dict[str, str]:
        return {k: str(self.value(v, k)) for k, v in headers.items()}


def body_for_log(raw: str | bytes | None, masker: Masker) -> Any:
    """A body as JSON when it is JSON, else as (cut) text; masked either way."""
    if raw is None or raw in ("", b""):
        return None
    text = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else raw
    try:
        return masker.value(json.loads(text))
    except ValueError:
        text = masker.text(text)
        return text if len(text) <= BODY_LIMIT else text[:BODY_LIMIT] + "… (cut)"


# ---------------------------------------------------------------- inputs


def coerce_params(
    params: Iterable[Param], given: dict[str, Any], settings: dict[str, Any]
) -> dict[str, Any]:
    """Check and convert the inputs for an operation. Empty values fall back to the
    connection setting named on the parameter, then to its default."""
    out: dict[str, Any] = {}
    problems: list[str] = []
    for p in params:
        v = given.get(p.name)
        if v is None or (isinstance(v, str) and not v.strip()):
            v = settings.get(p.setting) if p.setting else None
        if v is None or (isinstance(v, str) and not v.strip()):
            v = p.default
        if v is None or (isinstance(v, str) and not v.strip()):
            if p.required:
                problems.append(f"{p.label} is required.")
            continue
        try:
            out[p.name] = _convert(p, v)
        except (TypeError, ValueError):
            problems.append(f"{p.label}: {_expect(p)}")
    if problems:
        raise InputError(" ".join(problems))
    return out


def _convert(p: Param, v: Any) -> Any:
    if p.type == "integer":
        if isinstance(v, bool):
            raise ValueError
        return int(str(v).strip())
    if p.type == "number":
        return float(str(v).strip())
    if p.type == "boolean":
        if isinstance(v, bool):
            return v
        s = str(v).strip().lower()
        if s in ("true", "1", "yes", "on"):
            return True
        if s in ("false", "0", "no", "off"):
            return False
        raise ValueError
    if p.type == "date":
        if isinstance(v, date | datetime):
            return v.isoformat()[:10]
        return date.fromisoformat(str(v).strip()[:10]).isoformat()
    if p.type == "select":
        s = str(v).strip()
        if p.options and s not in p.options:
            raise ValueError
        return s
    if p.type == "json":
        return json.loads(v) if isinstance(v, str) else v
    return str(v).strip() if p.type == "string" else str(v)


def _expect(p: Param) -> str:
    return {
        "integer": "use a whole number.",
        "number": "use a number.",
        "boolean": "use yes or no.",
        "date": "use a date like 2026-12-31.",
        "select": f"use one of {', '.join(p.options)}.",
        "json": "use valid JSON.",
    }.get(p.type, "invalid value.")


# ---------------------------------------------------------------- adapters


OperationFn = Callable[[Any, dict[str, Any]], Any]


def operation(**spec: Any) -> Callable[[OperationFn], OperationFn]:
    """Marks an adapter method as an operation. The method gets the checked inputs and returns
    the supplier's answer (or raises SupplierApiError)."""

    def wrap(fn: OperationFn) -> OperationFn:
        fn.__operation__ = Operation(**spec)  # type: ignore[attr-defined]
        return fn

    return wrap


class SupplierAdapter:
    key: ClassVar[str]
    name: ClassVar[str]
    description: ClassVar[str] = ""
    # Sign-in methods this adapter works with (values of supplier_connections.auth_type).
    auth_types: ClassVar[tuple[str, ...]] = ()
    protocols: ClassVar[tuple[str, ...]] = ("rest",)
    settings_fields: ClassVar[tuple[Param, ...]] = ()
    # Values taken from the server's environment (.env) when the connection leaves them empty:
    # {target: environment variable}. A target is a ConnectionConfig field ("username",
    # "secret", "token_url", "scope", "base_url"), "setting:<name>" (a connection setting) or
    # "secret:<name>" (an extra secret). The variables must be declared in core/config.py.
    env_fallbacks: ClassVar[dict[str, str]] = {}
    # True: a value set in the server's environment wins over the one saved on the connection.
    env_first: ClassVar[bool] = False
    # The supplier this integration belongs to, as words found in the supplier's name or code
    # ("tata"). Empty for a generic integration (sFTP) that any supplier may use. A supplier
    # whose name matches one is only offered that one and the generic ones (see own_adapter).
    supplier_names: ClassVar[tuple[str, ...]] = ()
    operations: ClassVar[dict[str, Operation]]
    _handlers: ClassVar[dict[str, str]]

    def __init_subclass__(cls, **kw: Any) -> None:
        super().__init_subclass__(**kw)
        ops: dict[str, Operation] = {}
        handlers: dict[str, str] = {}
        for klass in reversed(cls.__mro__):
            for attr, fn in vars(klass).items():
                spec = getattr(fn, "__operation__", None)
                if isinstance(spec, Operation):
                    ops[spec.key] = spec
                    handlers[spec.key] = attr
        cls.operations, cls._handlers = ops, handlers

    def __init__(self, config: ConnectionConfig) -> None:
        self.config = config
        self.masker = Masker(config.secrets())
        self.exchanges: list[Exchange] = []

    @classmethod
    def fits(cls, *names: str | None) -> bool:
        """Whether a supplier with these names (trading name, legal name, code) may use it."""
        if not cls.supplier_names:
            return True
        text = " ".join(_plain(n) for n in names if n)
        return any(_plain(w) in text for w in cls.supplier_names)

    @classmethod
    def for_standard(cls, standard: str) -> Operation | None:
        return next((o for o in cls.operations.values() if o.standard == standard), None)

    def run(self, key: str, given: dict[str, Any]) -> OperationResult:
        op = self.operations.get(key)
        if op is None:
            return OperationResult(False, f"Unknown operation: {key}")
        started = time.monotonic()
        self.exchanges = []
        try:
            params = coerce_params(op.params, given, self.config.settings)
            data = getattr(self, self._handlers[key])(params)
        except SupplierApiError as exc:
            return OperationResult(
                False, exc.message, None, exc.http_status or self._last_status(),
                _ms(started), self.exchanges,
            )  # fmt: skip
        message = data.pop("_message", None) if isinstance(data, dict) else None
        return OperationResult(
            True, message or "Done.", self.masker.value(data), self._last_status(), _ms(started),
            self.exchanges,
        )  # fmt: skip

    def _last_status(self) -> int | None:
        return self.exchanges[-1].status if self.exchanges else None


def _plain(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", text.lower())


def _ms(started: float) -> int:
    return int((time.monotonic() - started) * 1000)
