"""Reseller voucher prints

reseller_voucher_prints: each run of printed QR vouchers for a reseller's SIMs (first prints
and reprints), so the reseller and the accounts above see every copy that went out.

Revision ID: 0076
Revises: 0075
Create Date: 2026-12-13 14:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076"
down_revision: str | None = "0075"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "reseller_voucher_prints",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "reseller_id",
            sa.BINARY(16),
            sa.ForeignKey("tenants.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("printed_by_tenant", sa.BINARY(16), nullable=True),
        sa.Column("printed_by", sa.String(254), nullable=True),
        sa.Column("template", sa.String(20), nullable=False),
        sa.Column("iccids", sa.JSON, nullable=False),
        sa.Column("count", sa.Integer, nullable=False, server_default="0"),
        sa.Column("reprints", sa.Integer, nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("reseller_voucher_prints")
