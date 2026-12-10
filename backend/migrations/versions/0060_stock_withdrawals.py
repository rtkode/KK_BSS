"""SIM stock: an account can take available stock back from an account below it

stock_withdrawals keeps each withdrawal: who took how many SIMs from whom, the remarks given and
whether the partner was emailed.

Revision ID: 0060
Revises: 0059
Create Date: 2026-12-10 17:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

DT = mysql.DATETIME(fsp=6)


def _uuid() -> sa.types.TypeEngine:  # type: ignore[type-arg]
    return sa.BINARY(length=16)


revision: str = "0060"
down_revision: str | None = "0059"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "stock_withdrawals",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("partner_id", _uuid(), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=True),
        sa.Column("form_factor", sa.String(length=5), nullable=True),
        sa.Column("service_type", sa.String(length=1), nullable=True),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("held_before", sa.Integer(), nullable=False),
        sa.Column("lines", sa.JSON(), nullable=False),
        sa.Column("remarks", sa.Text(), nullable=False),
        sa.Column("notify", sa.Boolean(), nullable=False),
        sa.Column("notified", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name=op.f("fk_stock_withdrawals_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["partner_id"], ["tenants.id"], name=op.f("fk_stock_withdrawals_partner_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"], ["suppliers.id"],
            name=op.f("fk_stock_withdrawals_supplier_id_suppliers"), ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stock_withdrawals")),
    )  # fmt: skip
    op.create_index(op.f("ix_stock_withdrawals_tenant_id"), "stock_withdrawals", ["tenant_id"])
    op.create_index(op.f("ix_stock_withdrawals_partner_id"), "stock_withdrawals", ["partner_id"])


def downgrade() -> None:
    op.drop_table("stock_withdrawals")
