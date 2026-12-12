"""Simple home view: a partner's people can start on big module tiles instead of the menu

tenant_profiles.home_view is the screen an account's people land on: "full" (the menu on the
left, as before) or "simple" (big tiles for the modules they can use, no menu). The account
above sets it on the partner's page. home_view_locked keeps everyone on it (they can't switch
in My appearance). Each person's own choice stays in users.appearance["layout"].

Revision ID: 0066
Revises: 0065
Create Date: 2026-12-12 08:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0066"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tenant_profiles",
        sa.Column("home_view", sa.String(10), nullable=False, server_default="full"),
    )
    op.add_column(
        "tenant_profiles",
        sa.Column("home_view_locked", sa.Boolean(), nullable=False, server_default=sa.text("0")),
    )


def downgrade() -> None:
    op.drop_column("tenant_profiles", "home_view_locked")
    op.drop_column("tenant_profiles", "home_view")
