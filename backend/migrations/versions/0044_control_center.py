"""control center: a new module shell (Generate QR codes, Quick Fix, Set Reminders)

The Control Center module (key "control") is new, with three parts that can be switched off on
their own: Generate QR codes, Quick Fix and Set Reminders. Nothing is built behind them yet: the
pages open the "on its way" screen. A Control Center section is added to the menu after Customer
Service (else Marketing, else Reports, else at the end). The platform gets the module at start-up;
partners and resellers get it when it is switched on for them.

Revision ID: 0044
Revises: 0043
Create Date: 2026-12-05 09:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0044"
down_revision: str | None = "0043"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

GROUP = ("Control Center", "gauge", "Everyday tools: QR codes, quick fixes, reminders and more")
PAGES = (
    (
        "Generate QR codes",
        "/control/qr-codes",
        "qr-code",
        "Make QR codes, e.g. for eSIM installs and shop links",
        "control.qr",
    ),
    (
        "Quick Fix",
        "/control/quick-fix",
        "wrench",
        "One-click fixes for common problems",
        "control.fix",
    ),
    (
        "Set Reminders",
        "/control/reminders",
        "bell",
        "Reminders for yourself and your team",
        "control.reminders",
    ),
)


def upgrade() -> None:
    _menu_up()


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(
            sa.column(n)
            for n in (
                "id", "parent_id", "label", "route_path", "icon", "hint", "permission",
                "sequence", "is_active", "is_system", "created_at", "updated_at",
            )
        ),
    )  # fmt: skip
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGES[0][1])).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    after = None
    for label in ("Customer Service", "Marketing", "Reports"):
        after = conn.execute(
            sa.select(menu.c.sequence).where(
                menu.c.parent_id.is_(None), menu.c.label == label, menu.c.route_path.is_(None)
            )
        ).first()
        if after is not None:
            break
    if after is None:
        tops = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id.is_(None))
        ).scalar()
        seq = (tops or 0) + 1
    else:
        seq = after.sequence + 1
        conn.execute(
            menu.update()
            .where(menu.c.parent_id.is_(None), menu.c.sequence >= seq)
            .values(sequence=menu.c.sequence + 1)
        )
    group_id = uuid.uuid4().bytes
    base = {"is_active": True, "is_system": True, "created_at": now, "updated_at": now}
    rows = [
        {
            "id": group_id, "parent_id": None, "label": GROUP[0], "route_path": None,
            "icon": GROUP[1], "hint": GROUP[2], "permission": None, "sequence": seq, **base,
        }
    ]  # fmt: skip
    for i, (label, route, icon, hint, perm) in enumerate(PAGES, start=1):
        rows.append(
            {
                "id": uuid.uuid4().bytes, "parent_id": group_id, "label": label,
                "route_path": route, "icon": icon, "hint": hint, "permission": perm,
                "sequence": i, **base,
            }
        )  # fmt: skip
    op.bulk_insert(menu, rows)


def downgrade() -> None:
    for _, route, *_ in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    op.execute(
        "DELETE FROM menu_items WHERE label = 'Control Center' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
