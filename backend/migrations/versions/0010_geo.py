"""country master and regions, seeded from the built-in reference list

Revision ID: 0010
Revises: 0009
Create Date: 2026-11-22 14:00:00
"""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DATA = Path(__file__).resolve().parents[2] / "app" / "data"

MENU_MODULE = ("Master data", "database", "Reference data every account starts with")
MENU_PAGES = [
    ("Countries", "/master-data/countries", "flag", "Country master: codes, time zones, maps"),
    ("Regions", "/master-data/regions", "globe", "Groups of countries that packages are sold in"),
]


def _ts() -> list[sa.Column]:  # type: ignore[type-arg]
    return [
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
    ]


def upgrade() -> None:
    countries = op.create_table(
        "geo_countries",
        sa.Column("iso2", sa.String(2), nullable=False),
        sa.Column("iso3", sa.String(3), nullable=False),
        sa.Column("numeric_code", sa.String(3), nullable=True),
        sa.Column("name", sa.String(150), nullable=False),
        sa.Column("official_name", sa.String(200), nullable=True),
        sa.Column("capital", sa.String(120), nullable=True),
        sa.Column("continent", sa.String(40), nullable=False),
        sa.Column("subregion", sa.String(60), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("bbox", sa.JSON(), nullable=True),
        sa.Column("area_km2", sa.Float(), nullable=True),
        sa.Column("landlocked", sa.Boolean(), nullable=False),
        sa.Column("borders", sa.JSON(), nullable=False),
        sa.Column("calling_codes", sa.JSON(), nullable=False),
        sa.Column("currencies", sa.JSON(), nullable=False),
        sa.Column("languages", sa.JSON(), nullable=False),
        sa.Column("tlds", sa.JSON(), nullable=False),
        sa.Column("timezones", sa.JSON(), nullable=False),
        sa.Column("mcc_codes", sa.JSON(), nullable=False),
        sa.Column("independent", sa.Boolean(), nullable=True),
        sa.Column("un_member", sa.Boolean(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("is_popular", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("legacy_id", sa.String(64), nullable=True),
        *_ts(),
        sa.PrimaryKeyConstraint("iso2", name="pk_geo_countries"),
        sa.UniqueConstraint("iso3", name="uq_geo_countries_iso3"),
    )
    op.create_index("ix_geo_countries_continent", "geo_countries", ["continent"])
    op.create_index("ix_geo_countries_legacy_id", "geo_countries", ["legacy_id"])

    regions = op.create_table(
        "geo_regions",
        sa.Column("id", sa.BINARY(16), nullable=False),
        sa.Column("code", sa.String(40), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("translations", sa.JSON(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("icon", sa.String(40), nullable=True),
        sa.Column("color", sa.String(7), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("legacy_id", sa.String(64), nullable=True),
        *_ts(),
        sa.PrimaryKeyConstraint("id", name="pk_geo_regions"),
        sa.UniqueConstraint("code", name="uq_geo_regions_code"),
    )
    op.create_index("ix_geo_regions_legacy_id", "geo_regions", ["legacy_id"])

    members = op.create_table(
        "geo_region_countries",
        sa.Column("region_id", sa.BINARY(16), nullable=False),
        sa.Column("country_iso2", sa.String(2), nullable=False),
        sa.ForeignKeyConstraint(
            ["region_id"], ["geo_regions.id"], ondelete="CASCADE",
            name="fk_geo_region_countries_region_id_geo_regions",
        ),
        sa.ForeignKeyConstraint(
            ["country_iso2"], ["geo_countries.iso2"], ondelete="CASCADE",
            name="fk_geo_region_countries_country_iso2_geo_countries",
        ),
        sa.PrimaryKeyConstraint("region_id", "country_iso2", name="pk_geo_region_countries"),
    )  # fmt: skip
    op.create_index(
        "ix_geo_region_countries_country_iso2", "geo_region_countries", ["country_iso2"]
    )

    now = datetime.now(UTC).replace(tzinfo=None)
    ref = json.loads((DATA / "geo_countries.json").read_text("utf-8"))
    op.bulk_insert(countries, [
        {
            "iso2": c["iso2"], "iso3": c["iso3"], "numeric_code": c["numeric"],
            "name": c["name"], "official_name": c["official_name"], "capital": c["capital"],
            "continent": c["continent"], "subregion": c["subregion"],
            "latitude": c["lat"], "longitude": c["lng"], "bbox": c["bbox"],
            "area_km2": c["area_km2"], "landlocked": c["landlocked"], "borders": c["borders"],
            "calling_codes": c["calling_codes"], "currencies": c["currencies"],
            "languages": c["languages"], "tlds": c["tlds"], "timezones": c["timezones"],
            "mcc_codes": [], "independent": c["independent"], "un_member": c["un_member"],
            # Antarctica and uninhabited islands are kept for completeness but not for sale.
            "is_active": c["continent"] != "Antarctica", "is_popular": False, "notes": None,
            "legacy_id": None, "created_at": now, "updated_at": now,
        }
        for c in ref
    ])  # fmt: skip

    region_rows, member_rows = [], []
    for r in json.loads((DATA / "geo_regions.json").read_text("utf-8")):
        rid = uuid.uuid4().bytes
        region_rows.append({
            "id": rid, "code": r["code"], "name": r["name"], "translations": r["translations"],
            "kind": r["kind"], "description": r["description"], "icon": r["icon"],
            "color": r["color"], "is_active": True, "sort_order": r["sort_order"],
            "legacy_id": None, "created_at": now, "updated_at": now,
        })  # fmt: skip
        member_rows += [{"region_id": rid, "country_iso2": iso2} for iso2 in r["countries"]]
    op.bulk_insert(regions, region_rows)
    op.bulk_insert(members, member_rows)

    # Menu: a Master data module between Partners and Developers.
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    mid = uuid.uuid4().bytes
    label, icon, hint = MENU_MODULE
    rows = [{
        "id": mid, "parent_id": None, "label": label, "route_path": None, "icon": icon,
        "hint": hint, "permission": None, "sequence": 25, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }]  # fmt: skip
    for j, (plabel, route, picon, phint) in enumerate(MENU_PAGES):
        rows.append({
            "id": uuid.uuid4().bytes, "parent_id": mid, "label": plabel, "route_path": route,
            "icon": picon, "hint": phint, "permission": "masters.view", "sequence": (j + 1) * 10,
            "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
        })  # fmt: skip
    op.bulk_insert(menu, rows)


def downgrade() -> None:
    routes = ", ".join(f"'{r}'" for _, r, _, _ in MENU_PAGES)
    op.execute(
        "DELETE m FROM menu_items m JOIN menu_items p ON p.parent_id = m.id "
        f"WHERE p.route_path IN ({routes}) AND p.is_system = 1"
    )  # the module row; its pages go with it (ON DELETE CASCADE)
    op.execute(f"DELETE FROM menu_items WHERE route_path IN ({routes}) AND is_system = 1")  # noqa: S608
    op.drop_table("geo_region_countries")
    op.drop_table("geo_regions")
    op.drop_table("geo_countries")
