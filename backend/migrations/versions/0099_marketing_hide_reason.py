"""Marketing mail settings: hide the "why you get this" line in campaign email footers

hide_reason: true leaves out "You are receiving this email from ... because ...". The
unsubscribe link always stays.

Revision ID: 0099
Revises: 0098
Create Date: 2026-12-24 02:20:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0099"
down_revision: str | None = "0098"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    if "hide_reason" not in _columns("marketing_mail_settings"):
        op.add_column(
            "marketing_mail_settings",
            sa.Column("hide_reason", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    if "hide_reason" in _columns("marketing_mail_settings"):
        op.drop_column("marketing_mail_settings", "hide_reason")
