"""Partner licensing: activation keys the Super Admin issues to partners and sub-partners.

Rules
- A partner (tenant type partner, so sub-partners too) works only with a license in force, and
  only while every partner above it has one too (is_active_chain walks the tree).
- A license comes with a one-time activation key. The key is the license's identity encrypted
  and signed with a key derived from APP_SECRET_KEY (Fernet: AES plus HMAC-SHA256), so it can't
  be guessed or altered. Only its SHA-256 is used to look it up. An encrypted copy is kept so the
  Super Admin can copy or resend it, and wiped once the key is used.
- The Super Admin activates straight away (they hold the key) or emails the key; the partner
  redeems it on the public activation page /activate. Once used, the key never works again.
- A license can cover the sub-partners below the account ("covered": no key of their own).
- Limits (sub-partners straight below, users) are checked when one is added.
- Existing partners got an active legacy license (migration 0065).
- Enforcement can be switched off by the Super Admin (License Management > Settings) and by the
  LICENSING_ENFORCED setting (tests turn it off; they test licensing on its own).
"""

from __future__ import annotations

import base64
import json
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.crypto import Encryptor, _derive_key, sha256_hex
from app.models import (
    SystemSetting,
    Tenant,
    TenantStatus,
    TenantTree,
    TenantType,
    User,
    UserStatus,
)
from app.models.base import utcnow
from app.models.license import PLANS, LicenseEvent, PartnerLicense

KEY_PREFIX = "KKL1-"
ENFORCED_KEY = "licensing.enforced"
OK_STATES = ("active", "covered")
# Set from Settings.licensing_enforced when the app starts (main.create_app).
CONFIG_ENFORCED = True

# What a plan fills in when picked (the Super Admin can change every value).
PLAN_DEFAULTS: dict[str, dict[str, Any]] = {
    "starter": {"days": 365, "max_sub_partners": 0, "max_users": 5, "covers": False},
    "growth": {"days": 365, "max_sub_partners": 10, "max_users": 25, "covers": True},
    "enterprise": {"days": 730, "max_sub_partners": None, "max_users": None, "covers": True},
    "custom": {"days": 365, "max_sub_partners": None, "max_users": None, "covers": True},
}


class LicenseError(Exception):
    """A step that can't be taken; code is shown to the person (translated in the app)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------- enforcement


def enforced(db: Session) -> bool:
    if not CONFIG_ENFORCED:
        return False
    row = db.get(SystemSetting, ENFORCED_KEY)
    return not (isinstance(getattr(row, "value", None), dict) and row.value.get("on") is False)  # type: ignore[union-attr]


def switch_on(db: Session) -> bool:
    """The Super Admin's own switch (whatever the configuration says)."""
    row = db.get(SystemSetting, ENFORCED_KEY)
    return not (row is not None and isinstance(row.value, dict) and row.value.get("on") is False)


def set_enforced(db: Session, on: bool) -> None:
    row = db.get(SystemSetting, ENFORCED_KEY)
    if row is None:
        db.add(SystemSetting(key=ENFORCED_KEY, value={"on": on}))
    else:
        row.value = {"on": on}
    db.flush()


def chain_unlicensed(db: Session, tenant_id: uuid.UUID) -> bool:
    """True if the account or a partner above it has no license in force."""
    now = utcnow()
    row = db.scalar(
        select(Tenant.id)
        .join(TenantTree, TenantTree.ancestor_id == Tenant.id)
        .where(
            TenantTree.descendant_id == tenant_id,
            Tenant.type == TenantType.PARTNER,
            or_(
                Tenant.license_status.is_(None),
                Tenant.license_status.not_in(OK_STATES),
                Tenant.license_expires_at <= now,
            ),
        )
        .limit(1)
    )
    return row is not None


def blocked_code(db: Session, tenant_id: uuid.UUID) -> str:
    """Why sign-in is refused: no license in force (license_required) or suspended."""
    suspended = db.scalar(
        select(Tenant.id)
        .join(TenantTree, TenantTree.ancestor_id == Tenant.id)
        .where(TenantTree.descendant_id == tenant_id, Tenant.status != TenantStatus.ACTIVE)
        .limit(1)
    )
    if suspended is None and enforced(db) and chain_unlicensed(db, tenant_id):
        return "license_required"
    return "account_suspended"


