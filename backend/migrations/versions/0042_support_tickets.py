"""customer support tickets

Customer complaints and requests as tickets, in Customer Service (part "service.tickets"):
categories with time limits per account, the tickets and everything that happened on them, and
each account's support settings (who handles its tickets, assignment, escalation). Three pages
are added to the Customer Service menu: Tickets, Support reports and Support settings.

Revision ID: 0042
Revises: 0041
Create Date: 2026-12-03 16:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0042"
down_revision: str | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
# (label, route, icon, hint, permission, position in the Customer Service section)
PAGES = (
    ("Tickets", "/service/tickets", "ticket", "Customer complaints and requests to solve",
     "tickets.view", 2),
    ("Support reports", "/service/tickets/reports", "bar-chart-3",
     "Tickets, time limits and customer ratings", "tickets.manage", 98),
    ("Support settings", "/service/tickets/settings", "sliders-horizontal",
     "Categories, time limits, escalation and who handles tickets", "tickets.manage", 99),
)  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "support_categories",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("description", sa.String(length=300), nullable=True),
        sa.Column("subcategories", sa.JSON(), nullable=False),
        sa.Column("keywords", sa.JSON(), nullable=False),
        sa.Column("priority", sa.String(length=8), nullable=False),
        sa.Column("first_response_minutes", sa.Integer(), nullable=False),
        sa.Column("resolve_minutes", sa.Integer(), nullable=False),
        sa.Column("visible", sa.Boolean(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_support_categories_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_support_categories")),
    )
    op.create_index(
        op.f("ix_support_categories_tenant_id"), "support_categories", ["tenant_id"], unique=False
    )
    op.create_table(
        "support_settings",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("handled_by", sa.String(length=6), nullable=False),
        sa.Column("auto_assign", sa.String(length=12), nullable=False),
        sa.Column("last_assigned_id", sa.BINARY(length=16), nullable=True),
        sa.Column("escalate", sa.Boolean(), nullable=False),
        sa.Column("team_lead_id", sa.BINARY(length=16), nullable=True),
        sa.Column("escalate_up_level", sa.Integer(), nullable=False),
        sa.Column("escalation_minutes", sa.Integer(), nullable=False),
        sa.Column("auto_close_days", sa.Integer(), nullable=False),
        sa.Column("ask_rating", sa.Boolean(), nullable=False),
        sa.Column("email_customer", sa.Boolean(), nullable=False),
        sa.Column("chatbot_tickets", sa.Boolean(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["team_lead_id"],
            ["users.id"],
            name=op.f("fk_support_settings_team_lead_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_support_settings_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_support_settings")),
    )
    op.create_table(
        "support_tickets",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.String(length=16), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("handler_tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=True),
        sa.Column("customer_email", sa.String(length=254), nullable=False),
        sa.Column("customer_name", sa.String(length=120), nullable=True),
        sa.Column("customer_phone", sa.String(length=30), nullable=True),
        sa.Column("service_id", sa.String(length=36), nullable=True),
        sa.Column("order_id", sa.String(length=36), nullable=True),
        sa.Column("conversation_id", sa.String(length=36), nullable=True),
        sa.Column("category_id", sa.String(length=36), nullable=True),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("subcategory", sa.String(length=80), nullable=True),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("device", sa.String(length=80), nullable=True),
        sa.Column("priority", sa.String(length=8), nullable=False),
        sa.Column("status", sa.String(length=18), nullable=False),
        sa.Column("channel", sa.String(length=10), nullable=False),
        sa.Column("assignee_id", sa.BINARY(length=16), nullable=True),
        sa.Column("assignee_name", sa.String(length=200), nullable=True),
        sa.Column("escalation_level", sa.Integer(), nullable=False),
        sa.Column("escalated_at", DT, nullable=True),
        sa.Column("next_escalation_at", DT, nullable=True),
        sa.Column("first_response_due", DT, nullable=True),
        sa.Column("resolve_due", DT, nullable=True),
        sa.Column("first_response_at", DT, nullable=True),
        sa.Column("resolved_at", DT, nullable=True),
        sa.Column("closed_at", DT, nullable=True),
        sa.Column("breached", sa.Boolean(), nullable=False),
        sa.Column("paused_seconds", sa.Integer(), nullable=False),
        sa.Column("waiting_since", DT, nullable=True),
        sa.Column("rating", sa.Integer(), nullable=True),
        sa.Column("rating_comment", sa.String(length=1000), nullable=True),
        sa.Column("rated_at", DT, nullable=True),
        sa.Column("access_key", sa.String(length=40), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("resolution", sa.Text(), nullable=True),
        sa.Column("fix_key", sa.String(length=40), nullable=True),
        sa.Column("reopened", sa.Integer(), nullable=False),
        sa.Column("last_customer_at", DT, nullable=True),
        sa.Column("last_agent_at", DT, nullable=True),
        sa.Column("unread", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["assignee_id"],
            ["users.id"],
            name=op.f("fk_support_tickets_assignee_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["category_id"],
            ["support_categories.id"],
            name=op.f("fk_support_tickets_category_id_support_categories"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["service_conversations.id"],
            name=op.f("fk_support_tickets_conversation_id_service_conversations"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_support_tickets_customer_id_customers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["handler_tenant_id"],
            ["tenants.id"],
            name=op.f("fk_support_tickets_handler_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["store_orders.id"],
            name=op.f("fk_support_tickets_order_id_store_orders"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["service_id"],
            ["customer_services.id"],
            name=op.f("fk_support_tickets_service_id_customer_services"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_support_tickets_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_support_tickets")),
        sa.UniqueConstraint("number", name=op.f("uq_support_tickets_number")),
    )
    op.create_index(
        op.f("ix_support_tickets_assignee_id"), "support_tickets", ["assignee_id"], unique=False
    )
    op.create_index(
        op.f("ix_support_tickets_customer_email"),
        "support_tickets",
        ["customer_email"],
        unique=False,
    )
    op.create_index(
        op.f("ix_support_tickets_customer_id"), "support_tickets", ["customer_id"], unique=False
    )
    op.create_index(
        "ix_support_tickets_due", "support_tickets", ["status", "next_escalation_at"], unique=False
    )
    op.create_index(
        "ix_support_tickets_handler_status",
        "support_tickets",
        ["handler_tenant_id", "status"],
        unique=False,
    )
    op.create_index(
        op.f("ix_support_tickets_tenant_id"), "support_tickets", ["tenant_id"], unique=False
    )
    op.create_table(
        "support_ticket_events",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("ticket_id", sa.String(length=36), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("author", sa.String(length=200), nullable=True),
        sa.Column("public", sa.Boolean(), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["support_tickets.id"],
            name=op.f("fk_support_ticket_events_ticket_id_support_tickets"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_support_ticket_events")),
    )
    op.create_index(
        "ix_support_ticket_events_ticket",
        "support_ticket_events",
        ["ticket_id", "created_at"],
        unique=False,
    )
    _menu_up()


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(
            sa.column(n)
            for n in (
                "id", "parent_id", "label", "route_path", "icon", "hint", "permission",
                "sequence", "is_active", "is_system", "created_at", "updated_at",
            )
        ),
    )  # fmt: skip
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == "/service/tickets")).first():
        return
    group = conn.execute(
        sa.select(menu.c.id).where(
            menu.c.parent_id.is_(None),
            menu.c.label == "Customer Service",
            menu.c.route_path.is_(None),
        )
    ).first()
    if group is None:
        return  # no menu yet, or the section was removed: added by hand in Settings > Menu
    now = datetime.now(UTC).replace(tzinfo=None)
    conn.execute(
        menu.update()
        .where(menu.c.parent_id == group.id, menu.c.sequence >= 2)
        .values(sequence=menu.c.sequence + 1)
    )
    op.bulk_insert(
        menu,
        [
            {
                "id": uuid.uuid4().bytes,
                "parent_id": group.id,
                "label": label,
                "route_path": route,
                "icon": icon,
                "hint": hint,
                "permission": perm,
                "sequence": seq,
                "is_active": True,
                "is_system": True,
                "created_at": now,
                "updated_at": now,
            }
            for label, route, icon, hint, perm, seq in PAGES
        ],
    )


def downgrade() -> None:
    for _, route, *_ in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    # Dropping a table drops its indexes (MySQL won't drop one a foreign key still uses).
    for table in ("support_ticket_events", "support_tickets", "support_settings",
                  "support_categories"):  # fmt: skip
        op.drop_table(table)
