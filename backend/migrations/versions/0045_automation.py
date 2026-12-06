"""automation: monitoring agents, their runs, issues and settings

The Automation module (key "automation"): each account's agents watch an area of the business
(customer onboarding, partners, SIM stock, supplier APIs, payments, ...) on a schedule and raise
issues. Four tables: per-agent settings, runs (the report cards' history), issues, and who gets
emailed. An Automation section is added to the menu after Control Center (else Customer Service,
else Marketing, else Reports, else at the end) with Agents, Issues and Agent settings.

Revision ID: 0045
Revises: 0044
Create Date: 2026-12-06 08:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0045"
down_revision: str | None = "0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
GROUP = ("Automation", "bot", "Monitoring agents that watch the business and report issues")
PAGES = (
    ("Agents", "/automation", "workflow", "Every agent, what it checks and its report card",
     "automation.view"),
    ("Issues", "/automation/issues", "bell", "What the agents found, to acknowledge and resolve",
     "automation.view"),
    ("Agent settings", "/automation/settings", "sliders-horizontal",
     "Switch agents on or off, their limits and email alerts", "automation.manage"),
)  # fmt: skip


def _tenant_fk(table: str, col: str = "tenant_id") -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [col], ["tenants.id"], name=op.f(f"fk_{table}_{col}_tenants"), ondelete="CASCADE"
    )


def upgrade() -> None:
    op.create_table(
        "automation_agent_settings",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("agent_key", sa.String(length=30), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("interval_minutes", sa.Integer(), nullable=False),
        sa.Column("params", sa.JSON(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        _tenant_fk("automation_agent_settings"),
        sa.PrimaryKeyConstraint(
            "tenant_id", "agent_key", name=op.f("pk_automation_agent_settings")
        ),
    )
    op.create_table(
        "automation_settings",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("agents_on", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("email_on", sa.Boolean(), nullable=False),
        sa.Column("email_min_severity", sa.String(length=10), nullable=False),
        sa.Column("extra_emails", sa.JSON(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        _tenant_fk("automation_settings"),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_automation_settings")),
    )
    op.create_table(
        "automation_runs",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("agent_key", sa.String(length=30), nullable=False),
        sa.Column("trigger", sa.String(length=10), nullable=False),
        sa.Column("started_at", DT, nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("score", sa.Integer(), nullable=False),
        sa.Column("checks", sa.JSON(), nullable=False),
        sa.Column("stats", sa.JSON(), nullable=False),
        sa.Column("error", sa.String(length=300), nullable=True),
        _tenant_fk("automation_runs"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_automation_runs")),
    )
    op.create_index(
        "ix_automation_runs_agent", "automation_runs", ["tenant_id", "agent_key", "started_at"]
    )
    op.create_table(
        "automation_issues",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("agent_key", sa.String(length=30), nullable=False),
        sa.Column("check_key", sa.String(length=40), nullable=False),
        sa.Column("subject_tenant_id", sa.BINARY(length=16), nullable=True),
        sa.Column("subject", sa.String(length=200), nullable=True),
        sa.Column("severity", sa.String(length=10), nullable=False),
        sa.Column("title", sa.String(length=300), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("link", sa.String(length=300), nullable=True),
        sa.Column("dedupe_key", sa.String(length=160), nullable=False),
        sa.Column("status", sa.String(length=14), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("first_seen_at", DT, nullable=False),
        sa.Column("last_seen_at", DT, nullable=False),
        sa.Column("acknowledged_at", DT, nullable=True),
        sa.Column("acknowledged_by", sa.String(length=254), nullable=True),
        sa.Column("resolved_at", DT, nullable=True),
        sa.Column("resolved_by", sa.String(length=254), nullable=True),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("emailed", sa.Boolean(), nullable=False),
        _tenant_fk("automation_issues"),
        _tenant_fk("automation_issues", "subject_tenant_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_automation_issues")),
    )
    op.create_index(
        "ix_automation_issues_tenant_status",
        "automation_issues",
        ["tenant_id", "status", "last_seen_at"],
    )
    op.create_index(
        "ix_automation_issues_dedupe", "automation_issues", ["tenant_id", "dedupe_key", "status"]
    )
    op.create_index(
        op.f("ix_automation_issues_subject_tenant_id"), "automation_issues", ["subject_tenant_id"]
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
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGES[0][1])).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    after = None
    for label in ("Control Center", "Customer Service", "Marketing", "Reports"):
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
        "DELETE FROM menu_items WHERE label = 'Automation' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
    op.drop_table("automation_issues")
    op.drop_table("automation_runs")
    op.drop_table("automation_settings")
    op.drop_table("automation_agent_settings")
