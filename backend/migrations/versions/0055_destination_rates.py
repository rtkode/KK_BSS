"""Destination rates page in Master data

Every country as a destination, with the suppliers that serve it and their rates in force
(GET /suppliers/rates/destinations). Menu only: the page is added to the Master data module
after Payment gateways (or Regions / Countries), visible with suppliers.view.

Numbered 0055 because 0054 is taken on another open branch (chatbot support questions). This
branch does not carry 0054, so it revises 0053; when the two meet, point down_revision at 0054.

Revision ID: 0055
Revises: 0053
Create Date: 2026-12-09 15:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0055"
down_revision: str | None = "0053"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("Destination rates", "/master-data/destination-rates", "plane",
        "Every country with the suppliers that serve it and their rates", "suppliers.view")  # fmt: skip
ANCHORS = ("/master-data/payment-gateways", "/master-data/regions", "/master-data/countries")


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
    after = None
    for anchor in ANCHORS:
        after = conn.execute(
            sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == anchor)
        ).first()
        if after is not None and after.parent_id is not None:
            break
        after = None
    if after is None:
        return  # Master data was taken apart by hand: leave the menu alone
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
