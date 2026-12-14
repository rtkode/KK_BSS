"""Unlimited data bundles

partner_catalogue_bundles.data_unlimited: the bundle is sold as unlimited data. Its data_amount
and data_unit stay, as the usage it is priced on (cost = per-MB rate x that amount).
customer_services.data_unlimited: the plan a customer holds has no data cap (data_mb is null).

Revision ID: 0081
Revises: 0080
Create Date: 2026-12-14 11:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0081"
down_revision: str | None = "0080"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for table in ("partner_catalogue_bundles", "customer_services"):
        op.add_column(
            table,
            sa.Column("data_unlimited", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    for table in ("customer_services", "partner_catalogue_bundles"):
        op.drop_column(table, "data_unlimited")
