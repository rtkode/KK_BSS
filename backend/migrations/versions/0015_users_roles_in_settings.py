"""move Users and Roles from the Partners menu into Settings

Revision ID: 0015
Revises: 0014
Create Date: 2026-11-23 18:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MENU = sa.table(
    "menu_items",
    *(sa.column(n) for n in ("id", "parent_id", "route_path", "hint", "sequence", "is_system")),
)
PAGES = (("/users", 12), ("/roles", 14))
OLD_HINT = "Your partner network and who can sign in"
NEW_HINT = "Partners, sub-partners and resellers"


def _parent_of(route: str) -> bytes | None:
    row = (
        op.get_bind().execute(sa.select(MENU.c.parent_id).where(MENU.c.route_path == route)).first()
    )
    return None if row is None else row.parent_id


def _move(source: str, target: str, sequences: dict[str, int] | None) -> None:
    """Move the pages from the group holding `source` to the group holding `target`.

    Pages someone already moved by hand are left where they are.
    """
    conn = op.get_bind()
    src, dst = _parent_of(source), _parent_of(target)
    if src is None or dst is None:
        return
    for i, (route, _) in enumerate(PAGES):
        conn.execute(
            sa.update(MENU)
            .where(MENU.c.route_path == route, MENU.c.parent_id == src)
            .values(parent_id=dst, sequence=sequences[route] if sequences else (i + 2) * 10)
        )


def upgrade() -> None:
    partners = _parent_of("/network")
    _move("/network", "/settings", dict(PAGES))
    if partners is not None:
        op.get_bind().execute(
            sa.update(MENU)
            .where(MENU.c.id == partners, MENU.c.hint == OLD_HINT)
            .values(hint=NEW_HINT)
        )


def downgrade() -> None:
    partners = _parent_of("/network")
    _move("/settings", "/network", None)
    if partners is not None:
        op.get_bind().execute(
            sa.update(MENU)
            .where(MENU.c.id == partners, MENU.c.hint == NEW_HINT)
            .values(hint=OLD_HINT)
        )
