"""My rate card: a partner's own rate card in its menu

The card the account above built for a partner (its supplier's rates plus the parent's margins)
had no page the partner itself could open. The page /my-rate-card shows the prices the account
pays, view only (GET /partners/me/rate-card). Menu only: added next to Partner network, visible
with tenants.view; the platform never sees it (it has no account above, see menu_router).

Revision ID: 0064
Revises: 0063
Create Date: 2026-12-11 18:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0064"
down_revision: str | None = "0063"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("My rate card", "/my-rate-card", "receipt",
        "The prices you pay for data, SMS and voice", "tenants.view")  # fmt: skip
ANCHOR = "/network"


def upgrade() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    after = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == ANCHOR)
    ).first()
    if after is None or after.parent_id is None:
        return  # Partner network was moved by hand: leave the menu alone
    op.execute(menu.update().where(menu.c.parent_id == after.parent_id,
                                   menu.c.sequence > after.sequence)
               .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": after.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
