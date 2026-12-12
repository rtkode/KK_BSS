"""Partner billing type: usage based (default) or fixed packages

tenant_profiles.billing_type says how the account above bills the partner. "usage" rates the
actual usage of the partner's customers (supplier CDRs) on the partner's rate card at every level
of the network. "fixed" (packages) is stored for later and bills like usage for now.

Revision ID: 0069
Revises: 0068
Create Date: 2026-12-12 10:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tenant_profiles",
        sa.Column("billing_type", sa.String(10), nullable=False, server_default="usage"),
    )


def downgrade() -> None:
    op.drop_column("tenant_profiles", "billing_type")
