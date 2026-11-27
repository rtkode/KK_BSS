"""storefronts: template library (versions) and one customer shop per account

Revision ID: 0028
Revises: 0027
Create Date: 2026-11-27 14:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
PAGE = ("Storefronts", "/storefronts", "store", "Customer shops built from templates",
        "storefront.view")  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "storefront_templates",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("key", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_storefront_templates")),
        sa.UniqueConstraint("key", name=op.f("uq_storefront_templates_key")),
    )
    op.create_table(
        "storefront_template_versions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("template_id", sa.String(length=36), nullable=False),
        sa.Column("version", sa.String(length=20), nullable=False),
        sa.Column("manifest", sa.JSON(), nullable=False),
        sa.Column("files", sa.Integer(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["template_id"], ["storefront_templates.id"],
                                name=op.f("fk_storefront_template_versions_template_id_storefront_templates"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_storefront_template_versions")),
    )  # fmt: skip
    op.create_index(op.f("ix_storefront_template_versions_template_id"),
                    "storefront_template_versions", ["template_id"])  # fmt: skip
    op.create_table(
        "storefronts",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("template_id", sa.String(length=36), nullable=True),
        sa.Column("version_id", sa.String(length=36), nullable=True),
        sa.Column("display_name", sa.String(length=100), nullable=True),
        sa.Column("settings", sa.JSON(), nullable=False),
        sa.Column("domain", sa.String(length=253), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("opened_at", DT, nullable=True),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_storefronts_tenant_id_tenants"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["template_id"], ["storefront_templates.id"],
                                name=op.f("fk_storefronts_template_id_storefront_templates"),
                                ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["version_id"], ["storefront_template_versions.id"],
                                name=op.f("fk_storefronts_version_id_storefront_template_versions"),
                                ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_storefronts")),
        sa.UniqueConstraint("domain", name=op.f("uq_storefronts_domain")),
    )  # fmt: skip
    _menu_up()


def _menu_up() -> None:
    """Storefronts goes under Partners, after Promotions (else Catalogues, else Partner network)."""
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
    after = None
    for anchor in ("/promotions", "/catalogues", "/network"):
        after = conn.execute(
            sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == anchor)
        ).first()
        if after is not None and after.parent_id is not None:
            break
    if after is None or after.parent_id is None:
        return  # all were moved to the top or removed by hand: leave the menu alone
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": after.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("storefronts")
    op.drop_table("storefront_template_versions")
    op.drop_table("storefront_templates")
