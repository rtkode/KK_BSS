"""supplier credentials from the server's .env

supplier_connections.username_env / secret_env / private_key_env hold the NAMES of environment
variables (e.g. ROAM_USERNAME, ROAM_PASSWORD); the values stay in the server's .env and are
read when a call is made. Values saved earlier in the database keep working until a variable
name replaces them.

First written as 0038 on the supplier-API branch; renumbered 0056 when the open branches were
combined. A column that already exists (database upgraded on that branch) is left alone.

Revision ID: 0056
Revises: 0055
Create Date: 2026-11-30 16:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0056"
down_revision: str | None = "0055"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("username_env", "secret_env", "private_key_env")


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("supplier_connections")}
    for name in COLUMNS:
        if name in have:
            continue
        op.add_column("supplier_connections", sa.Column(name, sa.String(80), nullable=True))


def downgrade() -> None:
    for name in reversed(COLUMNS):
        op.drop_column("supplier_connections", name)
