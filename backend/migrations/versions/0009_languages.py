"""languages: a user's language, an account's default language, wording per language

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-22 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("language", sa.String(length=10), nullable=True))
    op.add_column("branding", sa.Column("default_language", sa.String(length=10), nullable=True))
    # Existing custom wording was written in English.
    op.add_column(
        "mail_templates",
        sa.Column("language", sa.String(length=10), nullable=False, server_default="en"),
    )
    op.execute(
        "ALTER TABLE mail_templates DROP PRIMARY KEY, "
        "ADD PRIMARY KEY (tenant_id, `key`, language)"
    )


def downgrade() -> None:
    op.execute("DELETE FROM mail_templates WHERE language <> 'en'")
    op.execute("ALTER TABLE mail_templates DROP PRIMARY KEY, ADD PRIMARY KEY (tenant_id, `key`)")
    op.drop_column("mail_templates", "language")
    op.drop_column("branding", "default_language")
    op.drop_column("users", "language")
