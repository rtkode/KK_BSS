"""Partner API keys: issue, verify, rotate, revoke.

Key format: kk_test_<public_id>_<secret> (sandbox) or kk_live_<public_id>_<secret> (live).
The public id finds the row; only a SHA-256 hash of the whole key is stored. Keys are 256-bit
random, so a fast hash is appropriate (unlike passwords).
"""

from __future__ import annotations

import ipaddress
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.crypto import sha256_hex
from app.models import ApiCredential, ApiCredentialStatus, ApiEnvironment, Tenant
from app.models.base import utcnow
from app.services.tenants import enabled_modules

PREFIX = {ApiEnvironment.SANDBOX: "kk_test_", ApiEnvironment.LIVE: "kk_live_"}
MAX_GRACE_HOURS = 7 * 24


class ApiKeyRuleError(ValueError):
    pass


@dataclass
class IssuedKey:
    credential: ApiCredential
    token: str  # shown to the user once, never stored


def _new_token(env: ApiEnvironment) -> tuple[str, str]:
    public_id = secrets.token_hex(8)
    return public_id, f"{PREFIX[env]}{public_id}_{secrets.token_urlsafe(32)}"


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
) -> IssuedKey:
    if "partner_api" not in enabled_modules(db, tenant.id):
        raise ApiKeyRuleError("The Partner API module is not switched on for this account.")
    if environment is ApiEnvironment.LIVE and tenant.live_api_approved_at is None:
        raise ApiKeyRuleError("Live keys need approval first. Use sandbox keys until then.")
    allowed = set(allowed_scopes(db, tenant))
    wanted = list(dict.fromkeys(scopes)) or ["account.read"]
    if bad := [s for s in wanted if s not in allowed]:
        raise ApiKeyRuleError(f"Scopes not available to this account: {', '.join(bad)}")
    if expires_at is not None and expires_at <= utcnow():
        raise ApiKeyRuleError("The expiry date must be in the future.")
    public_id, token = _new_token(environment)
    cred = ApiCredential(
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
    _, token = _new_token(cred.environment)
    # Keep the same public id so logs and dashboards stay continuous.
    token = f"{PREFIX[cred.environment]}{cred.public_id}_{token.rsplit('_', 1)[-1]}"
    if grace_hours > 0:
        cred.previous_secret_hash = cred.secret_hash
        cred.previous_expires_at = utcnow() + timedelta(hours=grace_hours)
    else:
        cred.previous_secret_hash = None
        cred.previous_expires_at = None
    cred.secret_hash = sha256_hex(token)
    db.flush()
    return IssuedKey(cred, token)


def revoke(cred: ApiCredential) -> None:
    cred.status = ApiCredentialStatus.REVOKED
    cred.revoked_at = utcnow()
    cred.previous_secret_hash = None
    cred.previous_expires_at = None


def parse(token: str) -> tuple[ApiEnvironment, str] | None:
    for env, prefix in PREFIX.items():
        if token.startswith(prefix):
            rest = token[len(prefix) :]
            public_id, sep, secret = rest.partition("_")
            if sep and len(public_id) == 16 and secret:
                return env, public_id
    return None


def verify(db: Session, token: str) -> tuple[ApiCredential | None, str | None]:
    """Return (credential, None) when the key is valid, else (credential or None, reason)."""
    parsed = parse(token)
    if parsed is None:
        return None, "invalid_key"
    env, public_id = parsed
    cred = db.scalar(select(ApiCredential).where(ApiCredential.public_id == public_id))
    if cred is None or cred.environment is not env:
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
