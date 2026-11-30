"""supplier credentials from the server's .env

supplier_connections.username_env / secret_env / private_key_env hold the NAMES of environment
variables (e.g. ROAM_USERNAME, ROAM_PASSWORD); the values stay in the server's .env and are
read when a call is made. Values saved earlier in the database keep working until a variable
name replaces them.

Revision ID: 0038
Revises: 0037
Create Date: 2026-11-30 16:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0038"
down_revision: str | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("username_env", "secret_env", "private_key_env")


def upgrade() -> None:
    for name in COLUMNS:
        op.add_column("supplier_connections", sa.Column(name, sa.String(80), nullable=True))


def downgrade() -> None:
    for name in reversed(COLUMNS):
        op.drop_column("supplier_connections", name)
