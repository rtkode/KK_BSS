"""every IMSI of each supplier's profile on an S2P SIM

Revision ID: 0020
Revises: 0019
Create Date: 2026-11-24 18:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("sim_iccids", sa.Column("imsis", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("sim_iccids", "imsis")
