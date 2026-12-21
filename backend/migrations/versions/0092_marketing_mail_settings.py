"""Marketing > Mail settings: marketing's own sending server, sender and brand

- marketing_mail_settings: per account, an optional sending server for campaigns, the From name
  and Reply-To, and the brand campaign emails carry (name, light and dark logos, support email,
  postal address, website). Anything left empty comes from Settings > Email and Branding.
- Menu: "Mail settings" (/campaigns/mail-settings) at the end of the Marketing group.

Revision ID: 0092
Revises: 0091
Create Date: 2026-12-21 08:40:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0092"
down_revision: str | None = "0091"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
PAGE = ("Mail settings", "/campaigns/mail-settings", "mail",
        "Marketing's own sending server, sender, logos and footer details", "campaigns.view")  # fmt: skip
ANCHOR = "/campaigns/templates"


def upgrade() -> None:
    conn = op.get_bind()
    if "marketing_mail_settings" not in set(sa.inspect(conn).get_table_names()):
        op.create_table(
            "marketing_mail_settings",
            sa.Column(
                "tenant_id",
                sa.BINARY(16),
                sa.ForeignKey(
                    "tenants.id",
                    name="fk_marketing_mail_settings_tenant_id_tenants",
                    ondelete="CASCADE",
                ),
                primary_key=True,
            ),
            sa.Column("server_on", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("provider", sa.String(20), nullable=False, server_default="smtp"),
            sa.Column("host", sa.String(253), nullable=True),
            sa.Column("port", sa.Integer(), nullable=True),
            sa.Column("security", sa.String(10), nullable=True),
            sa.Column("username", sa.String(254), nullable=True),
            sa.Column("password_enc", sa.Text(), nullable=True),
            sa.Column("from_email", sa.String(254), nullable=True),
            sa.Column("last_test_at", DT, nullable=True),
            sa.Column("last_test_ok", sa.Boolean(), nullable=True),
            sa.Column("last_error", sa.String(500), nullable=True),
            sa.Column("from_name", sa.String(100), nullable=True),
            sa.Column("reply_to", sa.String(254), nullable=True),
            sa.Column("brand_name", sa.String(100), nullable=True),
            sa.Column("logo_file", sa.String(80), nullable=True),
            sa.Column("logo_dark_file", sa.String(80), nullable=True),
            sa.Column("support_email", sa.String(254), nullable=True),
            sa.Column("address", sa.String(300), nullable=True),
            sa.Column("website", sa.String(300), nullable=True),
            sa.Column("updated_by", sa.BINARY(16), nullable=True),
            sa.Column("created_at", DT, nullable=False),
            sa.Column("updated_at", DT, nullable=False),
        )
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    group = conn.execute(sa.select(menu.c.parent_id).where(menu.c.route_path == ANCHOR)).scalar()
    if group is None:
        return  # no menu yet (a new install builds it) or the pages were moved by hand
    last = conn.execute(
        sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id == group)
    ).scalar()
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": group, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": (last or 0) + 1,
        "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("marketing_mail_settings")