def access_block(db: Session, tenant: Tenant) -> tuple[str, Tenant] | None:
    """Why the account can't work right now, and the account (itself or one above) causing it:
    suspended / onboarding (account status), or license_pending / license_suspended /
    license_revoked / license_expired (only while licensing is enforced). None: it works."""
    chain = list(
        db.scalars(
            select(Tenant)
            .join(TenantTree, TenantTree.ancestor_id == Tenant.id)
            .where(TenantTree.descendant_id == tenant.id)
            .order_by(TenantTree.depth.desc())  # top first: the root cause wins
        )
    )
    for a in chain:
        if a.status is not TenantStatus.ACTIVE:
            return a.status.value, a
    if not enforced(db):
        return None
    now = utcnow()
    for a in chain:
        if a.type is not TenantType.PARTNER:
            continue
        st = a.license_status or "pending"
        if st not in OK_STATES:
            return f"license_{st}", a
        if a.license_expires_at is not None and a.license_expires_at <= now:
            return "license_expired", a
    return None


def needs_license(tenant: Tenant) -> bool:
    return tenant.type is TenantType.PARTNER


# ---------------------------------------------------------------- keys


def _fernet(secret: str) -> Fernet:
    return Fernet(_derive_key(secret, "partner-license-key"))


def _store(secret: str) -> Encryptor:
    return Encryptor(secret, "partner-license-key-copy")


def make_key(secret: str, lic: PartnerLicense) -> str:
    body = {
        "v": 1,
        "lid": lic.id,
        "tid": lic.tenant_id.hex,
        "num": lic.number,
        "plan": lic.plan,
        "exp": lic.expires_at.isoformat() if lic.expires_at else None,
        "n": secrets.token_hex(8),
    }
    token = _fernet(secret).encrypt(json.dumps(body, separators=(",", ":")).encode()).decode()
    return KEY_PREFIX + token.rstrip("=")


def read_key(secret: str, key: str) -> dict[str, Any]:
    """The key's contents, or LicenseError if it isn't a genuine key."""
    key = "".join(key.split())
    if not key.startswith(KEY_PREFIX):
        raise LicenseError("key_invalid", "This is not a license key.")
    token = key[len(KEY_PREFIX) :]
    token += "=" * (-len(token) % 4)
    try:
        raw = _fernet(secret).decrypt(token.encode())
        body = json.loads(raw)
    except (InvalidToken, ValueError, base64.binascii.Error):  # type: ignore[attr-defined]
        raise LicenseError("key_invalid", "This license key is not valid.") from None
    if not isinstance(body, dict) or body.get("v") != 1:
        raise LicenseError("key_invalid", "This license key is not valid.")
    return body


def _new_key(db: Session, secret: str, lic: PartnerLicense) -> str:
    key = make_key(secret, lic)
    lic.key_hash = sha256_hex(key)
    lic.key_secret = _store(secret).encrypt(key)
    lic.key_hint = key[-6:]
    db.flush()
    return key


def stored_key(secret: str, lic: PartnerLicense) -> str | None:
    if not lic.key_secret:
        return None
    try:
        return _store(secret).decrypt(lic.key_secret)
    except InvalidToken:
        return None


# ---------------------------------------------------------------- state


def is_expired(lic: PartnerLicense, now: datetime | None = None) -> bool:
    return lic.expires_at is not None and lic.expires_at <= (now or utcnow())


def shown_status(lic: PartnerLicense) -> str:
    if lic.status == "active" and is_expired(lic):
        return "expired"
    return lic.status


def licenses(db: Session, tenant_id: uuid.UUID) -> list[PartnerLicense]:
    return list(
        db.scalars(
            select(PartnerLicense)
            .where(PartnerLicense.tenant_id == tenant_id)
            .order_by(PartnerLicense.created_at.desc())
        )
    )


def current(db: Session, tenant_id: uuid.UUID) -> PartnerLicense | None:
    """The license that decides the account's state: active or suspended first, else newest."""
    rows = licenses(db, tenant_id)
    for st in ("active", "suspended", "issued", "revoked"):
        for r in rows:
            if r.status == st:
                return r
    return rows[0] if rows else None


