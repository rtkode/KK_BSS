"""catalogue custom groups, plans switched off per area, default supplier per country

Custom catalogues (`partner_catalogues.kind` "custom") and plans switched off in one country or
region (`area_prices[key]["off"]`) live in existing JSON columns. `catalogue_country_defaults`
keeps, per account and country, the supplier the shop shows when two suppliers sell it.
An All plans page (every plan of every catalogue, to change, switch off or pick the default
supplier) is added to the menu right after Catalogues.

Revision ID: 0053
Revises: 0052
Create Date: 2026-12-08 13:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0053"
down_revision: str | None = "0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("All plans", "/catalogues/plans", "layers",
        "Every plan of every catalogue: prices, on or off, default supplier", "catalogue.view")  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "catalogue_country_defaults",
        sa.Column("tenant_id", sa.BINARY(16), sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("country_iso2", sa.String(2), primary_key=True),
        sa.Column("supplier_id", sa.String(36), nullable=False, server_default=""),
    )  # fmt: skip
    _menu_up()


def _menu_up() -> None:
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
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == "/catalogues")
    ).first()
    if after is None or after.parent_id is None:
        return  # Catalogues was moved to the top or removed by hand: leave the menu alone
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
    op.drop_table("catalogue_country_defaults")
