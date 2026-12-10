"""Shop orders: put the plan on an eSIM the customer already has

When a customer already holds an eSIM from the supplier of the plan they are buying, the shop asks
whether to add the plan to that eSIM or to get a new one. target_sim_id keeps the eSIM they chose
(None: a new eSIM from stock, as before).

Revision ID: 0059
Revises: 0058
Create Date: 2026-12-10 14:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0059"
down_revision: str | None = "0058"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("store_orders", sa.Column("target_sim_id", sa.String(length=36), nullable=True))


def downgrade() -> None:
    op.drop_column("store_orders", "target_sim_id")