def _covering(db: Session, tenant: Tenant) -> PartnerLicense | None:
    """The parent's license, if it covers the sub-partners below it."""
    if tenant.parent_id is None:
        return None
    parent = db.get(Tenant, tenant.parent_id)
    if parent is None or parent.type is not TenantType.PARTNER:
        return None
    lic = db.scalar(
        select(PartnerLicense).where(
            PartnerLicense.tenant_id == parent.id, PartnerLicense.status == "active"
        )
    )
    return lic if lic is not None and lic.covers_sub_partners else None


def initial_status(db: Session, tenant: Tenant) -> str | None:
    if not needs_license(tenant):
        return None
    return "covered" if _covering(db, tenant) is not None else "pending"


def apply(db: Session, tenant: Tenant) -> None:
    """Work out tenant.license_status from its licenses, then for the sub-partners below."""
    if not needs_license(tenant):
        return
    db.flush()
    rows = licenses(db, tenant.id)
    active = next((r for r in rows if r.status == "active"), None)
    if active is not None:
        tenant.license_status, tenant.license_expires_at = "active", active.expires_at
    elif any(r.status == "suspended" for r in rows):
        tenant.license_status, tenant.license_expires_at = "suspended", None
    elif _covering(db, tenant) is not None:
        tenant.license_status, tenant.license_expires_at = "covered", None
    elif rows and rows[0].status == "revoked":
        tenant.license_status, tenant.license_expires_at = "revoked", None
    else:
        tenant.license_status, tenant.license_expires_at = "pending", None
    db.flush()
    children = db.scalars(
        select(Tenant).where(Tenant.parent_id == tenant.id, Tenant.type == TenantType.PARTNER)
    )
    for child in children:
        if child.license_status in ("covered", "pending", "revoked"):
            apply(db, child)


def event(
    db: Session,
    tenant_id: uuid.UUID,
    lic: PartnerLicense | None,
    action: str,
    actor: str | None,
    **details: Any,
) -> None:
    db.add(
        LicenseEvent(
            tenant_id=tenant_id,
            license_id=lic.id if lic else None,
            action=action,
            actor=actor,
            details={k: v for k, v in details.items() if v is not None},
        )
    )


# ---------------------------------------------------------------- usage and limits


def sub_partner_count(db: Session, tenant_id: uuid.UUID) -> int:
    return (
        db.scalar(
            select(func.count(Tenant.id)).where(
                Tenant.parent_id == tenant_id, Tenant.type == TenantType.PARTNER
            )
        )
        or 0
    )


def user_count(db: Session, tenant_id: uuid.UUID) -> int:
    return (
        db.scalar(
            select(func.count(User.id)).where(
                User.tenant_id == tenant_id, User.status == UserStatus.ACTIVE
            )
        )
        or 0
    )


def check_sub_partner_room(db: Session, parent: Tenant) -> None:
    if not enforced(db) or not needs_license(parent):
        return
    lic = db.scalar(
        select(PartnerLicense).where(
            PartnerLicense.tenant_id == parent.id, PartnerLicense.status == "active"
        )
    )
    if lic is None or lic.max_sub_partners is None:
        return
    if sub_partner_count(db, parent.id) >= lic.max_sub_partners:
        raise LicenseError(
            "limit_sub_partners",
            f"{parent.name}'s license allows {lic.max_sub_partners} sub-partner(s).",
        )


def check_user_room(db: Session, tenant: Tenant) -> None:
    if not enforced(db) or not needs_license(tenant):
        return
    lic = db.scalar(
        select(PartnerLicense).where(
            PartnerLicense.tenant_id == tenant.id, PartnerLicense.status == "active"
        )
    )
    if lic is None or lic.max_users is None:
        return
    if user_count(db, tenant.id) >= lic.max_users:
        raise LicenseError("limit_users", f"This account's license allows {lic.max_users} users.")


# ---------------------------------------------------------------- steps


