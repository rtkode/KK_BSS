"""Partner's own reseller id at a supplier

tenant_suppliers.reseller_id: the reseller id this partner uses at the supplier (the
"reseller_id" setting of the supplier's API connection). Empty = the account above's value,
up to the supplier's own. The supplier master never changes.

Revision ID: 0079
Revises: 0078
Create Date: 2026-12-14 10:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0079"
down_revision: str | None = "0078"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tenant_suppliers", sa.Column("reseller_id", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("tenant_suppliers", "reseller_id")
