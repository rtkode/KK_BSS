"""API keys: issue, verify, rotate, revoke.

There are two APIs, and a key belongs to one of them:

- b2b: the account's own systems (/partner-api/v1). Keys kk_test_... and kk_live_..., secret,
  with scopes and an optional list of IP addresses.
- b2c: the account's own storefront (/store-api/b2c/v1). Keys kk_b2c_test_... and
  kk_b2c_live_..., which may sit in a web page: they only sell, and only from the websites listed.

Each has a Development (sandbox) and a Production (live) environment, told by the key.

Key format: <prefix><public_id>_<secret>.
The public id finds the row; only a SHA-256 hash of the whole key is stored. Keys are 256-bit
random, so a fast hash is appropriate (unlike passwords).
"""

from __future__ import annotations

import ipaddress
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.crypto import sha256_hex
from app.models import ApiCredential, ApiCredentialStatus, ApiEnvironment, Tenant
from app.models.base import utcnow
from app.services.tenants import enabled_modules

Api = Literal["b2b", "b2c"]
PREFIX: dict[tuple[str, ApiEnvironment], str] = {
    ("b2b", ApiEnvironment.SANDBOX): "kk_test_",
    ("b2b", ApiEnvironment.LIVE): "kk_live_",
    ("b2c", ApiEnvironment.SANDBOX): "kk_b2c_test_",
    ("b2c", ApiEnvironment.LIVE): "kk_b2c_live_",
}
MODULE = {"b2b": "partner_api", "b2c": "b2c_api"}
NAME = {"b2b": "B2B API", "b2c": "B2C API"}
_LOCAL = {"localhost", "127.0.0.1"}
MAX_GRACE_HOURS = 7 * 24
# A secret Production key must be renewed at least once a year.
MAX_LIFE = timedelta(days=366)
LIFE = timedelta(days=365)
MAX_RATE = 1200


class ApiKeyRuleError(ValueError):
    pass


@dataclass
class IssuedKey:
    credential: ApiCredential
    token: str  # shown to the user once, never stored


def _new_token(api: str, env: ApiEnvironment) -> tuple[str, str]:
    public_id = secrets.token_hex(8)
    return public_id, f"{PREFIX[api, env]}{public_id}_{secrets.token_urlsafe(32)}"


def live_approved(tenant: Tenant, api: str) -> bool:
    at = tenant.b2c_live_approved_at if api == "b2c" else tenant.live_api_approved_at
    return at is not None


def normalise_websites(entries: list[str], env: ApiEnvironment) -> list[str]:
    """Website addresses as a browser's Origin header writes them. http only for localhost, and
    only with a Development key."""
    out: list[str] = []
    for raw in entries:
        text = raw.strip().lower()
        parts = urlsplit(text if "://" in text else f"https://{text}")
        host = parts.hostname or ""
        try:
            port = f":{parts.port}" if parts.port else ""
        except ValueError:
            host = ""
            port = ""
        local = host in _LOCAL
        ok = parts.scheme == "https" or (parts.scheme == "http" and local)
        if (not ok or not host or (not local and "." not in host) or parts.username
                or not all(c.isalnum() or c in ".-" for c in host)):  # fmt: skip
            raise ApiKeyRuleError(f"Not a website address (https://...): {raw}")
        if local and env is ApiEnvironment.LIVE:
            raise ApiKeyRuleError("localhost is for Development keys only.")
        out.append(f"{parts.scheme}://{host}{port}")
    return list(dict.fromkeys(out))


def website_allowed(cred: ApiCredential, origin: str | None) -> bool:
    """Whether a page of this website may use the key. No Origin: a server or an app."""
    if not origin:
        return True
    origin = origin.strip().lower()
    if cred.environment is ApiEnvironment.SANDBOX and urlsplit(origin).hostname in _LOCAL:
        return True
    return origin in (cred.websites or [])


def allowed_scopes(db: Session, tenant: Tenant) -> list[str]:
    on = enabled_modules(db, tenant.id)
    return [s.key for s in catalog.API_SCOPES if s.module_key in on]


def normalise_allowlist(entries: list[str]) -> list[str]:
    out: list[str] = []
    for raw in entries:
        try:
            out.append(str(ipaddress.ip_network(raw.strip(), strict=False)))
        except ValueError:
            raise ApiKeyRuleError(f"Not an IP address or range: {raw}") from None
    return list(dict.fromkeys(out))


def set_limits(
    cred: ApiCredential,
    *,
    rate_per_minute: int | None,
    daily_orders: int | None,
    daily_spend: Decimal | None,
) -> None:
    if (daily_orders is not None or daily_spend is not None) and cred.api != "b2b":
        raise ApiKeyRuleError("Daily order limits are for B2B keys: B2C customers pay themselves.")
    cred.rate_per_minute = rate_per_minute
    cred.daily_orders = daily_orders
    cred.daily_spend = daily_spend


def _is_secret_live(api: str, env: ApiEnvironment) -> bool:
    return api == "b2b" and env is ApiEnvironment.LIVE


