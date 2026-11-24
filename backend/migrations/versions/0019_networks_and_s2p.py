"""network operators per country; S2P (SIM service providers) with profiles and SIMs that
carry one ICCID per supplier

Revision ID: 0019
Revises: 0018
Create Date: 2026-11-24 16:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TS = mysql.DATETIME(fsp=6)

# A starting list of well-known operators (names only; codes are added as rate cards use them).
SEED = {
    "IN": ["Jio", "Airtel", "Vi (Vodafone Idea)", "BSNL"],
    "GB": ["EE (BT)", "Vodafone", "O2", "Three"],
    "US": ["AT&T", "T-Mobile", "Verizon"],
    "AU": ["Telstra", "Optus", "Vodafone"],
    "AE": ["e& (Etisalat)", "du"],
    "DE": ["Telekom", "Vodafone", "O2"],
    "FR": ["Orange", "SFR", "Bouygues Telecom", "Free Mobile"],
    "SG": ["Singtel", "StarHub", "M1"],
}


def upgrade() -> None:
    op.create_table(
        "geo_networks",
        sa.Column("id", sa.BINARY(16), primary_key=True),
        sa.Column(
            "country_iso2",
            sa.String(2),
            sa.ForeignKey("geo_countries.iso2", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("mccmnc", sa.JSON(), nullable=False),
        sa.Column("technologies", sa.JSON(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("notes", sa.String(255), nullable=True),
        sa.Column("created_at", TS, nullable=False),
        sa.Column("updated_at", TS, nullable=False),
        sa.UniqueConstraint("country_iso2", "name"),
    )
    op.create_index("ix_geo_networks_country_iso2", "geo_networks", ["country_iso2"])

    op.add_column("suppliers", sa.Column("parent_id", sa.String(36), nullable=True))
    op.create_foreign_key(
        "fk_suppliers_parent", "suppliers", "suppliers", ["parent_id"], ["id"], ondelete="RESTRICT"
    )
    op.create_index("ix_suppliers_parent_id", "suppliers", ["parent_id"])

    op.create_table(
        "s2p_profile_suppliers",
        sa.Column(
            "profile_id",
            sa.String(36),
            sa.ForeignKey("suppliers.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "supplier_id",
            sa.String(36),
            sa.ForeignKey("suppliers.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column("created_at", TS, nullable=False),
        sa.UniqueConstraint("profile_id", "slot"),
    )
    op.create_index(
        "ix_s2p_profile_suppliers_supplier_id", "s2p_profile_suppliers", ["supplier_id"]
    )
    op.create_table(
        "s2p_profile_countries",
        sa.Column(
            "profile_id",
            sa.String(36),
            sa.ForeignKey("suppliers.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "country_iso2",
            sa.String(2),
            sa.ForeignKey("geo_countries.iso2", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "supplier_id",
            sa.String(36),
            sa.ForeignKey("suppliers.id", ondelete="RESTRICT"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_s2p_profile_countries_supplier_id", "s2p_profile_countries", ["supplier_id"]
    )
    op.create_table(
        "sim_iccids",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "sim_id",
            sa.String(36),
            sa.ForeignKey("sim_cards.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column(
            "supplier_id",
            sa.String(36),
            sa.ForeignKey("suppliers.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("iccid", sa.String(22), nullable=False, unique=True),
        sa.Column("imsi", sa.String(15), nullable=True),
        sa.Column("msisdn", sa.String(16), nullable=True),
        sa.UniqueConstraint("sim_id", "slot"),
    )
    op.create_index("ix_sim_iccids_sim_id", "sim_iccids", ["sim_id"])
    op.create_index("ix_sim_iccids_supplier_id", "sim_iccids", ["supplier_id"])

    conn = op.get_bind()
    _add_menu(conn)
    have = {r[0] for r in conn.execute(sa.text("SELECT iso2 FROM geo_countries"))}
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = [
        {
            "id": uuid.uuid4().bytes,
            "country_iso2": iso2,
            "name": name,
            "mccmnc": "[]",
            "technologies": "[]",
            "is_active": True,
            "created_at": now,
            "updated_at": now,
        }
        for iso2, names in SEED.items()
        if iso2 in have
        for name in names
    ]
    if rows:
        conn.execute(
            sa.text(
                "INSERT INTO geo_networks (id, country_iso2, name, mccmnc, technologies, is_active,"
                " created_at, updated_at) VALUES (:id, :country_iso2, :name, :mccmnc, :technologies,"
                " :is_active, :created_at, :updated_at)"
            ),
            rows,
        )


PAGE = (
    "SIM service providers",
    "/s2p",
    "layers",
    "S2P: SIMs that work on several suppliers",
    "suppliers.view",
)


def _add_menu(conn: sa.Connection) -> None:
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    suppliers = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == "/suppliers")
    ).first()
    if suppliers is None or suppliers.parent_id is None:
        return
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": suppliers.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": suppliers.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("sim_iccids")
    op.drop_table("s2p_profile_countries")
    op.drop_table("s2p_profile_suppliers")
    op.drop_constraint("fk_suppliers_parent", "suppliers", type_="foreignkey")
    op.drop_index("ix_suppliers_parent_id", "suppliers")
    op.drop_column("suppliers", "parent_id")
    op.drop_index("ix_geo_networks_country_iso2", "geo_networks")
    op.drop_table("geo_networks")
