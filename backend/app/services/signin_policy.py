"""Sign-in protection switches (Settings > Security), on top of two-factor sign-in.

Each protection can be switched on or off by the Super Admin; they are kept together in one
system setting. What each one does:

- app_for_admins: admins (Super Admin, partner and reseller admins) must use an authenticator
  app as their second step. A code by email is not enough for them, because whoever reads
  their mailbox would then hold both steps.
- limits: wrong passwords or codes lock the account for a while, emailed codes last 5 minutes
  and only so many go out an hour, and (captcha) a picture puzzle is asked after a few
  failures from the same address or for the same email.
- new_device: a sign-in from a browser the person never used (or a new country) needs a code
  by email first, unless an authenticator app is asked anyway, and the person gets a
  "Was this you?" email with a link to lock their account.
- alerts: an email on every sign-in (same lock link).
- devices_page: people see where they are signed in (My account > Signed-in devices) and can
  sign out the others.
- ip_allowlist: admins sign in only from the listed addresses.
- admin_timeouts: shorter sessions for admins.
- hide_accounts: the email-first page never shows whether an address has an account.
"""

from __future__ import annotations

import ipaddress
from typing import Any

from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.core import catalog
from app.models import SystemSetting

KEY = "security.policy"

# Roles treated as admins by these rules.
ADMIN_ROLES = frozenset({catalog.SUPER_ADMIN_ROLE, "partner_admin", "reseller_admin"})


class SignInPolicy(BaseModel):
    # 1. Authenticator app for admins.
    app_for_admins: bool = False
    # 3. Attempt limits (on by default: this was already how sign-in worked).
    limits: bool = True
    max_failures: int = Field(default=5, ge=3, le=20)
    lockout_minutes: int = Field(default=15, ge=5, le=1440)
    code_minutes: int = Field(default=5, ge=2, le=15)
    codes_per_hour: int = Field(default=6, ge=3, le=30)
    captcha: bool = False
    captcha_after: int = Field(default=3, ge=1, le=10)
    # 2. New device or country check.
    new_device: bool = False
    new_country: bool = True  # a known browser in a new country counts as new too
    # 4. Alerts and devices.
    alerts: bool = False
    devices_page: bool = True
    # 5. Admin restrictions.
    ip_allowlist: bool = False
    allowed_ips: list[str] = Field(default_factory=list, max_length=100)
    admin_timeouts: bool = False
    admin_idle_minutes: int = Field(default=15, ge=5, le=240)
    admin_max_hours: int = Field(default=8, ge=1, le=24)
    # 6. No hints to strangers.
    hide_accounts: bool = False

    @field_validator("allowed_ips")
    @classmethod
    def _networks(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for raw in v:
            item = raw.strip()
            if not item:
                continue
            try:
                out.append(str(ipaddress.ip_network(item, strict=False)))
            except ValueError:
                raise ValueError(f"Not an IP address or range: {item}") from None
        return list(dict.fromkeys(out))


# Settings as they were before these switches existed (when none were saved yet), so
# nothing changes for anyone until the Super Admin switches something on.
LEGACY_CODE_MINUTES = 10


def get(db: Session) -> SignInPolicy:
    row = db.get(SystemSetting, KEY)
    value: Any = row.value if row is not None else None
    if isinstance(value, dict):
        try:
            return SignInPolicy.model_validate(value)
        except ValueError:
            pass
    return SignInPolicy()


def save(db: Session, policy: SignInPolicy) -> None:
    row = db.get(SystemSetting, KEY)
    value = policy.model_dump()
    if row is None:
        db.add(SystemSetting(key=KEY, value=value))
    else:
        row.value = value
    db.flush()


def is_admin(roles: list[str] | set[str] | frozenset[str]) -> bool:
    return bool(ADMIN_ROLES.intersection(roles))


def ip_allowed(policy: SignInPolicy, ip: str | None) -> bool:
    """True when the list is off or empty, or the address is in it."""
    if not policy.ip_allowlist or not policy.allowed_ips:
        return True
    if not ip:
        return False
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in ipaddress.ip_network(n, strict=False) for n in policy.allowed_ips)


def code_minutes(policy: SignInPolicy) -> int:
    return policy.code_minutes if policy.limits else LEGACY_CODE_MINUTES
