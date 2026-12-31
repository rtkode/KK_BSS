"""Customers > Engagement: the automatic emails an account sends its customers

- engagement_settings, engagement_messages, engagement_usage (see models/engagement.py).
- Menu: "Engagement" (/engagement) right after Customers.

0108 belongs to the social accounts pull request (#43). If that merges first, set down_revision
to "0108" here.

Revision ID: 0109
Revises: 0107
Create Date: 2026-12-31 09:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0109"
down_revision: str | None = "0107"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
PAGE = ("Engagement", "/engagement", "heart",
        "Automatic emails that welcome, guide and win back your customers", "customers.view")  # fmt: skip
ANCHOR = "/customers"


def upgrade() -> None:
    op.create_table(
        "engagement_settings",
        sa.Column("tenant_id", sa.BINARY(16),
                  sa.ForeignKey("tenants.id", name="fk_engagement_settings_tenant_id_tenants",
                                ondelete="CASCADE"), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("active_since", DT, nullable=False),
        sa.Column("journeys", sa.JSON(), nullable=False),
        sa.Column("hour_from", sa.Integer(), nullable=False),
        sa.Column("hour_to", sa.Integer(), nullable=False),
        sa.Column("timezone", sa.String(64), nullable=False),
        sa.Column("cap_days", sa.Integer(), nullable=False),
        sa.Column("review_url", sa.String(500), nullable=True),
        sa.Column("updated_by", sa.String(254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
    )  # fmt: skip
    op.create_table(
        "engagement_messages",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.BINARY(16),
                  sa.ForeignKey("tenants.id", name="fk_engagement_messages_tenant_id_tenants",
                                ondelete="CASCADE"), nullable=False),
        sa.Column("customer_id", sa.String(36),
                  sa.ForeignKey("customers.id", name="fk_engagement_messages_customer_id_customers",
                                ondelete="SET NULL"), nullable=True),
        sa.Column("service_id", sa.String(36),
                  sa.ForeignKey("customer_services.id",
                                name="fk_engagement_messages_service_id_customer_services",
                                ondelete="SET NULL"), nullable=True),
        sa.Column("order_id", sa.String(36), nullable=True),
        sa.Column("email", sa.String(254), nullable=False),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("journey", sa.String(30), nullable=False),
        sa.Column("step", sa.Integer(), nullable=True),
        sa.Column("marketing", sa.Boolean(), nullable=False),
        sa.Column("dedupe_key", sa.String(120), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("error", sa.String(500), nullable=True),
        sa.Column("token", sa.String(43), nullable=False),
        sa.Column("link", sa.String(1000), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("next_try_at", DT, nullable=True),
        sa.Column("sent_at", DT, nullable=True),
        sa.Column("opened_at", DT, nullable=True),
        sa.Column("clicked_at", DT, nullable=True),
        sa.Column("unsubscribed_at", DT, nullable=True),
        sa.UniqueConstraint("tenant_id", "dedupe_key", name="uq_engagement_messages_dedupe"),
        sa.UniqueConstraint("token", name="uq_engagement_messages_token"),
    )  # fmt: skip
    for name, cols in (
        ("ix_engagement_messages_status", ["status", "created_at"]),
        ("ix_engagement_messages_list", ["tenant_id", "created_at"]),
        ("ix_engagement_messages_email", ["tenant_id", "email", "sent_at"]),
        ("ix_engagement_messages_customer_id", ["customer_id"]),
        ("ix_engagement_messages_service_id", ["service_id"]),
    ):
        op.create_index(name, "engagement_messages", cols)
    op.create_table(
        "engagement_usage",
        sa.Column("service_id", sa.String(36),
                  sa.ForeignKey("customer_services.id",
                                name="fk_engagement_usage_service_id_customer_services",
                                ondelete="CASCADE"), primary_key=True),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("first_used_at", DT, nullable=False),
        sa.Column("last_used_at", DT, nullable=False),
        sa.Column("data_bytes", sa.BigInteger(), nullable=False),
        sa.Column("countries", sa.JSON(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
    )  # fmt: skip
    op.create_index("ix_engagement_usage_tenant_id", "engagement_usage", ["tenant_id"])
    op.create_index("ix_engagement_usage_updated_at", "engagement_usage", ["updated_at"])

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
    at = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == ANCHOR)
    ).first()
    if at is None or at.parent_id is None:
        return  # no menu yet, or the pages were moved by hand
    op.execute(menu.update()
               .where(menu.c.parent_id == at.parent_id, menu.c.sequence > at.sequence)
               .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": at.parent_id, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": at.sequence + 1,
        "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    for t in ("engagement_usage", "engagement_messages", "engagement_settings"):
        op.drop_table(t)
