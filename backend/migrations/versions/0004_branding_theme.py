"""branding theme and sign-in layout

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-21 11:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "branding",
        sa.Column("theme", sa.String(length=20), server_default="standard", nullable=False),
    )
    op.add_column("branding", sa.Column("login_layout", sa.String(length=20), nullable=True))


def downgrade() -> None:
    op.drop_column("branding", "login_layout")
    op.drop_column("branding", "theme")
