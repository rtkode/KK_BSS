"""view as partner: a session can look at the app as an account below, read-only

Revision ID: 0033
Revises: 0032
Create Date: 2026-11-28 16:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0033"
down_revision: str | None = "0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)


def upgrade() -> None:
    op.add_column("auth_sessions", sa.Column("view_tenant_id", sa.BINARY(length=16), nullable=True))
    op.add_column("auth_sessions", sa.Column("view_user_id", sa.BINARY(length=16), nullable=True))
    op.add_column("auth_sessions", sa.Column("view_started_at", DT, nullable=True))
    op.add_column("auth_sessions", sa.Column("view_expires_at", DT, nullable=True))


def downgrade() -> None:
    op.drop_column("auth_sessions", "view_expires_at")
    op.drop_column("auth_sessions", "view_started_at")
    op.drop_column("auth_sessions", "view_user_id")
    op.drop_column("auth_sessions", "view_tenant_id")
