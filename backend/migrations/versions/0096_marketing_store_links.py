"""Marketing mail settings: the account's App Store and Google Play links

App Store / Google Play badges in campaign emails link here when the block has no link of its own.

Revision ID: 0096
Revises: 0095
Create Date: 2026-12-23 11:10:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0096"
down_revision: str | None = "0095"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("app_store_url", "play_store_url")


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    have = _columns("marketing_mail_settings")
    for name in COLUMNS:
        if name not in have:
            op.add_column("marketing_mail_settings", sa.Column(name, sa.String(500), nullable=True))


def downgrade() -> None:
    have = _columns("marketing_mail_settings")
    for name in COLUMNS:
        if name in have:
            op.drop_column("marketing_mail_settings", name)
