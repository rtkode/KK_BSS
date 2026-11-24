"""each user's own theme and fonts

Revision ID: 0018
Revises: 0017
Create Date: 2026-11-24 13:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("appearance", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "appearance")