def issue(
    db: Session,
    *,
    tenant: Tenant,
    name: str,
    environment: ApiEnvironment,
    scopes: list[str],
    ip_allowlist: list[str],
    expires_at: datetime | None,
    created_by: uuid.UUID | None,
    api: str = "b2b",
    websites: list[str] | None = None,
) -> IssuedKey:
    if MODULE[api] not in enabled_modules(db, tenant.id):
        raise ApiKeyRuleError(f"The {NAME[api]} is not switched on for this account.")
    if environment is ApiEnvironment.LIVE and not live_approved(tenant, api):
        raise ApiKeyRuleError(
            "Production keys need approval first. Use Development keys until then."
        )
    if api == "b2c" and (scopes or ip_allowlist):
        raise ApiKeyRuleError("A B2C key is limited by its websites, not by scopes or IPs.")
    if api == "b2b" and websites:
        raise ApiKeyRuleError("A B2B key is secret and can't be used from a website.")
    allowed = set(allowed_scopes(db, tenant)) if api == "b2b" else set()
    wanted = (list(dict.fromkeys(scopes)) or ["account.read"]) if api == "b2b" else []
    if bad := [s for s in wanted if s not in allowed]:
        raise ApiKeyRuleError(f"Scopes not available to this account: {', '.join(bad)}")
    if expires_at is not None and expires_at <= utcnow():
        raise ApiKeyRuleError("The expiry date must be in the future.")
    if _is_secret_live(api, environment):
        expires_at = expires_at or utcnow() + LIFE
        if expires_at > utcnow() + MAX_LIFE:
            raise ApiKeyRuleError("A B2B Production key can be valid for at most one year.")
    public_id, token = _new_token(api, environment)
    cred = ApiCredential(
        api=api,
        websites=normalise_websites(websites or [], environment) if api == "b2c" else None,
        tenant_id=tenant.id,
        name=name,
        environment=environment,
        public_id=public_id,
        secret_hash=sha256_hex(token),
        scopes=wanted,
        ip_allowlist=normalise_allowlist(ip_allowlist),
        expires_at=expires_at,
        created_by=created_by,
    )
    db.add(cred)
    db.flush()
    return IssuedKey(cred, token)


def rotate(db: Session, cred: ApiCredential, grace_hours: int) -> IssuedKey:
    if cred.status is not ApiCredentialStatus.ACTIVE:
        raise ApiKeyRuleError("Only active keys can be rotated.")
    if not 0 <= grace_hours <= MAX_GRACE_HOURS:
        raise ApiKeyRuleError(f"Grace period must be between 0 and {MAX_GRACE_HOURS} hours.")
    # Keep the same public id so logs and dashboards stay continuous.
    token = f"{PREFIX[cred.api, cred.environment]}{cred.public_id}_{secrets.token_urlsafe(32)}"
    if grace_hours > 0:
        cred.previous_secret_hash = cred.secret_hash
        cred.previous_expires_at = utcnow() + timedelta(hours=grace_hours)
    else:
        cred.previous_secret_hash = None
        cred.previous_expires_at = None
    cred.secret_hash = sha256_hex(token)
    # The new secret lives as long as the old one was meant to; an old key without an end gets one.
    now = utcnow()
    if cred.expires_at is not None:
        cred.expires_at = now + (cred.expires_at - (cred.rotated_at or cred.created_at))
    elif _is_secret_live(cred.api, cred.environment):
        cred.expires_at = now + LIFE
    cred.rotated_at = now
    cred.expiry_notice = None
    db.flush()
    return IssuedKey(cred, token)


def pause(cred: ApiCredential) -> None:
    """Stop a key at once, without losing it: the emergency brake."""
    if cred.status is ApiCredentialStatus.ACTIVE and cred.paused_at is None:
        cred.paused_at = utcnow()


def resume(cred: ApiCredential) -> None:
    if cred.status is not ApiCredentialStatus.ACTIVE:
        raise ApiKeyRuleError("A revoked key can't be switched on again. Create a new one.")
    cred.paused_at = None


def revoke(cred: ApiCredential) -> None:
    cred.status = ApiCredentialStatus.REVOKED
    cred.revoked_at = utcnow()
    cred.previous_secret_hash = None
    cred.previous_expires_at = None


def parse(token: str) -> tuple[str, ApiEnvironment, str] | None:
    for (api, env), prefix in PREFIX.items():
        if token.startswith(prefix):
            rest = token[len(prefix) :]
            public_id, sep, secret = rest.partition("_")
            if sep and len(public_id) == 16 and secret:
                return api, env, public_id
    return None


def verify(db: Session, token: str) -> tuple[ApiCredential | None, str | None]:
    """Return (credential, None) when the key is valid, else (credential or None, reason)."""
    parsed = parse(token)
    if parsed is None:
        return None, "invalid_key"
    api, env, public_id = parsed
    cred = db.scalar(select(ApiCredential).where(ApiCredential.public_id == public_id))
    if cred is None or cred.environment is not env or cred.api != api:
        return None, "invalid_key"
    digest = sha256_hex(token)
    now = utcnow()
    current = secrets.compare_digest(digest, cred.secret_hash)
    previous = (
        cred.previous_secret_hash is not None
        and cred.previous_expires_at is not None
        and cred.previous_expires_at > now
        and secrets.compare_digest(digest, cred.previous_secret_hash)
    )
    if not (current or previous):
        return None, "invalid_key"
    if cred.status is not ApiCredentialStatus.ACTIVE:
        return cred, "key_revoked"
    if cred.paused_at is not None:
        return cred, "key_paused"
    if cred.expires_at is not None and cred.expires_at <= now:
        return cred, "key_expired"
    return cred, None


def ip_allowed(cred: ApiCredential, ip: str | None) -> bool:
    if not cred.ip_allowlist:
        return True
    if ip is None:
        return False
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in ipaddress.ip_network(n) for n in cred.ip_allowlist)
