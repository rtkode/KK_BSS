"""email sign-in code as a second step

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-21 18:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("email_mfa_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("users", sa.Column("email_code_hash", sa.String(length=64), nullable=True))
    op.add_column("users", sa.Column("email_code_expires_at", mysql.DATETIME(fsp=6), nullable=True))
    op.add_column("users", sa.Column("email_code_sent_at", mysql.DATETIME(fsp=6), nullable=True))
    op.add_column(
        "users",
        sa.Column("email_code_attempts", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    for col in (
        "email_code_attempts",
        "email_code_sent_at",
        "email_code_expires_at",
        "email_code_hash",
        "email_mfa_enabled",
    ):
        op.drop_column("users", col)
