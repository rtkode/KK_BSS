"""chatbot automation: flow charts of questions, answers and actions

A chatbot automation (service_flows) is a flow chart an account draws for its chatbots: a
question with yes/no or several answers, each answer leading to another question, a message or
an action (hand over to a person, open a ticket, show a link, ...). A "Chatbot automation" page
is added to Customer Service, after Automated answers.

Revision ID: 0046
Revises: 0045
Create Date: 2026-12-06 12:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0046"
down_revision: str | None = "0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
PAGE = (
    "Chatbot automation",
    "/service/flows",
    "workflow",
    "Draw question-and-answer flows the chatbots follow",
    "service.view",
)


def upgrade() -> None:
    op.create_table(
        "service_flows",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.String(length=300), nullable=True),
        sa.Column("start_on", sa.String(length=10), nullable=False),
        sa.Column("triggers", sa.JSON(), nullable=False),
        sa.Column("menu_label", sa.String(length=60), nullable=True),
        sa.Column("language", sa.String(length=5), nullable=True),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("nodes", sa.JSON(), nullable=False),
        sa.Column("runs", sa.Integer(), nullable=False),
        sa.Column("finished", sa.Integer(), nullable=False),
        sa.Column("handoffs", sa.Integer(), nullable=False),
        sa.Column("node_hits", sa.JSON(), nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_flows_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_flows_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_flows")),
    )
    op.create_index(op.f("ix_service_flows_bot_id"), "service_flows", ["bot_id"], unique=False)
    op.create_index(
        op.f("ix_service_flows_tenant_id"), "service_flows", ["tenant_id"], unique=False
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
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGE[1])).first():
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
    answers = conn.execute(
        sa.select(menu.c.sequence).where(
            menu.c.parent_id == group.id, menu.c.route_path == "/service/answers"
        )
    ).first()
    if answers is None:
        top = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id == group.id)
        ).scalar()
        seq = (top or 0) + 1
    else:
        seq = answers.sequence + 1
        conn.execute(
            menu.update()
            .where(menu.c.parent_id == group.id, menu.c.sequence >= seq)
            .values(sequence=menu.c.sequence + 1)
        )
    now = datetime.now(UTC).replace(tzinfo=None)
    label, route, icon, hint, perm = PAGE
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
        ],
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("service_flows")
