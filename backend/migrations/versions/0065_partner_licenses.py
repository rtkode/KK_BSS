"""Partner licenses: Super Admin activation keys for partners and sub-partners

partner_licenses keeps each license (plan, dates, limits, the activation key's hash and an
encrypted copy until it is used); license_events keeps its history. tenants.license_status and
tenants.license_expires_at mirror where each account stands, for the sign-in check.

Existing partners and sub-partners keep working: each gets an active "legacy" license with no
end date and no limits, so nothing changes until the Super Admin decides otherwise. Partners
made from now on start "pending" until a license key is redeemed (services/licensing).

Revision ID: 0065
Revises: 0064
Create Date: 2026-12-12 06:00:00
"""

import secrets
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

DT = mysql.DATETIME(fsp=6)

revision: str = "0065"
down_revision: str | None = "0064"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _uuid() -> sa.types.TypeEngine:  # type: ignore[type-arg]
    return sa.BINARY(length=16)


def upgrade() -> None:
    op.add_column("tenants", sa.Column("license_status", sa.String(length=10), nullable=True))
    op.add_column("tenants", sa.Column("license_expires_at", DT, nullable=True))
    op.create_table(
        "partner_licenses",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("number", sa.String(length=20), nullable=False),
        sa.Column("plan", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("starts_at", DT, nullable=False),
        sa.Column("expires_at", DT, nullable=True),
        sa.Column("max_sub_partners", sa.Integer(), nullable=True),
        sa.Column("max_users", sa.Integer(), nullable=True),
        sa.Column("covers_sub_partners", sa.Boolean(), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=True),
        sa.Column("key_secret", sa.Text(), nullable=True),
        sa.Column("key_hint", sa.String(length=12), nullable=True),
        sa.Column("redeemed_at", DT, nullable=True),
        sa.Column("redeemed_by", sa.String(length=254), nullable=True),
        sa.Column("sent_to", sa.String(length=254), nullable=True),
        sa.Column("sent_at", DT, nullable=True),
        sa.Column("send_count", sa.Integer(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("issued_by", sa.String(length=254), nullable=True),
        sa.Column("suspended_at", DT, nullable=True),
        sa.Column("revoked_at", DT, nullable=True),
        sa.Column("reason", sa.String(length=500), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name=op.f("fk_partner_licenses_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_licenses")),
        sa.UniqueConstraint("number", name=op.f("uq_partner_licenses_number")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_partner_licenses_key_hash")),
    )  # fmt: skip
    op.create_index(op.f("ix_partner_licenses_tenant_id"), "partner_licenses", ["tenant_id"])
    op.create_index(op.f("ix_partner_licenses_status"), "partner_licenses", ["status"])
    op.create_table(
        "license_events",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("license_id", sa.String(length=36), nullable=True),
        sa.Column("action", sa.String(length=30), nullable=False),
        sa.Column("actor", sa.String(length=254), nullable=True),
        sa.Column("at", DT, nullable=False),
        sa.Column("details", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name=op.f("fk_license_events_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["license_id"], ["partner_licenses.id"],
            name=op.f("fk_license_events_license_id_partner_licenses"), ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_license_events")),
    )  # fmt: skip
    op.create_index(op.f("ix_license_events_tenant_id"), "license_events", ["tenant_id"])
    op.create_index(op.f("ix_license_events_at"), "license_events", ["at"])
    _grandfather()


def _grandfather() -> None:
    """Every partner that exists today gets an active legacy license: nothing stops working."""
    conn = op.get_bind()
    now = datetime.now(UTC).replace(tzinfo=None)
    ids = [r[0] for r in conn.execute(sa.text("SELECT id FROM tenants WHERE type = 'partner'"))]
    lic = sa.table("partner_licenses", *(sa.column(n) for n in (
        "id", "tenant_id", "number", "plan", "status", "starts_at", "covers_sub_partners",
        "send_count", "redeemed_at", "redeemed_by", "issued_by", "note", "created_at",
        "updated_at")))  # fmt: skip
    ev = sa.table("license_events",
                  *(sa.column(n) for n in ("id", "tenant_id", "license_id", "action", "actor",
                                           "at")), sa.column("details", sa.JSON))  # fmt: skip
    rows, events = [], []
    for tid in ids:
        lid = str(uuid.uuid4())
        rows.append({
            "id": lid, "tenant_id": tid, "number": f"LIC-{secrets.token_hex(4).upper()}",
            "plan": "legacy", "status": "active", "starts_at": now, "covers_sub_partners": False,
            "send_count": 0, "redeemed_at": now, "redeemed_by": "system upgrade",
            "issued_by": "system upgrade",
            "note": "Given automatically to a partner that existed before licensing.",
            "created_at": now, "updated_at": now,
        })  # fmt: skip
        events.append({"id": str(uuid.uuid4()), "tenant_id": tid, "license_id": lid,
                       "action": "legacy_granted", "actor": "system upgrade", "at": now,
                       "details": {}})  # fmt: skip
    if rows:
        op.bulk_insert(lic, rows)
        op.bulk_insert(ev, events)
        conn.execute(sa.text("UPDATE tenants SET license_status = 'active' WHERE type = 'partner'"))


def downgrade() -> None:
    op.drop_table("license_events")
    op.drop_table("partner_licenses")
    op.drop_column("tenants", "license_expires_at")
    op.drop_column("tenants", "license_status")
