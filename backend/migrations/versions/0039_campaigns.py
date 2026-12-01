"""campaigns: marketing contacts, email templates with approval, campaigns and their results

The Campaigns module (key "notifications", until now "coming later") becomes available. It keeps
the marketing master data (contacts: shop customers come in by themselves, others are added or
imported), an unsubscribe list per sending account, email templates designed from blocks and
approved before use, campaigns sent now or at a set time, and every mail's delivery, opens,
clicks and unsubscribes. Accounts that have the Customers module get Campaigns switched on with
the same access, and a Marketing section (Campaigns, Contacts, Email templates) is added to the
menu after Reports.

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-01 16:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0039"
down_revision: str | None = "0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
GROUP = ("Marketing", "megaphone", "Campaigns to your customers: contacts, email designs, results")
PAGES = (
    (
        "Campaigns",
        "/campaigns",
        "send",
        "Plan, schedule and send email campaigns, see results",
        "campaigns.view",
    ),
    (
        "Contacts",
        "/campaigns/contacts",
        "users",
        "Marketing master data: everyone you can email, subscribed or not",
        "campaigns.view",
    ),
    (
        "Email templates",
        "/campaigns/templates",
        "brush",
        "Design emails with drag and drop, approve them before use",
        "campaigns.view",
    ),
)


def upgrade() -> None:
    op.create_table(
        "campaign_assets",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("file", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaign_assets_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_assets")),
    )
    op.create_index(
        op.f("ix_campaign_assets_tenant_id"), "campaign_assets", ["tenant_id"], unique=False
    )
    op.create_table(
        "campaign_templates",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("category", sa.String(length=15), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("preheader", sa.String(length=200), nullable=True),
        sa.Column("design", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("shared", sa.Boolean(), nullable=False),
        sa.Column("copied_from", sa.String(length=36), nullable=True),
        sa.Column("submitted_at", DT, nullable=True),
        sa.Column("submitted_by", sa.String(length=254), nullable=True),
        sa.Column("reviewed_at", DT, nullable=True),
        sa.Column("reviewed_by", sa.String(length=254), nullable=True),
        sa.Column("review_note", sa.String(length=500), nullable=True),
        sa.Column("history", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaign_templates_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_templates")),
    )
    op.create_index(
        op.f("ix_campaign_templates_status"), "campaign_templates", ["status"], unique=False
    )
    op.create_index(
        op.f("ix_campaign_templates_tenant_id"), "campaign_templates", ["tenant_id"], unique=False
    )
    op.create_table(
        "campaign_contacts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("first_name", sa.String(length=80), nullable=True),
        sa.Column("last_name", sa.String(length=80), nullable=True),
        sa.Column("phone", sa.String(length=20), nullable=True),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("language", sa.String(length=5), nullable=True),
        sa.Column("customer_id", sa.String(length=36), nullable=True),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("subscribed", sa.Boolean(), nullable=False),
        sa.Column("consent_at", DT, nullable=True),
        sa.Column("unsubscribed_at", DT, nullable=True),
        sa.Column("unsubscribe_reason", sa.String(length=300), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("attributes", sa.JSON(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("last_sent_at", DT, nullable=True),
        sa.Column("last_opened_at", DT, nullable=True),
        sa.Column("last_clicked_at", DT, nullable=True),
        sa.Column("emails_sent", sa.Integer(), nullable=False),
        sa.Column("emails_opened", sa.Integer(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_campaign_contacts_customer_id_customers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaign_contacts_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_contacts")),
        sa.UniqueConstraint("tenant_id", "email", name=op.f("uq_campaign_contacts_tenant_id")),
    )
    op.create_index(
        op.f("ix_campaign_contacts_country_iso2"),
        "campaign_contacts",
        ["country_iso2"],
        unique=False,
    )
    op.create_index(
        op.f("ix_campaign_contacts_customer_id"), "campaign_contacts", ["customer_id"], unique=False
    )
    op.create_index(
        op.f("ix_campaign_contacts_email"), "campaign_contacts", ["email"], unique=False
    )
    op.create_index(
        op.f("ix_campaign_contacts_tenant_id"), "campaign_contacts", ["tenant_id"], unique=False
    )
    op.create_index(
        "ix_campaign_contacts_tenant_sub",
        "campaign_contacts",
        ["tenant_id", "subscribed", "is_active"],
        unique=False,
    )
    op.create_table(
        "campaigns",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("template_id", sa.String(length=36), nullable=True),
        sa.Column("template_name", sa.String(length=120), nullable=True),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("preheader", sa.String(length=200), nullable=True),
        sa.Column("from_name", sa.String(length=120), nullable=True),
        sa.Column("reply_to", sa.String(length=254), nullable=True),
        sa.Column("audience", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("scheduled_at", DT, nullable=True),
        sa.Column("timezone", sa.String(length=64), nullable=True),
        sa.Column("rate_per_minute", sa.Integer(), nullable=False),
        sa.Column("track_opens", sa.Boolean(), nullable=False),
        sa.Column("track_clicks", sa.Boolean(), nullable=False),
        sa.Column("design", sa.JSON(), nullable=True),
        sa.Column("links", sa.JSON(), nullable=False),
        sa.Column("base_url", sa.String(length=300), nullable=True),
        sa.Column("started_at", DT, nullable=True),
        sa.Column("finished_at", DT, nullable=True),
        sa.Column("status_note", sa.String(length=300), nullable=True),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["template_id"],
            ["campaign_templates.id"],
            name=op.f("fk_campaigns_template_id_campaign_templates"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaigns_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaigns")),
    )
    op.create_index(op.f("ix_campaigns_scheduled_at"), "campaigns", ["scheduled_at"], unique=False)
    op.create_index(op.f("ix_campaigns_status"), "campaigns", ["status"], unique=False)
    op.create_index(op.f("ix_campaigns_tenant_id"), "campaigns", ["tenant_id"], unique=False)
    op.create_table(
        "campaign_recipients",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("campaign_id", sa.String(length=36), nullable=False),
        sa.Column("contact_id", sa.String(length=36), nullable=True),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("name", sa.String(length=170), nullable=True),
        sa.Column("token", sa.String(length=43), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("error", sa.String(length=300), nullable=True),
        sa.Column("sent_at", DT, nullable=True),
        sa.Column("opened_at", DT, nullable=True),
        sa.Column("opens", sa.Integer(), nullable=False),
        sa.Column("clicked_at", DT, nullable=True),
        sa.Column("clicks", sa.Integer(), nullable=False),
        sa.Column("unsubscribed_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["campaign_id"],
            ["campaigns.id"],
            name=op.f("fk_campaign_recipients_campaign_id_campaigns"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["contact_id"],
            ["campaign_contacts.id"],
            name=op.f("fk_campaign_recipients_contact_id_campaign_contacts"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_recipients")),
        sa.UniqueConstraint(
            "campaign_id", "email", name=op.f("uq_campaign_recipients_campaign_id")
        ),
        sa.UniqueConstraint("token", name=op.f("uq_campaign_recipients_token")),
    )
    op.create_index(
        "ix_campaign_recipients_campaign_status",
        "campaign_recipients",
        ["campaign_id", "status"],
        unique=False,
    )
    op.create_index(
        op.f("ix_campaign_recipients_contact_id"),
        "campaign_recipients",
        ["contact_id"],
        unique=False,
    )
    op.create_table(
        "campaign_unsubscribes",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("campaign_id", sa.String(length=36), nullable=True),
        sa.Column("via", sa.String(length=10), nullable=False),
        sa.Column("reason", sa.String(length=300), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["campaign_id"],
            ["campaigns.id"],
            name=op.f("fk_campaign_unsubscribes_campaign_id_campaigns"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaign_unsubscribes_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_unsubscribes")),
        sa.UniqueConstraint("tenant_id", "email", name=op.f("uq_campaign_unsubscribes_tenant_id")),
    )
    op.create_index(
        op.f("ix_campaign_unsubscribes_email"), "campaign_unsubscribes", ["email"], unique=False
    )
    op.create_table(
        "campaign_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("campaign_id", sa.String(length=36), nullable=False),
        sa.Column("recipient_id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(length=6), nullable=False),
        sa.Column("link", sa.Integer(), nullable=True),
        sa.Column("at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["campaign_id"],
            ["campaigns.id"],
            name=op.f("fk_campaign_events_campaign_id_campaigns"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["recipient_id"],
            ["campaign_recipients.id"],
            name=op.f("fk_campaign_events_recipient_id_campaign_recipients"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_campaign_events")),
    )
    op.create_index(
        "ix_campaign_events_campaign_kind",
        "campaign_events",
        ["campaign_id", "kind", "at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_campaign_events_recipient_id"), "campaign_events", ["recipient_id"], unique=False
    )
    _modules_up()
    _menu_up()


def _modules_up() -> None:
    """Accounts with Customers get Campaigns, with the same access."""
    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM modules WHERE `key` = 'notifications'")).first() is None:
        return  # the catalogue sync adds the module at start-up
    conn.execute(
        sa.text(
            "INSERT INTO tenant_modules (tenant_id, module_key, enabled, access)"
            " SELECT m.tenant_id, 'notifications', 1, m.access FROM tenant_modules m"
            " WHERE m.module_key = 'support' AND m.enabled = 1 AND NOT EXISTS ("
            "  SELECT 1 FROM tenant_modules x WHERE x.tenant_id = m.tenant_id"
            "  AND x.module_key = 'notifications')"
        )
    )
    conn.execute(
        sa.text(
            "UPDATE tenant_modules t JOIN tenant_modules s ON s.tenant_id = t.tenant_id"
            " AND s.module_key = 'support' AND s.enabled = 1"
            " SET t.enabled = 1, t.access = s.access WHERE t.module_key = 'notifications'"
        )
    )


def _menu_up() -> None:
    """A Marketing section right after Reports (or at the end)."""
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(
            sa.column(n)
            for n in (
                "id",
                "parent_id",
                "label",
                "route_path",
                "icon",
                "hint",
                "permission",
                "sequence",
                "is_active",
                "is_system",
                "created_at",
                "updated_at",
            )
        ),
    )
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == "/campaigns")).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    reports = conn.execute(
        sa.select(menu.c.sequence).where(
            menu.c.parent_id.is_(None), menu.c.label == "Reports", menu.c.route_path.is_(None)
        )
    ).first()
    if reports is None:
        tops = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id.is_(None))
        ).scalar()
        seq = (tops or 0) + 1
    else:
        seq = reports.sequence + 1
        conn.execute(
            menu.update()
            .where(menu.c.parent_id.is_(None), menu.c.sequence >= seq)
            .values(sequence=menu.c.sequence + 1)
        )
    group_id = uuid.uuid4().bytes
    rows = [
        {
            "id": group_id,
            "parent_id": None,
            "label": GROUP[0],
            "route_path": None,
            "icon": GROUP[1],
            "hint": GROUP[2],
            "permission": None,
            "sequence": seq,
            "is_active": True,
            "is_system": True,
            "created_at": now,
            "updated_at": now,
        }
    ]
    for i, (label, route, icon, hint, perm) in enumerate(PAGES, start=1):
        rows.append(
            {
                "id": uuid.uuid4().bytes,
                "parent_id": group_id,
                "label": label,
                "route_path": route,
                "icon": icon,
                "hint": hint,
                "permission": perm,
                "sequence": i,
                "is_active": True,
                "is_system": True,
                "created_at": now,
                "updated_at": now,
            }
        )
    op.bulk_insert(menu, rows)


def downgrade() -> None:
    for _, route, *_ in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    op.execute(
        "DELETE FROM menu_items WHERE label = 'Marketing' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
    op.drop_table("campaign_events")
    op.drop_table("campaign_unsubscribes")
    op.drop_table("campaign_recipients")
    op.drop_table("campaigns")
    op.drop_table("campaign_contacts")
    op.drop_table("campaign_templates")
    op.drop_table("campaign_assets")
