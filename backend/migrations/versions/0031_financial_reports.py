"""financial reports: costs frozen on each shop order, and the Reports menu

Each order keeps how its money split between the accounts it passed through (platform, partner,
sub-partner ... the selling shop), so reports never change when rate cards do. The Reports and
analytics module is switched on for accounts that already sell (storefront or payments on).

Revision ID: 0031
Revises: 0030
Create Date: 2026-11-28 12:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0031"
down_revision: str | None = "0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
GROUP = ("Reports", "bar-chart-3", "Sales, profit and loss and partner figures")
PAGE = ("Financial reports", "/reports", "line-chart",
        "Sales, profit and loss, products and partners", "reports.view")  # fmt: skip


def upgrade() -> None:
    op.add_column("store_orders", sa.Column("supplier_id", sa.String(length=36), nullable=True))
    op.add_column("store_orders", sa.Column("costed_at", DT, nullable=True))
    op.add_column("store_orders", sa.Column("cost_estimated", sa.Boolean(), nullable=False,
                                            server_default=sa.false()))  # fmt: skip
    op.add_column("store_orders", sa.Column("cost_problem", sa.String(length=300), nullable=True))
    op.create_index(op.f("ix_store_orders_supplier_id"), "store_orders", ["supplier_id"])
    op.create_index(op.f("ix_store_orders_paid_at"), "store_orders", ["paid_at"])
    op.create_table(
        "store_order_shares",
        sa.Column("order_id", sa.String(length=36), nullable=False),
        sa.Column("level", sa.Integer(), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("is_seller", sa.Boolean(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("revenue", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("cost", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("cost_source", sa.String(length=12), nullable=True),
        sa.ForeignKeyConstraint(["order_id"], ["store_orders.id"],
                                name=op.f("fk_store_order_shares_order_id_store_orders"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_store_order_shares_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("order_id", "level", name=op.f("pk_store_order_shares")),
    )  # fmt: skip
    op.create_index(op.f("ix_store_order_shares_tenant_id"), "store_order_shares", ["tenant_id"])
    _modules_up()
    _menu_up()


def _modules_up() -> None:
    """Accounts that sell get the reports module (they can switch it off like any other)."""
    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM modules WHERE `key` = 'reporting'")).first() is None:
        return  # a fresh database: modules are synced at startup, nothing sells yet
    sellers = [r[0] for r in conn.execute(sa.text(
        "SELECT DISTINCT tm.tenant_id FROM tenant_modules tm JOIN tenants t ON t.id = tm.tenant_id"
        " WHERE tm.enabled = 1 AND tm.module_key IN ('storefront', 'billing')"
        " AND t.type <> 'platform'"
    ))]  # fmt: skip
    for tid in sellers:
        found = conn.execute(sa.text(
            "SELECT 1 FROM tenant_modules WHERE tenant_id = :t AND module_key = 'reporting'"
        ), {"t": tid}).first()  # fmt: skip
        if found:
            conn.execute(
                sa.text(
                    "UPDATE tenant_modules SET enabled = 1, access = 'full' "
                    "WHERE tenant_id = :t AND module_key = 'reporting'"
                ),
                {"t": tid},
            )
        else:
            conn.execute(sa.text("INSERT INTO tenant_modules (tenant_id, module_key, enabled, access)"
                                 " VALUES (:t, 'reporting', 1, 'full')"), {"t": tid})  # fmt: skip


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGE[1])).first():
        return
    now = datetime.now(UTC).replace(tzinfo=None)
    partners = conn.execute(sa.select(menu.c.sequence).where(
        menu.c.parent_id.is_(None), menu.c.label == "Partners", menu.c.route_path.is_(None)
    )).first()  # fmt: skip
    if partners is None:
        tops = conn.execute(sa.select(sa.func.max(menu.c.sequence)).where(
            menu.c.parent_id.is_(None))).scalar()  # fmt: skip
        seq = (tops or 0) + 1
    else:
        seq = partners.sequence + 1
        conn.execute(menu.update().where(menu.c.parent_id.is_(None), menu.c.sequence >= seq)
                     .values(sequence=menu.c.sequence + 1))  # fmt: skip
    group_id = uuid.uuid4().bytes
    op.bulk_insert(menu, [
        {"id": group_id, "parent_id": None, "label": GROUP[0], "route_path": None,
         "icon": GROUP[1], "hint": GROUP[2], "permission": None, "sequence": seq,
         "is_active": True, "is_system": True, "created_at": now, "updated_at": now},
        {"id": uuid.uuid4().bytes, "parent_id": group_id, "label": PAGE[0], "route_path": PAGE[1],
         "icon": PAGE[2], "hint": PAGE[3], "permission": PAGE[4], "sequence": 1,
         "is_active": True, "is_system": True, "created_at": now, "updated_at": now},
    ])  # fmt: skip


def downgrade() -> None:
    op.execute("DELETE FROM menu_items WHERE route_path = '/reports'")
    op.execute("DELETE FROM menu_items WHERE label = 'Reports' AND route_path IS NULL "
               "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
               "menu_items) x WHERE x.parent_id = menu_items.id)")  # fmt: skip
    op.drop_table("store_order_shares")
    op.drop_index(op.f("ix_store_orders_paid_at"), table_name="store_orders")
    op.drop_index(op.f("ix_store_orders_supplier_id"), table_name="store_orders")
    for col in ("cost_problem", "cost_estimated", "costed_at", "supplier_id"):
        op.drop_column("store_orders", col)
