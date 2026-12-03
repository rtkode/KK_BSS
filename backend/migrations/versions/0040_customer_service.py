"""customer service: chatbots, knowledge base, automated answers, conversations, alerts

The Customer Service module (key "service") is new. Each account can run its own chatbots,
put on any web page with a script: they answer from the account's knowledge base, automated
answers, its live catalogue and (for signed-in customers) their own eSIMs and orders, with or
without AI (Claude), and hand over to a person. A monitoring agent raises alerts. Accounts that
have the Customers module get Customer Service switched on with the same access, and a Customer
Service section (Overview, Inbox, Chatbots, Knowledge base, Automated answers, Alerts, Settings)
is added to the menu after Marketing (or Reports).

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-03 08:40:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0040"
down_revision: str | None = "0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
GROUP = ("Customer Service", "life-buoy", "Chatbots, live chats with customers, and alerts")
PAGES = (
    (
        "Overview",
        "/service",
        "layout-dashboard",
        "How the chatbots are doing: chats, answers, ratings",
        "service.view",
    ),
    (
        "Inbox",
        "/service/inbox",
        "message-square",
        "Live and past chats; take over from the bot",
        "service.view",
    ),
    (
        "Chatbots",
        "/service/bots",
        "bot",
        "Set up each chatbot: behaviour, look, rules",
        "service.view",
    ),
    (
        "Knowledge base",
        "/service/knowledge",
        "book-open",
        "Articles the chatbots answer from",
        "service.view",
    ),
    (
        "Automated answers",
        "/service/answers",
        "zap",
        "Fixed replies to set questions and words",
        "service.view",
    ),
    (
        "Alerts",
        "/service/alerts",
        "bell",
        "Customer problems the monitoring agent found",
        "service.view",
    ),
    (
        "Chat settings",
        "/service/settings",
        "code",
        "Embed scripts and the AI connection",
        "service.view",
    ),
)


def upgrade() -> None:
    op.create_table(
        "service_ai_settings",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("api_key_enc", sa.Text(), nullable=True),
        sa.Column("key_hint", sa.String(length=8), nullable=True),
        sa.Column("model", sa.String(length=60), nullable=True),
        sa.Column("share_below", sa.Boolean(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_ai_settings_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_service_ai_settings")),
    )
    op.create_table(
        "service_bots",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("public_key", sa.String(length=40), nullable=False),
        sa.Column("identity_secret_enc", sa.Text(), nullable=True),
        sa.Column("default_language", sa.String(length=5), nullable=False),
        sa.Column("languages", sa.JSON(), nullable=False),
        sa.Column("allowed_domains", sa.JSON(), nullable=False),
        sa.Column("texts", sa.JSON(), nullable=False),
        sa.Column("appearance", sa.JSON(), nullable=False),
        sa.Column("behaviour", sa.JSON(), nullable=False),
        sa.Column("monitor", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_bots_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_bots")),
        sa.UniqueConstraint("public_key", name=op.f("uq_service_bots_public_key")),
    )
    op.create_index(op.f("ix_service_bots_tenant_id"), "service_bots", ["tenant_id"], unique=False)
    op.create_table(
        "service_answers",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("triggers", sa.JSON(), nullable=False),
        sa.Column("match", sa.String(length=10), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("language", sa.String(length=5), nullable=True),
        sa.Column("quick_replies", sa.JSON(), nullable=False),
        sa.Column("action", sa.String(length=10), nullable=False),
        sa.Column("link_url", sa.String(length=500), nullable=True),
        sa.Column("link_label", sa.String(length=80), nullable=True),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("hits", sa.Integer(), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_answers_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_answers_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_answers")),
    )
    op.create_index(op.f("ix_service_answers_bot_id"), "service_answers", ["bot_id"], unique=False)
    op.create_index(
        op.f("ix_service_answers_tenant_id"), "service_answers", ["tenant_id"], unique=False
    )
    op.create_table(
        "service_conversations",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("visitor_id", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=True),
        sa.Column("email", sa.String(length=254), nullable=True),
        sa.Column("customer_id", sa.String(length=36), nullable=True),
        sa.Column("verified_by", sa.String(length=10), nullable=True),
        sa.Column("language", sa.String(length=5), nullable=False),
        sa.Column("page_url", sa.String(length=1000), nullable=True),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("user_agent", sa.String(length=200), nullable=True),
        sa.Column("ip", sa.String(length=45), nullable=True),
        sa.Column("assigned_to", sa.String(length=254), nullable=True),
        sa.Column("handoff_at", DT, nullable=True),
        sa.Column("agent_joined_at", DT, nullable=True),
        sa.Column("last_message_at", DT, nullable=False),
        sa.Column("last_visitor_at", DT, nullable=True),
        sa.Column("closed_at", DT, nullable=True),
        sa.Column("messages_count", sa.Integer(), nullable=False),
        sa.Column("unanswered", sa.Integer(), nullable=False),
        sa.Column("sentiment", sa.Float(), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=True),
        sa.Column("rating_comment", sa.String(length=500), nullable=True),
        sa.Column("resolved_by_bot", sa.Boolean(), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("pending_email", sa.String(length=254), nullable=True),
        sa.Column("agent_unread", sa.Integer(), nullable=False),
        sa.Column("visitor_unread", sa.Integer(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_conversations_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_service_conversations_customer_id_customers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_conversations_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_conversations")),
    )
    op.create_index(
        "ix_service_conversations_bot_status",
        "service_conversations",
        ["bot_id", "status"],
        unique=False,
    )
    op.create_index(
        op.f("ix_service_conversations_customer_id"),
        "service_conversations",
        ["customer_id"],
        unique=False,
    )
    op.create_index(
        "ix_service_conversations_tenant_last",
        "service_conversations",
        ["tenant_id", "last_message_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_service_conversations_visitor_id"),
        "service_conversations",
        ["visitor_id"],
        unique=False,
    )
    op.create_table(
        "service_knowledge",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=True),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("category", sa.String(length=60), nullable=True),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("url", sa.String(length=500), nullable=True),
        sa.Column("language", sa.String(length=5), nullable=True),
        sa.Column("published", sa.Boolean(), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("uses", sa.Integer(), nullable=False),
        sa.Column("helpful", sa.Integer(), nullable=False),
        sa.Column("not_helpful", sa.Integer(), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_knowledge_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_knowledge_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_knowledge")),
    )
    op.create_index(
        op.f("ix_service_knowledge_bot_id"), "service_knowledge", ["bot_id"], unique=False
    )
    op.create_index(
        op.f("ix_service_knowledge_tenant_id"), "service_knowledge", ["tenant_id"], unique=False
    )
    op.create_table(
        "service_alerts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=True),
        sa.Column("conversation_id", sa.String(length=36), nullable=True),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("severity", sa.String(length=10), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("dedupe_key", sa.String(length=120), nullable=False),
        sa.Column("status", sa.String(length=12), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("first_seen_at", DT, nullable=False),
        sa.Column("last_seen_at", DT, nullable=False),
        sa.Column("handled_by", sa.String(length=254), nullable=True),
        sa.Column("handled_at", DT, nullable=True),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_alerts_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["service_conversations.id"],
            name=op.f("fk_service_alerts_conversation_id_service_conversations"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_alerts_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_alerts")),
    )
    op.create_index(op.f("ix_service_alerts_bot_id"), "service_alerts", ["bot_id"], unique=False)
    op.create_index(
        "ix_service_alerts_dedupe",
        "service_alerts",
        ["tenant_id", "dedupe_key", "status"],
        unique=False,
    )
    op.create_index(
        "ix_service_alerts_tenant_status",
        "service_alerts",
        ["tenant_id", "status", "last_seen_at"],
        unique=False,
    )
    op.create_table(
        "service_messages",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("conversation_id", sa.String(length=36), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("role", sa.String(length=8), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("meta", sa.JSON(), nullable=False),
        sa.Column("author", sa.String(length=120), nullable=True),
        sa.Column("sentiment", sa.Float(), nullable=True),
        sa.Column("feedback", sa.Integer(), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["service_conversations.id"],
            name=op.f("fk_service_messages_conversation_id_service_conversations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_messages")),
    )
    op.create_index(
        "ix_service_messages_conv_seq", "service_messages", ["conversation_id", "seq"], unique=False
    )
    _modules_up()
    _menu_up()


def _modules_up() -> None:
    """Accounts with Customers get Customer Service, with the same access."""
    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM modules WHERE `key` = 'service'")).first() is None:
        conn.execute(
            sa.text(
                "INSERT INTO modules (`key`, name, description, is_core, sort_order)"
                " VALUES ('service', 'Customer Service', 'Chatbots', 0, 145)"
            )
        )
    conn.execute(
        sa.text(
            "INSERT INTO tenant_modules (tenant_id, module_key, enabled, access)"
            " SELECT m.tenant_id, 'service', 1, m.access FROM tenant_modules m"
            " WHERE m.module_key = 'support' AND m.enabled = 1 AND NOT EXISTS ("
            "  SELECT 1 FROM tenant_modules x WHERE x.tenant_id = m.tenant_id"
            "  AND x.module_key = 'service')"
        )
    )


def _menu_up() -> None:
    """A Customer Service section right after Marketing (else Reports, else at the end)."""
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
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == "/service")).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    after = None
    for label in ("Marketing", "Reports"):
        after = conn.execute(
            sa.select(menu.c.sequence).where(
                menu.c.parent_id.is_(None), menu.c.label == label, menu.c.route_path.is_(None)
            )
        ).first()
        if after is not None:
            break
    if after is None:
        tops = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id.is_(None))
        ).scalar()
        seq = (tops or 0) + 1
    else:
        seq = after.sequence + 1
        conn.execute(
            menu.update()
            .where(menu.c.parent_id.is_(None), menu.c.sequence >= seq)
            .values(sequence=menu.c.sequence + 1)
        )
    group_id = uuid.uuid4().bytes
    base = {"is_active": True, "is_system": True, "created_at": now, "updated_at": now}
    rows = [
        {
            "id": group_id, "parent_id": None, "label": GROUP[0], "route_path": None,
            "icon": GROUP[1], "hint": GROUP[2], "permission": None, "sequence": seq, **base,
        }
    ]  # fmt: skip
    for i, (label, route, icon, hint, perm) in enumerate(PAGES, start=1):
        rows.append(
            {
                "id": uuid.uuid4().bytes, "parent_id": group_id, "label": label,
                "route_path": route, "icon": icon, "hint": hint, "permission": perm,
                "sequence": i, **base,
            }
        )  # fmt: skip
    op.bulk_insert(menu, rows)


def downgrade() -> None:
    for _, route, *_ in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    op.execute(
        "DELETE FROM menu_items WHERE label = 'Customer Service' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
    op.drop_index("ix_service_messages_conv_seq", table_name="service_messages")
    op.drop_table("service_messages")
    op.drop_index("ix_service_alerts_tenant_status", table_name="service_alerts")
    op.drop_index("ix_service_alerts_dedupe", table_name="service_alerts")
    op.drop_index(op.f("ix_service_alerts_bot_id"), table_name="service_alerts")
    op.drop_table("service_alerts")
    op.drop_index(op.f("ix_service_knowledge_tenant_id"), table_name="service_knowledge")
    op.drop_index(op.f("ix_service_knowledge_bot_id"), table_name="service_knowledge")
    op.drop_table("service_knowledge")
    op.drop_index(op.f("ix_service_conversations_visitor_id"), table_name="service_conversations")
    op.drop_index("ix_service_conversations_tenant_last", table_name="service_conversations")
    op.drop_index(op.f("ix_service_conversations_customer_id"), table_name="service_conversations")
    op.drop_index("ix_service_conversations_bot_status", table_name="service_conversations")
    op.drop_table("service_conversations")
    op.drop_index(op.f("ix_service_answers_tenant_id"), table_name="service_answers")
    op.drop_index(op.f("ix_service_answers_bot_id"), table_name="service_answers")
    op.drop_table("service_answers")
    op.drop_index(op.f("ix_service_bots_tenant_id"), table_name="service_bots")
    op.drop_table("service_bots")
    op.drop_table("service_ai_settings")
