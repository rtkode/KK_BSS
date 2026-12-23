"""Marketing mail settings: hide the "View in your browser" link in campaign email footers

hide_view_link: true leaves the link out. The unsubscribe link always stays.

Revision ID: 0098
Revises: 0097
Create Date: 2026-12-23 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0098"
down_revision: str | None = "0097"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    if "hide_view_link" not in _columns("marketing_mail_settings"):
        op.add_column(
            "marketing_mail_settings",
            sa.Column("hide_view_link", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    if "hide_view_link" in _columns("marketing_mail_settings"):
        op.drop_column("marketing_mail_settings", "hide_view_link")
