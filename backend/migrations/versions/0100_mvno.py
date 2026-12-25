"""MVNO market: monthly plans with a permanent number, sold as subscriptions

A chain of its own next to the travel eSIM one, in tables of its own:

- mvno_packages, mvno_roaming_rates: what suppliers of the MVNO type sell and what roaming costs;
- mvno_rate_cards, mvno_rate_lines: what each partner pays, set by the account above it;
- mvno_catalogues, mvno_plans: an account's own plans and prices for its shop;
- mvno_sims: permanent SIMs with their number, PIN and PUK codes;
- mvno_subscriptions, mvno_charges, mvno_usage_charges, mvno_events: customers and their bills;
- mvno_port_requests: numbers moving in and out;
- mvno_settings: reminders and payment rules per account.

The MVNO module (key "mvno") is new: on for partners whose business types have MVNO already (and
whose accounts above have it), off for the rest. An MVNO section is added to the menu.

Revision ID: 0100
Revises: 0099
Create Date: 2026-12-25 12:00:00
"""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0100"
down_revision: str | None = "0099"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = (
    "mvno_events", "mvno_port_requests", "mvno_usage_charges", "mvno_charges",
    "mvno_subscriptions", "mvno_sims", "mvno_plans", "mvno_catalogues", "mvno_rate_lines",
    "mvno_rate_cards", "mvno_roaming_rates", "mvno_packages", "mvno_settings",
)  # fmt: skip
GROUP = ("MVNO", "phone", "Monthly plans with a permanent number, sold as subscriptions")
PAGES = (
    ("MVNO overview", "/mvno", "gauge", "Subscribers, income and what needs you", "mvno.view"),
    ("Packages and roaming", "/mvno/packages", "package",
     "What suppliers sell a month, and what roaming costs", "mvno.packages"),
    ("MVNO rate cards", "/mvno/rate-cards", "receipt",
     "What each partner pays, with your margin", "mvno.rates"),
    ("SIMs and numbers", "/mvno/sims", "card-sim",
     "Permanent SIMs with their number, PIN and PUK", "mvno.stock"),
    ("MVNO plans", "/mvno/plans", "tags", "Your own plans and prices for the shop", "mvno.view"),
    ("Subscribers", "/mvno/subscribers", "users", "Customers, their plan, bills and number",
     "mvno.view"),
    ("Number transfers", "/mvno/ports", "send", "Numbers moving in and out", "mvno.view"),
)  # fmt: skip


def upgrade() -> None:
    if "mvno_packages" not in sa.inspect(op.get_bind()).get_table_names():
        _tables_up()
    _modules_up()
    _menu_up()


def _modules_up() -> None:
    """Switch the module on for accounts that are MVNOs already. The platform gets it at start-up,
    and new installs have no accounts yet."""
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM modules LIMIT 1")).first():
        return
    conn.execute(sa.text(
        "INSERT IGNORE INTO modules (`key`, name, description, is_core, sort_order) VALUES"
        " ('mvno', 'MVNO', 'Monthly plans with a permanent number', 0, 115)"
    ))  # fmt: skip
    rows = conn.execute(sa.text(
        "SELECT t.id, t.parent_id, t.type, p.business_types, p.segment FROM tenants t"
        " LEFT JOIN tenant_profiles p ON p.tenant_id = t.id"
    )).all()  # fmt: skip
    have = {r[0] for r in conn.execute(sa.text(
        "SELECT tenant_id FROM tenant_modules WHERE module_key = 'mvno'"))}  # fmt: skip
    on, todo = set(), list(rows)
    while todo:  # from the top down: an account can only have what the one above has
        later = []
        moved = False
        done = {r.id for r in rows} - {r.id for r in todo}
        for r in todo:
            if r.parent_id is not None and r.parent_id not in done:
                later.append(r)
                continue
            moved = True
            types = r.business_types
            types = json.loads(types) if isinstance(types, str) else types
            mvno = "mvno" in (types or []) or (not types and r.segment == "mvno")
            wants = r.type == "platform" or (r.type == "partner" and mvno and r.parent_id in on)
            if wants:
                on.add(r.id)
            if r.id not in have:
                conn.execute(
                    sa.text("INSERT INTO tenant_modules (tenant_id, module_key, enabled, access)"
                            " VALUES (:t, 'mvno', :e, 'full')"),
                    {"t": r.id, "e": wants},
                )  # fmt: skip
        todo = later
        if not moved:
            break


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
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGES[0][1])).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    # Before Customer Service, next to the pages that sell; else at the end.
    before = conn.execute(
        sa.select(menu.c.sequence).where(
            menu.c.parent_id.is_(None), menu.c.label == "Customer Service",
            menu.c.route_path.is_(None),
        )
    ).first()  # fmt: skip
    if before is None:
        tops = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id.is_(None))
        ).scalar()
        seq = (tops or 0) + 1
    else:
        seq = before.sequence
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
        "DELETE FROM menu_items WHERE label = 'MVNO' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
    op.execute("DELETE FROM tenant_modules WHERE module_key = 'mvno'")
    for t in TABLES:
        op.drop_table(t)


