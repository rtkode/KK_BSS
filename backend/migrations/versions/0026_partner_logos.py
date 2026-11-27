"""partner logos: a logo per account, shown wherever the account appears

Revision ID: 0026
Revises: 0025
Create Date: 2026-11-27 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tenants", sa.Column("logo_file", sa.String(100), nullable=True))


def downgrade() -> None:
    op.drop_column("tenants", "logo_file")
