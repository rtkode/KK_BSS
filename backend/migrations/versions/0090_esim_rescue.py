"""eSIM rescue: an alarm for each paid new-eSIM order that got no eSIM, and its switch

- esim_rescue_settings: per account, automatic or manual, the timer in minutes, and whether
  the customer is emailed that we're working on it;
- esim_alarms: one per order, open until the eSIM is issued (or the order is refunded).

Revision ID: 0090
Revises: 0089
Create Date: 2026-12-20 16:40:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0090"
down_revision: str | None = "0089"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    have = set(sa.inspect(op.get_bind()).get_table_names())
    if "esim_rescue_settings" not in have:
        op.create_table(
            "esim_rescue_settings",
            sa.Column(
                "tenant_id",
                sa.BINARY(16),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("mode", sa.String(10), nullable=False, server_default="auto"),
            sa.Column("minutes", sa.Integer(), nullable=False, server_default="15"),
            sa.Column("mail_customer", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("updated_at", sa.DateTime, nullable=False),
            sa.Column("updated_by", sa.String(254), nullable=True),
        )
    if "esim_alarms" not in have:
        op.create_table(
            "esim_alarms",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "tenant_id",
                sa.BINARY(16),
                sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "order_id",
                sa.String(36),
                sa.ForeignKey("store_orders.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("service_id", sa.String(36), nullable=True),
            sa.Column("status", sa.String(10), nullable=False, server_default="open"),
            sa.Column("reason", sa.String(20), nullable=False, server_default="no_stock"),
            sa.Column("mode", sa.String(10), nullable=False, server_default="auto"),
            sa.Column("raised_at", sa.DateTime, nullable=False),
            sa.Column("due_at", sa.DateTime, nullable=False),
            sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("last_try_at", sa.DateTime, nullable=True),
            sa.Column("last_result", sa.String(300), nullable=True),
            sa.Column("customer_mailed_at", sa.DateTime, nullable=True),
            sa.Column("resolved_at", sa.DateTime, nullable=True),
            sa.Column("resolved_how", sa.String(10), nullable=True),
            sa.Column("resolved_by", sa.String(254), nullable=True),
            sa.Column("iccid", sa.String(30), nullable=True),
            sa.UniqueConstraint("order_id", name="uq_esim_alarms_order_id"),
        )
        op.create_index("ix_esim_alarms_tenant_id", "esim_alarms", ["tenant_id"])
        op.create_index("ix_esim_alarms_status", "esim_alarms", ["status"])


def downgrade() -> None:
    op.drop_table("esim_alarms")
    op.drop_table("esim_rescue_settings")
