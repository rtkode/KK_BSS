"""Supplier country ID on supplier rate lines

supplier_rates.supplier_ref: the supplier's own id for a country, read from the rate sheet's
"Supplier Country ID" column (required on import) and used when calling the supplier's API.

Revision ID: 0078
Revises: 0077
Create Date: 2026-12-14 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0078"
down_revision: str | None = "0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("supplier_rates", sa.Column("supplier_ref", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("supplier_rates", "supplier_ref")
