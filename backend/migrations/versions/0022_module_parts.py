"""partner access: parts of a module (sub-modules) can be switched off on their own

Revision ID: 0022
Revises: 0021
Create Date: 2026-11-25 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tenant_modules", sa.Column("parts_off", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("tenant_modules", "parts_off")
