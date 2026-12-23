"""Marketing mail settings: the account's own words for the footer of campaign emails

- footer_reason: why the reader gets the email (default "You are receiving this email from ...").
- view_text / unsubscribe_text: the words of the two footer links. The links themselves always stay.

Revision ID: 0097
Revises: 0096
Create Date: 2026-12-23 11:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0097"
down_revision: str | None = "0096"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = (("footer_reason", 300), ("view_text", 60), ("unsubscribe_text", 60))


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    have = _columns("marketing_mail_settings")
    for name, size in COLUMNS:
        if name not in have:
            op.add_column(
                "marketing_mail_settings", sa.Column(name, sa.String(size), nullable=True)
            )


def downgrade() -> None:
    have = _columns("marketing_mail_settings")
    for name, _ in COLUMNS:
        if name in have:
            op.drop_column("marketing_mail_settings", name)
