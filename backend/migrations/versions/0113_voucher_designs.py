"""Voucher designs: how a partner's printed QR vouchers look

promo_voucher_designs: size, bleed, background and elements of each saved design.
promo_esim_batches.design_id: the design an issue was last printed with.

Revision ID: 0113
Revises: 0111
Create Date: 2027-01-01 06:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision: str = "0113"
down_revision: str | None = "0111"  # 0112 is on the social accounts branch
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "promo_voucher_designs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.BINARY(16),
                  sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("layout", sa.JSON, nullable=False),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", DATETIME(fsp=6), nullable=False),
        sa.Column("updated_by", sa.String(254), nullable=True),
    )  # fmt: skip
    op.create_index("ix_promo_voucher_designs_tenant_id", "promo_voucher_designs", ["tenant_id"])
    op.add_column("promo_esim_batches", sa.Column("design_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("promo_esim_batches", "design_id")
    op.drop_table("promo_voucher_designs")
