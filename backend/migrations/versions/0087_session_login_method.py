"""How a session was signed in (password or emailed code)

Someone who signs in with an emailed code is not asked to replace a temporary password: they
didn't use it. The session remembers the way in so the first-password step applies only to
password sign-ins.

Revision ID: 0087
Revises: 0086
Create Date: 2026-12-19 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0087"
down_revision: str | None = "0086"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "login_method" not in {c["name"] for c in insp.get_columns("auth_sessions")}:
        op.add_column("auth_sessions", sa.Column("login_method", sa.String(16), nullable=True))


def downgrade() -> None:
    op.drop_column("auth_sessions", "login_method")
