"""user partner access: which partners below their account a user may work with

- users.partner_scope: JSON list of tenant ids. NULL = every partner below (as before);
  a list = only those partners (and everything below each of them), plus the user's own account.

Revision ID: 0090
Revises: 0089
Create Date: 2026-12-20 16:45:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0090"
down_revision: str | None = "0089"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("users")}
    if "partner_scope" not in cols:
        op.add_column("users", sa.Column("partner_scope", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "partner_scope")
