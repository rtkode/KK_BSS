"""Token icon: a partner picks a built-in icon for its token or uploads its own picture.

`token_settings.icon` is a built-in icon's key ("coin", "star", "gem"...) or "image";
`token_settings.icon_file` the uploaded picture (a media file name).

Revision ID: 0049
Revises: 0048
Create Date: 2026-12-07 15:10:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "token_settings",
        sa.Column("icon", sa.String(length=20), nullable=False, server_default="coin"),
    )
    op.add_column("token_settings", sa.Column("icon_file", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("token_settings", "icon_file")
    op.drop_column("token_settings", "icon")
