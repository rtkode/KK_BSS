"""Screens a role or an account can't open

The role editor and a partner's Access tab can switch single screens off (My appearance, one
Master data screen, ...). The screens are kept by their address: roles.hidden_screens for a
role's users, tenant_profiles.hidden_screens for an account and every account below it.

Revision ID: 0086
Revises: 0085
Create Date: 2026-12-19 06:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0086"
down_revision: str | None = "0085"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    for table in ("roles", "tenant_profiles"):
        if "hidden_screens" not in {c["name"] for c in insp.get_columns(table)}:
            op.add_column(table, sa.Column("hidden_screens", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("tenant_profiles", "hidden_screens")
    op.drop_column("roles", "hidden_screens")
