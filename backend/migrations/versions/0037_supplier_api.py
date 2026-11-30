"""supplier APIs: an integration per connection, its settings, sFTP keys, and a call log

- supplier_connections.adapter: which integration speaks this API ("roamability", ...).
- supplier_connections.settings: the integration's settings that are not secret (reseller id,
  default zone, entity id...).
- supplier_connections.private_key_enc / _hint: an sFTP private key, encrypted.
- supplier_api_calls: every call made to a supplier, masked (API console and the platform).
- Menu: "API console" next to Suppliers.

Revision ID: 0037
Revises: 0036
Create Date: 2026-11-30 09:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0037"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = (
    "API console",
    "/suppliers/api-console",
    "plug",
    "Try each supplier's API: connection checks and operations",
    "suppliers.api",
)


def upgrade() -> None:
    op.add_column("supplier_connections", sa.Column("adapter", sa.String(40), nullable=True))
    op.add_column("supplier_connections", sa.Column("settings", sa.JSON(), nullable=True))
    op.execute("UPDATE supplier_connections SET settings = JSON_OBJECT()")
    op.alter_column("supplier_connections", "settings", existing_type=sa.JSON(), nullable=False)
    op.add_column("supplier_connections", sa.Column("private_key_enc", sa.Text(), nullable=True))
    op.add_column(
        "supplier_connections", sa.Column("private_key_hint", sa.String(8), nullable=True)
    )

    op.create_table(
        "supplier_api_calls",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("connection_id", sa.String(length=36), nullable=True),
        sa.Column("connection_name", sa.String(length=80), nullable=True),
        sa.Column("adapter", sa.String(length=40), nullable=True),
        sa.Column("operation", sa.String(length=60), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("changes_service", sa.Boolean(), nullable=False),
        sa.Column("params", sa.JSON(), nullable=False),
        sa.Column("ok", sa.Boolean(), nullable=False),
        sa.Column("http_status", sa.Integer(), nullable=True),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("message", sa.String(length=500), nullable=True),
        sa.Column("exchanges", sa.JSON(), nullable=False),
        sa.Column("actor_email", sa.String(length=254), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_api_calls_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_api_calls")),
    )
    for col in ("supplier_id", "connection_id", "operation", "created_at"):
        op.create_index(
            op.f(f"ix_supplier_api_calls_{col}"), "supplier_api_calls", [col], unique=False
        )
    _menu_up()


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    suppliers = conn.execute(
        sa.select(menu.c.parent_id).where(menu.c.route_path == "/suppliers")
    ).first()
    if suppliers is None or suppliers.parent_id is None:
        return  # the Suppliers page was moved or removed by hand: leave the menu alone
    last = conn.execute(
        sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id == suppliers.parent_id)
    ).scalar()
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": suppliers.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": (last or 0) + 10, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("supplier_api_calls")
    op.drop_column("supplier_connections", "private_key_hint")
    op.drop_column("supplier_connections", "private_key_enc")
    op.drop_column("supplier_connections", "settings")
    op.drop_column("supplier_connections", "adapter")