@dataclass
class Terms:
    plan: str = "starter"
    starts_at: datetime | None = None
    expires_at: datetime | None = None
    max_sub_partners: int | None = None
    max_users: int | None = None
    covers_sub_partners: bool = True
    note: str | None = None


def _number(db: Session) -> str:
    while True:
        n = f"LIC-{secrets.token_hex(4).upper()}"
        if db.scalar(select(PartnerLicense.id).where(PartnerLicense.number == n)) is None:
            return n


def _check_terms(t: Terms, keep: str | None = None) -> None:
    if t.plan not in PLANS or (t.plan == "legacy" and keep != "legacy"):
        raise LicenseError("bad_plan", "Pick a plan.")
    start = t.starts_at or utcnow()
    if t.expires_at is not None and t.expires_at <= start:
        raise LicenseError("bad_dates", "The end date must come after the start.")
    for v in (t.max_sub_partners, t.max_users):
        if v is not None and v < 0:
            raise LicenseError("bad_limit", "Limits can't be negative.")


def issue(
    db: Session, secret: str, tenant: Tenant, terms: Terms, actor: str
) -> tuple[PartnerLicense, str]:
    """A new license with a fresh key. An unused key issued before for the account stops working
    (one open key per account); an active license stays in force until the new one is used."""
    if not needs_license(tenant):
        raise LicenseError("not_partner", "Only partners and sub-partners need a license.")
    _check_terms(terms)
    for old in licenses(db, tenant.id):
        if old.status == "issued":
            old.status, old.key_hash, old.key_secret = "replaced", None, None
            old.reason = "A newer key was issued."
            event(db, tenant.id, old, "key_withdrawn", actor)
    lic = PartnerLicense(
        tenant_id=tenant.id,
        number=_number(db),
        plan=terms.plan,
        status="issued",
        starts_at=terms.starts_at or utcnow(),
        expires_at=terms.expires_at,
        max_sub_partners=terms.max_sub_partners,
        max_users=terms.max_users,
        covers_sub_partners=terms.covers_sub_partners,
        note=(terms.note or "").strip() or None,
        issued_by=actor,
        send_count=0,
    )
    db.add(lic)
    db.flush()
    key = _new_key(db, secret, lic)
    event(db, tenant.id, lic, "issued", actor, plan=lic.plan,
          expires_at=_iso(lic.expires_at))  # fmt: skip
    return lic, key


def _iso(d: datetime | None) -> str | None:
    return d.isoformat() if d else None


def _activate(db: Session, lic: PartnerLicense, actor: str, how: str) -> None:
    tenant = db.get(Tenant, lic.tenant_id)
    assert tenant is not None
    for old in licenses(db, tenant.id):
        if old.id != lic.id and old.status in ("active", "suspended"):
            old.status, old.reason = "replaced", f"Replaced by {lic.number}."
            event(db, tenant.id, old, "replaced", actor, by=lic.number)
    lic.status = "active"
    lic.redeemed_at, lic.redeemed_by = utcnow(), actor
    lic.key_hash, lic.key_secret = None, None  # one time: the key never works again
    event(db, tenant.id, lic, how, actor)
    apply(db, tenant)


def redeem(db: Session, secret: str, key: str, actor: str) -> PartnerLicense:
    """Use an activation key (public page or Super Admin). Works once."""
    body = read_key(secret, key)
    lic = db.get(PartnerLicense, str(body.get("lid")))
    if lic is None or lic.tenant_id.hex != body.get("tid"):
        raise LicenseError("key_invalid", "This license key is not valid.")
    if lic.key_hash != sha256_hex("".join(key.split())):
        if lic.redeemed_at is not None:
            raise LicenseError("key_used", "This license key was already used.")
        raise LicenseError("key_withdrawn", "This license key was replaced or withdrawn.")
    if lic.status != "issued":
        raise LicenseError("key_withdrawn", "This license key was replaced or withdrawn.")
    if is_expired(lic):
        raise LicenseError("key_expired", "This license has already ended.")
    _activate(db, lic, actor, "redeemed")
    return lic


def activate_now(db: Session, lic: PartnerLicense, actor: str) -> None:
    """The Super Admin holds every key: activate without typing it."""
    if lic.status != "issued":
        raise LicenseError(
            "not_open", "Only a license whose key hasn't been used can be activated."
        )
    _activate(db, lic, actor, "activated_by_admin")