def _tables_up() -> None:
    op.create_table(
        "mvno_catalogues",
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=True),
        sa.Column("intro", sa.String(length=400), nullable=True),
        sa.Column("roaming_margin", sa.Numeric(precision=7, scale=2), nullable=False),
        sa.Column("show_roaming", sa.Boolean(), nullable=False),
        sa.Column("allow_esim", sa.Boolean(), nullable=False),
        sa.Column("allow_psim", sa.Boolean(), nullable=False),
        sa.Column("allow_port_in", sa.Boolean(), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_catalogues_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_mvno_catalogues")),
    )
    op.create_table(
        "mvno_rate_cards",
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("roaming_margin", sa.Numeric(precision=7, scale=2), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_rate_cards_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_mvno_rate_cards")),
    )
    op.create_table(
        "mvno_settings",
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("remind_days", sa.JSON(), nullable=False),
        sa.Column("alert_days", sa.Integer(), nullable=False),
        sa.Column("retry_days", sa.JSON(), nullable=False),
        sa.Column("grace_days", sa.Integer(), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_settings_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_mvno_settings")),
    )
    op.create_table(
        "mvno_packages",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("countries", sa.JSON(), nullable=False),
        sa.Column("region_name", sa.String(length=80), nullable=True),
        sa.Column("data_mb", sa.Integer(), nullable=True),
        sa.Column("data_unlimited", sa.Boolean(), nullable=False),
        sa.Column("voice_minutes", sa.Integer(), nullable=True),
        sa.Column("voice_unlimited", sa.Boolean(), nullable=False),
        sa.Column("sms_count", sa.Integer(), nullable=True),
        sa.Column("sms_unlimited", sa.Boolean(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("costs", sa.JSON(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_mvno_packages_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_packages")),
        sa.UniqueConstraint("supplier_id", "code", name="uq_mvno_packages_code"),
    )
    op.create_table(
        "mvno_roaming_rates",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("data_mb", sa.Numeric(precision=12, scale=4), nullable=True),
        sa.Column("call_out", sa.Numeric(precision=12, scale=4), nullable=True),
        sa.Column("call_in", sa.Numeric(precision=12, scale=4), nullable=True),
        sa.Column("sms", sa.Numeric(precision=12, scale=4), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_mvno_roaming_rates_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_roaming_rates")),
        sa.UniqueConstraint("supplier_id", "country_iso2", name="uq_mvno_roaming_rates_country"),
    )
    op.create_table(
        "mvno_sims",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("partner_id", sa.BINARY(16), nullable=True),
        sa.Column("iccid", sa.String(length=22), nullable=False),
        sa.Column("msisdn", sa.String(length=20), nullable=True),
        sa.Column("imsi", sa.String(length=20), nullable=True),
        sa.Column("form", sa.String(length=5), nullable=False),
        sa.Column("status", sa.String(length=12), nullable=False),
        sa.Column("secrets_enc", sa.Text(), nullable=True),
        sa.Column("secret_fields", sa.JSON(), nullable=False),
        sa.Column("batch", sa.String(length=80), nullable=True),
        sa.Column("note", sa.String(length=300), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["partner_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_sims_partner_id_tenants"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_mvno_sims_supplier_id_suppliers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_sims")),
        sa.UniqueConstraint("iccid", name=op.f("uq_mvno_sims_iccid")),
        sa.UniqueConstraint("msisdn", name=op.f("uq_mvno_sims_msisdn")),
    )
    op.create_index(op.f("ix_mvno_sims_partner_id"), "mvno_sims", ["partner_id"], unique=False)
    op.create_index(
        "ix_mvno_sims_pick",
        "mvno_sims",
        ["supplier_id", "form", "status", "partner_id"],
        unique=False,
    )
    op.create_table(
        "mvno_plans",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("package_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("tagline", sa.String(length=160), nullable=True),
        sa.Column("popular", sa.Boolean(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("prices", sa.JSON(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["package_id"],
            ["mvno_packages.id"],
            name=op.f("fk_mvno_plans_package_id_mvno_packages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_plans_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_plans")),
    )
    op.create_index(op.f("ix_mvno_plans_package_id"), "mvno_plans", ["package_id"], unique=False)
    op.create_index(op.f("ix_mvno_plans_tenant_id"), "mvno_plans", ["tenant_id"], unique=False)
    op.create_table(
        "mvno_rate_lines",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("package_id", sa.String(length=36), nullable=False),
        sa.Column("term", sa.Integer(), nullable=False),
        sa.Column("cost", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("margin_type", sa.String(length=10), nullable=False),
        sa.Column("margin_value", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("price", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.ForeignKeyConstraint(
            ["package_id"],
            ["mvno_packages.id"],
            name=op.f("fk_mvno_rate_lines_package_id_mvno_packages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_rate_lines_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_rate_lines")),
        sa.UniqueConstraint("tenant_id", "package_id", "term", name="uq_mvno_rate_lines_line"),
    )
    op.create_index(
        op.f("ix_mvno_rate_lines_package_id"), "mvno_rate_lines", ["package_id"], unique=False
    )
    op.create_table(
        "mvno_subscriptions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.String(length=24), nullable=False),
        sa.Column("access_key", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("plan_id", sa.String(length=36), nullable=True),
        sa.Column("package_id", sa.String(length=36), nullable=True),
        sa.Column("supplier_id", sa.String(length=36), nullable=True),
        sa.Column("plan", sa.JSON(), nullable=False),
        sa.Column("term", sa.Integer(), nullable=False),
        sa.Column("price", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("chain", sa.JSON(), nullable=False),
        sa.Column("mode", sa.String(length=4), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("form", sa.String(length=5), nullable=False),
        sa.Column("sim_id", sa.String(length=36), nullable=True),
        sa.Column("iccid", sa.String(length=22), nullable=True),
        sa.Column("msisdn", sa.String(length=20), nullable=True),
        sa.Column("delivery", sa.JSON(), nullable=True),
        sa.Column("tracking", sa.String(length=120), nullable=True),
        sa.Column("started_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("period_start", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("period_end", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("anchor_day", sa.Integer(), nullable=True),
        sa.Column("ended_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("end_reason", sa.String(length=200), nullable=True),
        sa.Column("cancel_at_end", sa.Boolean(), nullable=False),
        sa.Column("auto_debit", sa.Boolean(), nullable=False),
        sa.Column("auto_debit_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("gateway_id", sa.String(length=36), nullable=True),
        sa.Column("provider_customer", sa.String(length=80), nullable=True),
        sa.Column("provider_method", sa.String(length=80), nullable=True),
        sa.Column("method_mode", sa.String(length=4), nullable=True),
        sa.Column("card_brand", sa.String(length=30), nullable=True),
        sa.Column("card_last4", sa.String(length=4), nullable=True),
        sa.Column("card_expires", sa.String(length=7), nullable=True),
        sa.Column("setup_session", sa.String(length=255), nullable=True),
        sa.Column("marks", sa.JSON(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_mvno_subscriptions_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["package_id"],
            ["mvno_packages.id"],
            name=op.f("fk_mvno_subscriptions_package_id_mvno_packages"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["plan_id"],
            ["mvno_plans.id"],
            name=op.f("fk_mvno_subscriptions_plan_id_mvno_plans"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["sim_id"],
            ["mvno_sims.id"],
            name=op.f("fk_mvno_subscriptions_sim_id_mvno_sims"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_mvno_subscriptions_supplier_id_suppliers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_subscriptions_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_subscriptions")),
        sa.UniqueConstraint("number", name=op.f("uq_mvno_subscriptions_number")),
    )
    op.create_index(
        "ix_mvno_subscriptions_customer",
        "mvno_subscriptions",
        ["tenant_id", "customer_id"],
        unique=False,
    )
    op.create_index(
        "ix_mvno_subscriptions_due", "mvno_subscriptions", ["status", "period_end"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_subscriptions_iccid"), "mvno_subscriptions", ["iccid"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_subscriptions_msisdn"), "mvno_subscriptions", ["msisdn"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_subscriptions_sim_id"), "mvno_subscriptions", ["sim_id"], unique=False
    )
    op.create_table(
        "mvno_charges",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.String(length=24), nullable=False),
        sa.Column("subscription_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("period_key", sa.String(length=40), nullable=False),
        sa.Column("plan_amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("roaming_amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("mode", sa.String(length=4), nullable=False),
        sa.Column("chain", sa.JSON(), nullable=False),
        sa.Column("method", sa.String(length=10), nullable=True),
        sa.Column("gateway_id", sa.String(length=36), nullable=True),
        sa.Column("session_id", sa.String(length=255), nullable=True),
        sa.Column("checkout_url", sa.Text(), nullable=True),
        sa.Column("session_expires_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("payment_id", sa.String(length=255), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_try_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("failure", sa.String(length=500), nullable=True),
        sa.Column("paid_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("handled_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("period_start", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("period_end", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("recorded_by", sa.String(length=254), nullable=True),
        sa.Column("note", sa.String(length=300), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["mvno_subscriptions.id"],
            name=op.f("fk_mvno_charges_subscription_id_mvno_subscriptions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_charges_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_charges")),
        sa.UniqueConstraint("number", name=op.f("uq_mvno_charges_number")),
        sa.UniqueConstraint("subscription_id", "period_key", name="uq_mvno_charges_period"),
    )
    op.create_index(
        "ix_mvno_charges_account", "mvno_charges", ["tenant_id", "status", "paid_at"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_charges_payment_id"), "mvno_charges", ["payment_id"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_charges_session_id"), "mvno_charges", ["session_id"], unique=False
    )
    op.create_table(
        "mvno_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("subscription_id", sa.String(length=36), nullable=False),
        sa.Column("at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("kind", sa.String(length=30), nullable=False),
        sa.Column("text", sa.String(length=500), nullable=False),
        sa.Column("actor", sa.String(length=254), nullable=False),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["mvno_subscriptions.id"],
            name=op.f("fk_mvno_events_subscription_id_mvno_subscriptions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_events")),
    )
    op.create_index(
        "ix_mvno_events_subscription", "mvno_events", ["subscription_id", "at"], unique=False
    )
    op.create_table(
        "mvno_port_requests",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("subscription_id", sa.String(length=36), nullable=False),
        sa.Column("kind", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("msisdn", sa.String(length=20), nullable=False),
        sa.Column("operator", sa.String(length=80), nullable=True),
        sa.Column("account_number", sa.String(length=60), nullable=True),
        sa.Column("code_enc", sa.Text(), nullable=True),
        sa.Column("source", sa.String(length=20), nullable=False),
        sa.Column("ticket_id", sa.String(length=36), nullable=True),
        sa.Column("wanted_on", sa.Date(), nullable=True),
        sa.Column("scheduled_on", sa.Date(), nullable=True),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("closed_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["mvno_subscriptions.id"],
            name=op.f("fk_mvno_port_requests_subscription_id_mvno_subscriptions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_mvno_port_requests_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_port_requests")),
    )
    op.create_index(
        "ix_mvno_port_requests_account", "mvno_port_requests", ["tenant_id", "status"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_port_requests_subscription_id"),
        "mvno_port_requests",
        ["subscription_id"],
        unique=False,
    )
    op.create_table(
        "mvno_usage_charges",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("subscription_id", sa.String(length=36), nullable=False),
        sa.Column("charge_id", sa.String(length=36), nullable=True),
        sa.Column("country_iso2", sa.String(length=2), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("quantity", sa.Numeric(precision=14, scale=3), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=12, scale=4), nullable=False),
        sa.Column("amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("chain", sa.JSON(), nullable=False),
        sa.Column("used_on", sa.Date(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["charge_id"],
            ["mvno_charges.id"],
            name=op.f("fk_mvno_usage_charges_charge_id_mvno_charges"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["mvno_subscriptions.id"],
            name=op.f("fk_mvno_usage_charges_subscription_id_mvno_subscriptions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mvno_usage_charges")),
    )
    op.create_index(
        op.f("ix_mvno_usage_charges_charge_id"), "mvno_usage_charges", ["charge_id"], unique=False
    )
    op.create_index(
        op.f("ix_mvno_usage_charges_subscription_id"),
        "mvno_usage_charges",
        ["subscription_id"],
        unique=False,
    )
