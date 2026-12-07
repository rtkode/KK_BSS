"""storefront builder: a shop's drag-and-drop layout, its draft, pictures and published history

`storefronts.layout` is the published builder layout customers see, `layout_draft` the one the
partner is working on, `layout_assets` the pictures uploaded in the builder. `storefront_layouts`
keeps the published layouts so a partner can go back to one.

Revision ID: 0049
Revises: 0048
Create Date: 2026-12-07 16:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)


def upgrade() -> None:
    op.add_column("storefronts", sa.Column("layout", sa.JSON(), nullable=True))
    op.add_column("storefronts", sa.Column("layout_draft", sa.JSON(), nullable=True))
    op.add_column("storefronts", sa.Column("layout_assets", sa.JSON(), nullable=True))
    op.execute("UPDATE storefronts SET layout_assets = JSON_ARRAY()")
    op.alter_column("storefronts", "layout_assets", existing_type=sa.JSON(), nullable=False)
    op.add_column("storefronts", sa.Column("layout_published_at", DT, nullable=True))
    op.add_column(
        "storefronts", sa.Column("layout_published_by", sa.String(length=254), nullable=True)
    )
    op.create_table(
        "storefront_layouts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("layout", sa.JSON(), nullable=False),
        sa.Column("note", sa.String(length=200), nullable=True),
        sa.Column("blocks", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["storefronts.tenant_id"],
            name=op.f("fk_storefront_layouts_tenant_id_storefronts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_storefront_layouts")),
    )
    op.create_index(op.f("ix_storefront_layouts_tenant_id"), "storefront_layouts", ["tenant_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_storefront_layouts_tenant_id"), table_name="storefront_layouts")
    op.drop_table("storefront_layouts")
    for col in ("layout_published_by", "layout_published_at", "layout_assets", "layout_draft",
                "layout"):  # fmt: skip
        op.drop_column("storefronts", col)
