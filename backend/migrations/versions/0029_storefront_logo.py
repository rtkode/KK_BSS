"""storefronts: a logo and browser-tab icon of the shop's own

Revision ID: 0029
Revises: 0028
Create Date: 2026-11-27 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0029"
down_revision: str | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("storefronts", sa.Column("logo_file", sa.String(length=100), nullable=True))
    op.add_column("storefronts", sa.Column("favicon_file", sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column("storefronts", "favicon_file")
    op.drop_column("storefronts", "logo_file")
