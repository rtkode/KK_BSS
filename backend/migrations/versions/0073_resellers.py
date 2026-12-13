"""Resellers: their own rules, commission, and a Resellers page next to Partners

A reseller only helps the account above sell its SIM stock, on commission: no catalogues, rate
cards, shop, payments or billing of its own, and only resellers below it (app/services/
resellers.py). This migration
  * adds tenant_profiles.commission_type (percent | fixed) and commission_amount (fixed amount
    per activation; percent keeps using commission_pct),
  * renames the "Partner network" menu row to "Partners" and adds "Resellers" (/resellers) after it,
  * brings existing resellers in line: modules outside the reseller set switched off (and
    catalogue/audit/reporting down to view), their catalogues on sale taken off sale and their
    shops closed. Plans already sold keep working.

Revision ID: 0073
Revises: 0072
Create Date: 2026-12-13 07:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0073"
down_revision: str | None = "0072"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("Resellers", "/resellers", "handshake",
        "Resellers who sell your SIM stock on commission", "tenants.view")  # fmt: skip
ANCHOR = "/network"
# Same as app.services.resellers.RESELLER_MODULES (copied: migrations don't import app code).
RESELLER_MODULES = {"audit": "view", "tenants": "full", "iam": "full", "inventory": "full",
                    "catalogue": "view", "reporting": "view"}  # fmt: skip


def upgrade() -> None:
    op.add_column("tenant_profiles", sa.Column("commission_type", sa.String(10), nullable=True))
    op.add_column("tenant_profiles",
                  sa.Column("commission_amount", sa.Numeric(12, 4), nullable=True))  # fmt: skip
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    op.execute(menu.update().where(menu.c.route_path == ANCHOR, menu.c.label == "Partner network")
               .values(label="Partners", hint="Partners and sub-partners below you"))  # fmt: skip
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is None:
        after = conn.execute(
            sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == ANCHOR)
        ).first()
        if after is not None and after.parent_id is not None:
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

    # Existing resellers.
    resellers = "SELECT id FROM tenants WHERE type = 'reseller'"
    keep = ", ".join(f"'{k}'" for k in RESELLER_MODULES)
    op.execute(f"UPDATE tenant_modules SET enabled = 0 WHERE tenant_id IN ({resellers})"  # noqa: S608
               f" AND module_key NOT IN ({keep})")  # fmt: skip
    views = ", ".join(f"'{k}'" for k, v in RESELLER_MODULES.items() if v == "view")
    op.execute(f"UPDATE tenant_modules SET access = 'view' WHERE tenant_id IN ({resellers})"  # noqa: S608
               f" AND module_key IN ({views})")  # fmt: skip
    op.execute(f"UPDATE partner_catalogues SET status = 'inactive' WHERE status = 'active'"  # noqa: S608
               f" AND tenant_id IN ({resellers})")  # fmt: skip
    op.execute(f"UPDATE storefronts SET enabled = 0 WHERE tenant_id IN ({resellers})")  # noqa: S608


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.execute("UPDATE menu_items SET label = 'Partner network',"
               " hint = 'Partners, sub-partners and resellers' WHERE route_path = '/network'"
               " AND label = 'Partners'")  # fmt: skip
    op.drop_column("tenant_profiles", "commission_amount")
    op.drop_column("tenant_profiles", "commission_type")
