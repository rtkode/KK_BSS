"""the rate cards page is now a dashboard: rename its menu entry

Revision ID: 0021
Revises: 0020
Create Date: 2026-11-24 20:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD = ("Rate comparison", "Supplier rates side by side, per country")
NEW = ("Rate cards", "Every supplier's rate card at a glance")


def _rename(src: tuple[str, str], dst: tuple[str, str]) -> None:
    # Only the default label: a label changed by hand in Settings > Menu is left alone.
    op.get_bind().execute(
        sa.text(
            "UPDATE menu_items SET label = :label, hint = :hint "
            "WHERE route_path = '/suppliers/rates' AND label = :old"
        ),
        {"label": dst[0], "hint": dst[1], "old": src[0]},
    )


def upgrade() -> None:
    _rename(OLD, NEW)


def downgrade() -> None:
    _rename(NEW, OLD)
