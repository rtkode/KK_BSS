"""Settings > Social accounts

- branding.social_links: the account's own Facebook, Instagram, LinkedIn and YouTube pages.
- Menu: "Social accounts" (/settings/social) at the end of the group holding Branding.

Revision ID: 0110
Revises: 0109
Create Date: 2026-12-30 13:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0110"
down_revision: str | None = "0109"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("Social accounts", "/settings/social", "globe",
        "Your Facebook, Instagram, LinkedIn and YouTube pages", "branding.view")  # fmt: skip
ANCHOR = "/settings/branding"


def upgrade() -> None:
    conn = op.get_bind()
    if "social_links" not in {c["name"] for c in sa.inspect(conn).get_columns("branding")}:
        op.add_column("branding", sa.Column("social_links", sa.JSON(), nullable=True))
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    group = conn.execute(sa.select(menu.c.parent_id).where(menu.c.route_path == ANCHOR)).scalar()
    if group is None:
        return  # the pages were moved by hand
    last = conn.execute(
        sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id == group)
    ).scalar()
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": group, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": (last or 0) + 1,
        "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_column("branding", "social_links")
