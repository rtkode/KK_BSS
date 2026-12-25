"""Resellers: accounts that only help the account above sell its SIM stock, on commission.

A partner has its own brand, shop, catalogues, payments, invoices and billing. A reseller has
none of these: it signs in to see the stock it was given and the plans bound to it, prints
vouchers, and may have resellers of its own under it (never partners).

What a reseller may have, at most, is RESELLER_MODULES; everything else stays off whatever the
account above has. The rules here are the one place that says so (tenancy.ALLOWED_CHILDREN says
who may sit under whom).
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Tenant, TenantType, User

# module key -> the most a reseller can have of it.
RESELLER_MODULES: dict[str, str] = {
    "audit": "view",  # its own audit log
    "tenants": "full",  # resellers under it (never partners)
    "iam": "full",  # its own users
    "inventory": "full",  # the stock given to it; its role keeps it to viewing and vouchers
    "catalogue": "view",  # the plans its parent gave it
    "reporting": "view",  # its sales and commission
}
COMMISSION_TYPES = ("percent", "fixed")
_RANK = {"off": 0, "view": 1, "full": 2}


class ResellerRuleError(ValueError):
    pass


def is_reseller(t: Tenant | None) -> bool:
    return t is not None and t.type is TenantType.RESELLER


def cap(key: str) -> str:
    return RESELLER_MODULES.get(key, "off")


def capped(key: str, level: str) -> str:
    """level, lowered to what a reseller can have of module key."""
    most = cap(key)
    return level if _RANK.get(level, 0) <= _RANK[most] else most


def refuse(t: Tenant | None, what: str) -> None:
    """Raise for anything a reseller can't have: catalogues, rate cards, shops, payments."""
    if is_reseller(t):
        raise ResellerRuleError(
            f"A reseller can't have {what}: it sells its parent's plans on commission."
        )


def check_commission(kind: str | None, value: Decimal | None) -> None:
    if kind is None:
        if value not in (None, 0):
            raise ResellerRuleError("Say whether the commission is a percent or a fixed amount.")
        return
    if kind not in COMMISSION_TYPES:
        raise ResellerRuleError("Commission is a percent or a fixed amount.")
    if value is None or value < 0:
        raise ResellerRuleError("Give the commission, 0 or more.")
    if kind == "percent" and value > 100:
        raise ResellerRuleError("A percent commission is 0 to 100.")


# Security fields a linked sign-in takes over when its main row goes with a deleted account.
_SIGN_IN = (
    "password_hash", "must_change_password", "password_login", "email_login",
    "totp_secret_enc", "totp_enabled", "totp_last_step", "email_mfa_enabled",
    "require_two_step",
)  # fmt: skip


def keep_other_sign_ins(db: Session, users: list[User], gone: set[uuid.UUID]) -> None:
    """A user of an account being deleted may be the main sign-in of the same person's accounts
    elsewhere (`gone` = the accounts being deleted): hand the sign-in to the first of those, so
    they keep their access."""
    for u in users:
        linked = list(
            db.scalars(
                select(User)
                .where(User.login_user_id == u.id, User.tenant_id.not_in(gone))
                .order_by(User.created_at)
            )
        )
        if not linked:
            continue
        heir, rest = linked[0], linked[1:]
        for f in _SIGN_IN:
            setattr(heir, f, getattr(u, f))
        heir.login_user_id = None
        for r in rest:
            r.login_user_id = heir.id
        db.flush()
