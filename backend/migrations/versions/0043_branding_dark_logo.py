"""branding: a second logo for dark themes

Revision ID: 0043
Revises: 0042
Create Date: 2026-12-05 07:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0043"
down_revision: str | None = "0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("branding", sa.Column("logo_dark_file", sa.String(100), nullable=True))
    # Accounts below keep following the account above, as they do for the main logo.


def downgrade() -> None:
    op.drop_column("branding", "logo_dark_file")
