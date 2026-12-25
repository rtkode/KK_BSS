"""Supplier ids for catalogues and bundles (Roamability zones and packages)

catalogue_supplier_zones: the location zone the supplier made for one country of a catalogue
(Roamability POST /zones/location-zones), e.g. Japan_MyCat -> 4947.
catalogue_supplier_packages: the prepaid package template the supplier made for one bundle in
one country of a catalogue (POST /pre-paid-packages/templates).

Both keep the request sent and the answer, so a call can be looked at later.

Revision ID: 0080
Revises: 0079
Create Date: 2026-12-14 11:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0080"
down_revision: str | None = "0079"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "catalogue_supplier_zones",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "catalogue_id",
            sa.String(36),
            sa.ForeignKey("partner_catalogues.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("area_key", sa.String(40), nullable=False),
        sa.Column("supplier_id", sa.String(36), nullable=True),
        sa.Column("zone_id", sa.String(64), nullable=False),
        sa.Column("zone_name", sa.String(200), nullable=True),
        sa.Column("request", sa.JSON, nullable=True),
        sa.Column("response", sa.JSON, nullable=True),
        sa.Column("created_by", sa.String(254), nullable=True),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
        sa.UniqueConstraint("catalogue_id", "area_key", name="uq_catalogue_zone_area"),
    )
    op.create_table(
        "catalogue_supplier_packages",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "bundle_id",
            sa.String(36),
            sa.ForeignKey("partner_catalogue_bundles.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "catalogue_id",
            sa.String(36),
            sa.ForeignKey("partner_catalogues.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("area_key", sa.String(40), nullable=False),
        sa.Column("supplier_id", sa.String(36), nullable=True),
        sa.Column("zone_id", sa.String(64), nullable=True),
        sa.Column("package_id", sa.String(64), nullable=False),
        sa.Column("package_name", sa.String(200), nullable=True),
        sa.Column("request", sa.JSON, nullable=True),
        sa.Column("response", sa.JSON, nullable=True),
        sa.Column("created_by", sa.String(254), nullable=True),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
        sa.UniqueConstraint("bundle_id", "area_key", name="uq_bundle_package_area"),
    )


def downgrade() -> None:
    op.drop_table("catalogue_supplier_packages")
    op.drop_table("catalogue_supplier_zones")
