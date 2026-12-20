"""Sign-in protection: known devices, a device check on sessions, self-lock

- user_devices: browsers each person signed in from (cookie hash), for the new-device check
  and the Signed-in devices page;
- auth_sessions.device_check: this session must pass an emailed code first (new device);
- users.self_locked_at: the person locked their account from a "Was this you?" email.

Revision ID: 0088
Revises: 0087
Create Date: 2026-12-20 06:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0088"
down_revision: str | None = "0087"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "self_locked_at" not in {c["name"] for c in insp.get_columns("users")}:
        op.add_column("users", sa.Column("self_locked_at", sa.DateTime(), nullable=True))
    if "device_check" not in {c["name"] for c in insp.get_columns("auth_sessions")}:
        op.add_column(
            "auth_sessions",
            sa.Column("device_check", sa.Boolean(), nullable=False, server_default=sa.false()),
        )
    if not insp.has_table("user_devices"):
        op.create_table(
            "user_devices",
            sa.Column("id", sa.BINARY(16), primary_key=True),
            sa.Column(
                "user_id",
                sa.BINARY(16),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
                index=True,
            ),
            sa.Column("token_hash", sa.String(64), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(), nullable=False),
            sa.Column("ip", sa.String(45), nullable=True),
            sa.Column("country", sa.String(2), nullable=True),
            sa.Column("user_agent", sa.String(255), nullable=True),
            sa.UniqueConstraint("user_id", "token_hash", name="uq_user_devices_token"),
        )


def downgrade() -> None:
    op.drop_table("user_devices")
    op.drop_column("auth_sessions", "device_check")
    op.drop_column("users", "self_locked_at")
