"""Partner licenses: the Super Admin's activation keys for partners and sub-partners.

A partner (or sub-partner) works only while it holds an active license, and every partner above
it does too. The Super Admin issues a license in License Management: plan, start and end, limits
and whether it also covers the sub-partners below. Issuing makes an encrypted, signed activation
key (services/licensing). The key works once: the Super Admin redeems it straight away, or emails
it to the partner, who redeems it on the public activation page.

tenants.license_status mirrors where the account stands, so the per-request sign-in check needs no
join: pending (no license yet), active (its own license), covered (a sub-partner whose parent's
license covers it), suspended, revoked. Platform and resellers have none (NULL).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# Per license: issued (key not used yet), active, suspended, revoked (for good), replaced (a newer
# license of the same account was activated). Expired is worked out from expires_at.
LICENSE_STATUSES = ("issued", "active", "suspended", "revoked", "replaced")
PLANS = ("starter", "growth", "enterprise", "custom", "legacy")


class PartnerLicense(TimestampMixin, Base):
    __tablename__ = "partner_licenses"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    number: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    plan: Mapped[str] = mapped_column(String(20), nullable=False, default="starter")
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="issued", index=True)
    starts_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Limits (None: no limit). Sub-partners counts partners straight below the account.
    max_sub_partners: Mapped[int | None] = mapped_column(Integer, nullable=True)
    max_users: Mapped[int | None] = mapped_column(Integer, nullable=True)
    covers_sub_partners: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The activation key: only its hash is used to check it; an encrypted copy is kept so the
    # Super Admin can copy or resend it until it is used, then it is wiped.
    key_hash: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    key_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    key_hint: Mapped[str | None] = mapped_column(String(12), nullable=True)
    redeemed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    redeemed_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    sent_to: Mapped[str | None] = mapped_column(String(254), nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    send_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    issued_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    suspended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    reason: Mapped[str | None] = mapped_column(String(500), nullable=True)


class LicenseEvent(Base):
    """History: every step taken on an account's licenses, newest shown first."""

    __tablename__ = "license_events"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    license_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("partner_licenses.id", ondelete="SET NULL"), nullable=True
    )
    action: Mapped[str] = mapped_column(String(30), nullable=False)
    actor: Mapped[str | None] = mapped_column(String(254), nullable=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow, index=True)
    details: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
