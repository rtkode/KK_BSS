"""Promotional eSIMs for brands

promo_esim_batches: eSIMs a partner issues to a brand as QR coupons, with a plan and an end day.
promo_esims: each eSIM of an issue, with its QR link and what became of it.
sim_cards.promo_esim_id: the issue a SIM is out on (or was activated from): the QR icon.
Menu: Promo eSIMs, next to SIM inventory.

0108 is taken by the open Social accounts branch; whichever merges second is repointed.

Revision ID: 0109
Revises: 0107
Create Date: 2026-12-31 15:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision: str = "0109"
down_revision: str | None = "0107"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PAGE = ("Promo eSIMs", "/promo-esims", "qr-code",
        "eSIMs given to brands as QR coupons, and what came of them", "promo.view")  # fmt: skip


def _tenant() -> sa.Column:  # type: ignore[type-arg]
    return sa.Column("tenant_id", sa.BINARY(16),
                     sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False)  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "promo_esim_batches",
        sa.Column("id", sa.String(36), primary_key=True),
        _tenant(),
        sa.Column("number", sa.String(20), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("brand_name", sa.String(120), nullable=False),
        sa.Column("brand_contact", sa.String(120), nullable=True),
        sa.Column("brand_email", sa.String(254), nullable=True),
        sa.Column("note", sa.String(500), nullable=True),
        sa.Column("catalogue_id", sa.String(36), nullable=False),
        sa.Column("bundle_id", sa.String(36), nullable=False),
        sa.Column("area", sa.String(40), nullable=False, server_default=""),
        sa.Column("plan_name", sa.String(200), nullable=False),
        sa.Column("data_label", sa.String(40), nullable=True),
        sa.Column("validity_days", sa.Integer, nullable=False),
        sa.Column("price", sa.Numeric(14, 4), nullable=True),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("plan_cost", sa.Numeric(14, 6), nullable=True),
        sa.Column("fees", sa.Numeric(14, 6), nullable=False, server_default="0"),
        sa.Column("quantity", sa.Integer, nullable=False),
        sa.Column("issued_at", DATETIME(fsp=6), nullable=False),
        sa.Column("issued_by", sa.String(254), nullable=True),
        sa.Column("expires_at", DATETIME(fsp=6), nullable=False),
        sa.UniqueConstraint("tenant_id", "number", name="uq_promo_esim_batch_number"),
    )
    for col in ("tenant_id", "bundle_id", "expires_at"):
        op.create_index(f"ix_promo_esim_batches_{col}", "promo_esim_batches", [col])
    op.create_table(
        "promo_esims",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("batch_id", sa.String(36),
                  sa.ForeignKey("promo_esim_batches.id", ondelete="CASCADE"), nullable=False),
        _tenant(),
        sa.Column("sim_id", sa.String(36), nullable=False),
        sa.Column("iccid", sa.String(22), nullable=False),
        sa.Column("token", sa.String(40), nullable=False, unique=True),
        sa.Column("status", sa.String(12), nullable=False, server_default="issued"),
        sa.Column("opened_at", DATETIME(fsp=6), nullable=True),
        sa.Column("activated_at", DATETIME(fsp=6), nullable=True),
        sa.Column("activated_how", sa.String(12), nullable=True),
        sa.Column("returned_at", DATETIME(fsp=6), nullable=True),
        sa.Column("returned_by", sa.String(254), nullable=True),
        sa.Column("service_id", sa.String(36), nullable=True),
        sa.Column("order_id", sa.String(36), nullable=True),
        sa.Column("plan_cost", sa.Numeric(14, 6), nullable=True),
        sa.Column("fees", sa.Numeric(14, 6), nullable=True),
    )  # fmt: skip
    op.create_index("ix_promo_esims_batch_status", "promo_esims", ["batch_id", "status"])
    op.create_index("ix_promo_esims_tenant_status", "promo_esims", ["tenant_id", "status"])
    op.create_index("ix_promo_esims_sim_id", "promo_esims", ["sim_id"])
    op.add_column("sim_cards", sa.Column("promo_esim_id", sa.String(36), nullable=True))
    op.create_index("ix_sim_cards_promo_esim_id", "sim_cards", ["promo_esim_id"])
    _menu()


def _menu() -> None:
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
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == "/inventory")
    ).first()
    if at is None or at.parent_id is None:
        return  # no menu yet (a new install builds it) or the page was moved by hand
    op.execute(menu.update().where(menu.c.parent_id == at.parent_id,
                                   menu.c.sequence > at.sequence)
               .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": at.parent_id, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": at.sequence + 1,
        "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_index("ix_sim_cards_promo_esim_id", "sim_cards")
    op.drop_column("sim_cards", "promo_esim_id")
    op.drop_table("promo_esims")
    op.drop_table("promo_esim_batches")
