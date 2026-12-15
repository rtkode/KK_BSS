"""Financials > Current revenue: this month's usage revenue, cost and profit

Menu only. The page /accounts/current-revenue (GET /billing/current-revenue) shows, for the
signed-in account, what the accounts below owe it this month for their CDR usage, what that usage
costs it at the rates from above, and the profit, in total and per partner. It goes first in the
menu group named "Financials" when there is one, else in the group holding Invoices (Accounts).

Revision ID: 0083
Revises: 0082
Create Date: 2026-12-15 16:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0083"
down_revision: str | None = "0082"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("Current revenue", "/accounts/current-revenue", "trending-up",
        "This month's usage revenue, cost and profit, per partner", "accounts.view")  # fmt: skip
ANCHORS = ("/accounts/invoices", "/accounts/transactions")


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
    group = conn.execute(
        sa.select(menu.c.id).where(menu.c.parent_id.is_(None), menu.c.route_path.is_(None),
                                   sa.func.lower(menu.c.label) == "financials")
    ).scalar()  # fmt: skip
    if group is None:
        for anchor in ANCHORS:
            group = conn.execute(
                sa.select(menu.c.parent_id).where(menu.c.route_path == anchor)
            ).scalar()
            if group is not None:
                break
    if group is None:
        return  # no menu yet (a new install builds it) or the pages were moved by hand
    op.execute(menu.update().where(menu.c.parent_id == group)
               .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": group, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": 1, "is_active": True,
        "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
