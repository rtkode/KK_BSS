"""Reseller commissions and bonus offers

reseller_commissions: what a reseller earned on each activated SIM.
reseller_offers: bonus data an account gives on its resellers' SIMs (by reseller, plan, ICCIDs).

One row per reseller and SIM (resellers of resellers: one per reseller on the way up), owed by
the account straight above it; earned, then marked paid.

Revision ID: 0075
Revises: 0074
Create Date: 2026-12-13 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075"
down_revision: str | None = "0074"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ID = sa.String(36)
UUID = sa.BINARY(16)


def upgrade() -> None:
    op.create_table(
        "reseller_commissions",
        sa.Column("id", ID, primary_key=True),
        sa.Column("reseller_id", UUID, sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("payer_id", UUID, sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("sim_id", ID, nullable=False, index=True),
        sa.Column("iccid", sa.String(22), nullable=False),
        sa.Column("service_id", ID, nullable=True),
        sa.Column("bundle_id", ID, nullable=True),
        sa.Column("plan_name", sa.String(200), nullable=False),
        sa.Column("price", sa.Numeric(14, 4), nullable=True),
        sa.Column("currency", sa.String(3), nullable=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("rate", sa.Numeric(12, 4), nullable=False),
        sa.Column("amount", sa.Numeric(14, 4), nullable=False),
        sa.Column("earned_at", sa.DateTime(), nullable=False, index=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="earned"),
        sa.Column("paid_at", sa.DateTime(), nullable=True),
        sa.Column("paid_by", sa.String(254), nullable=True),
        sa.Column("note", sa.String(300), nullable=True),
        sa.UniqueConstraint("reseller_id", "sim_id", name="uq_reseller_commission"),
    )  # fmt: skip

    op.create_table(
        "reseller_offers",
        sa.Column("id", ID, primary_key=True),
        sa.Column("owner_id", UUID, sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("reseller_id", UUID, sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=True, index=True),
        sa.Column("bundle_id", ID, nullable=True),
        sa.Column("area", sa.String(40), nullable=False, server_default=""),
        sa.Column("iccids", sa.JSON(), nullable=False),
        sa.Column("bonus_pct", sa.Numeric(7, 2), nullable=False),
        sa.Column("starts_at", sa.DateTime(), nullable=False),
        sa.Column("ends_at", sa.DateTime(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("created_by", sa.String(254), nullable=True),
    )  # fmt: skip


def downgrade() -> None:
    op.drop_table("reseller_offers")
    op.drop_table("reseller_commissions")