def rotate_key(db: Session, secret: str, lic: PartnerLicense, actor: str) -> str:
    if lic.status != "issued":
        raise LicenseError("not_open", "The key was already used.")
    key = _new_key(db, secret, lic)
    event(db, lic.tenant_id, lic, "key_rotated", actor)
    return key


def suspend(db: Session, lic: PartnerLicense, actor: str, reason: str) -> None:
    if lic.status != "active":
        raise LicenseError("not_active", "Only an active license can be suspended.")
    lic.status, lic.suspended_at, lic.reason = "suspended", utcnow(), reason
    event(db, lic.tenant_id, lic, "suspended", actor, reason=reason)
    apply(db, db.get(Tenant, lic.tenant_id))  # type: ignore[arg-type]


def resume(db: Session, lic: PartnerLicense, actor: str) -> None:
    if lic.status != "suspended":
        raise LicenseError("not_suspended", "This license is not suspended.")
    lic.status, lic.suspended_at, lic.reason = "active", None, None
    event(db, lic.tenant_id, lic, "resumed", actor)
    apply(db, db.get(Tenant, lic.tenant_id))  # type: ignore[arg-type]


def revoke(db: Session, lic: PartnerLicense, actor: str, reason: str) -> None:
    if lic.status in ("revoked", "replaced"):
        raise LicenseError("closed", "This license is already closed.")
    lic.status, lic.revoked_at, lic.reason = "revoked", utcnow(), reason
    lic.key_hash = lic.key_secret = None
    event(db, lic.tenant_id, lic, "revoked", actor, reason=reason)
    apply(db, db.get(Tenant, lic.tenant_id))  # type: ignore[arg-type]


def change(db: Session, lic: PartnerLicense, terms: Terms, actor: str) -> None:
    """Change plan, end date and limits of an open or active license (extend / renew)."""
    if lic.status in ("revoked", "replaced"):
        raise LicenseError("closed", "This license is closed. Issue a new one.")
    terms.starts_at = terms.starts_at or lic.starts_at
    _check_terms(terms, keep=lic.plan)
    before = {"plan": lic.plan, "expires_at": _iso(lic.expires_at),
              "max_sub_partners": lic.max_sub_partners, "max_users": lic.max_users,
              "covers_sub_partners": lic.covers_sub_partners}  # fmt: skip
    lic.plan, lic.starts_at, lic.expires_at = terms.plan, terms.starts_at, terms.expires_at
    lic.max_sub_partners, lic.max_users = terms.max_sub_partners, terms.max_users
    lic.covers_sub_partners = terms.covers_sub_partners
    if terms.note is not None:
        lic.note = terms.note.strip() or None
    after = {"plan": lic.plan, "expires_at": _iso(lic.expires_at),
             "max_sub_partners": lic.max_sub_partners, "max_users": lic.max_users,
             "covers_sub_partners": lic.covers_sub_partners}  # fmt: skip
    changed = {k: [before[k], after[k]] for k in after if before[k] != after[k]}
    action = "extended" if set(changed) == {"expires_at"} else "changed"
    event(db, lic.tenant_id, lic, action, actor, changes=changed)
    apply(db, db.get(Tenant, lic.tenant_id))  # type: ignore[arg-type]


def extend(db: Session, lic: PartnerLicense, days: int, actor: str) -> None:
    base = lic.expires_at if lic.expires_at and lic.expires_at > utcnow() else utcnow()
    change(db, lic, Terms(plan=lic.plan,
                          starts_at=lic.starts_at, expires_at=base + timedelta(days=days),
                          max_sub_partners=lic.max_sub_partners, max_users=lic.max_users,
                          covers_sub_partners=lic.covers_sub_partners), actor)  # fmt: skip


def mark_sent(db: Session, lic: PartnerLicense, to: str, actor: str, emailed: bool) -> None:
    lic.sent_to, lic.sent_at = to, utcnow()
    lic.send_count = (lic.send_count or 0) + 1
    event(db, lic.tenant_id, lic, "key_emailed" if emailed else "email_failed", actor, to=to)
