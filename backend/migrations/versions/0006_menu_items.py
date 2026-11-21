"""menu stored in the database

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-21 20:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The menu the app shipped with until now: (label, route, icon, hint, permission, pages).
SEED: list[tuple[str, str | None, str, str, str | None, list[tuple[str, str, str, str, str | None]]]] = [
    ("Dashboard", "/", "layout-dashboard", "Overview of your platform", None, []),
    ("Partners", None, "network", "Your partner network and who can sign in", None, [
        ("Partner network", "/network", "network", "Partners, sub-partners and resellers", "tenants.view"),
        ("Users", "/users", "users", "People who can sign in", "users.view"),
        ("Roles", "/roles", "shield-check", "What each role is allowed to do", "roles.manage"),
    ]),
    ("Developers", None, "code", "API keys and the audit trail", None, [
        ("API access", "/api-keys", "key-round", "Keys for the Partner API", "api.credentials.view"),
        ("Audit log", "/audit", "scroll-text", "Who changed what, and when", "audit.view"),
    ]),
    ("Settings", None, "settings", "How the platform looks, sends email and keeps data", None, [
        ("All settings", "/settings", "layout-grid", "Every setting in one place", None),
        ("Appearance", "/settings/appearance", "palette", "Theme, fonts and sign-in layout", "branding.view"),
        ("Branding", "/settings/branding", "brush", "Name, logo, colours and domain", "branding.view"),
        ("Email", "/settings/mail", "mail", "Mail server, email design and messages", "mail.manage"),
        ("Security", "/settings/security", "lock", "Two-factor sign-in", "platform.settings.manage"),
        ("Database server", "/settings/database", "database", "Where the platform keeps its data", "platform.settings.manage"),
        ("Menu", "/settings/menu", "list-tree", "Modules, pages and their order in this menu", "platform.settings.manage"),
    ]),
]  # fmt: skip


def upgrade() -> None:
    table = op.create_table(
        "menu_items",
        sa.Column("id", sa.BINARY(16), nullable=False),
        sa.Column("parent_id", sa.BINARY(16), nullable=True),
        sa.Column("label", sa.String(length=80), nullable=False),
        sa.Column("route_path", sa.String(length=255), nullable=True),
        sa.Column("icon", sa.String(length=40), nullable=True),
        sa.Column("hint", sa.String(length=150), nullable=True),
        sa.Column("permission", sa.String(length=100), nullable=True),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("is_system", sa.Boolean(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(["parent_id"], ["menu_items.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_menu_items_parent_id", "menu_items", ["parent_id"])

    now = datetime.now(UTC).replace(tzinfo=None)
    rows: list[dict[str, object]] = []

    def row(parent: bytes | None, seq: int, label: str, route: str | None, icon: str,
            hint: str, perm: str | None) -> bytes:  # fmt: skip
        rid = uuid.uuid4().bytes
        rows.append({
            "id": rid, "parent_id": parent, "label": label, "route_path": route, "icon": icon,
            "hint": hint, "permission": perm, "sequence": seq, "is_active": True,
            "is_system": True, "created_at": now, "updated_at": now,
        })  # fmt: skip
        return rid

    for i, (label, route, icon, hint, perm, pages) in enumerate(SEED):
        mid = row(None, (i + 1) * 10, label, route, icon, hint, perm)
        for j, (plabel, proute, picon, phint, pperm) in enumerate(pages):
            row(mid, (j + 1) * 10, plabel, proute, picon, phint, pperm)
    op.bulk_insert(table, rows)


def downgrade() -> None:
    op.drop_index("ix_menu_items_parent_id", table_name="menu_items")
    op.drop_table("menu_items")
