"""Branding images an account set itself, and those it only copied from the account above.

A new partner or reseller starts with copies of its parent's logos and icon (tenants.create_child).
Those copies are not the account's own: when the partner is given its own logo (partner wizard,
partner page) they make way for it, and when the parent changes an image the accounts below that
still show the old copy follow. An image is the account's own when it was set for that account
under Settings > Branding (an audited "branding.updated" change), or, for the logo, when it is the
logo the partner was given on its partner page.
"""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditLog, Branding, Tenant
from app.services import tenancy
from app.services.tenancy import visible_tenant_ids

FIELDS = ("logo_file", "logo_dark_file", "favicon_file", "login_bg_file")


def own_values(db: Session, tenant_id: uuid.UUID) -> dict[str, set[str | None]]:
    """Per image column, every value the account set for itself under Branding."""
    out: dict[str, set[str | None]] = {f: set() for f in FIELDS}
    rows = db.scalars(
        select(AuditLog.after).where(
            AuditLog.action == "branding.updated",
            AuditLog.entity_type == "branding",
            AuditLog.entity_id == str(tenant_id),
        )
    )
    for after in rows:
        if isinstance(after, dict):
            for f in FIELDS:
                if f in after:
                    out[f].add(after[f])
    return out


def is_own(db: Session, b: Branding, field: str, *, tenant: Tenant | None = None) -> bool:
    """The image in `field` was set for this account itself (not copied from above)."""
    value = getattr(b, field)
    tenant = tenant or db.get(Tenant, b.tenant_id)
    if (
        field == "logo_file"
        and value is not None
        and tenant is not None
        and value == tenant.logo_file
    ):
        return True
    return value in own_values(db, b.tenant_id)[field]


def hand_down(
    db: Session, tenant_id: uuid.UUID, field: str, old: str | None, new: str | None
) -> None:
    """The account's image in `field` went from old to new: every account below it that still
    shows the old one as a copy (never set its own) shows the new one."""
    if old == new or old is None:
        return
    with tenancy.unlimited(db):  # account-wide: not limited to the user's partners
        below = [t for t in visible_tenant_ids(db, tenant_id) if t != tenant_id]
    if not below:
        return
    for b in db.scalars(select(Branding).where(Branding.tenant_id.in_(below))):
        if getattr(b, field) == old and not is_own(db, b, field):
            setattr(b, field, new)
