"""branding fonts

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-21 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("branding", sa.Column("font_body", sa.String(length=40), nullable=True))
    op.add_column("branding", sa.Column("font_heading", sa.String(length=40), nullable=True))


def downgrade() -> None:
    op.drop_column("branding", "font_heading")
    op.drop_column("branding", "font_body")
