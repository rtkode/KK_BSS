"""One location zone per country per supplier and reseller id

supplier_location_zones: the zone a supplier (Roamability) has for a country under one
reseller id. Catalogues reuse it; the partner's rate card can make or refresh it (a new zone
after a reseller id change). Filled from the zones catalogues already made (the first made per
supplier, reseller id and country).

Revision ID: 0082
Revises: 0081
Create Date: 2026-12-14 15:30:00
"""

import json
import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0082"
down_revision: str | None = "0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "supplier_location_zones",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("supplier_id", sa.String(36), nullable=False),
        sa.Column("reseller_id", sa.String(64), nullable=False),
        sa.Column("country_iso2", sa.String(2), nullable=False),
        sa.Column("zone_id", sa.String(64), nullable=False),
        sa.Column("zone_name", sa.String(200), nullable=True),
        sa.Column("request", sa.JSON, nullable=True),
        sa.Column("response", sa.JSON, nullable=True),
        sa.Column("created_by", sa.String(254), nullable=True),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
        sa.UniqueConstraint("supplier_id", "reseller_id", "country_iso2", name="uq_supplier_zone"),
    )
    conn = op.get_bind()
    rows = conn.execute(sa.text(
        "SELECT supplier_id, area_key, zone_id, zone_name, request, response, created_by, "
        "created_at, updated_at FROM catalogue_supplier_zones "
        "WHERE supplier_id IS NOT NULL ORDER BY created_at"
    )).fetchall()  # fmt: skip
    seen: set[tuple[str, str, str]] = set()
    s36, s64 = sa.String(36), sa.String(64)
    table = sa.table(
        "supplier_location_zones",
        sa.column("id", s36), sa.column("supplier_id", s36), sa.column("reseller_id", s64),
        sa.column("country_iso2", sa.String(2)), sa.column("zone_id", s64),
        sa.column("zone_name", sa.String(200)), sa.column("request", sa.JSON),
        sa.column("response", sa.JSON), sa.column("created_by", sa.String(254)),
        sa.column("created_at", sa.DateTime), sa.column("updated_at", sa.DateTime),
    )  # fmt: skip
    out = []
    for r in rows:
        req = r.request
        if isinstance(req, str):
            req = json.loads(req)
        req = req or {}
        rid = req.get("resellerId")
        if req.get("reused") or rid in (None, "") or len(r.area_key or "") != 2:
            continue
        key = (r.supplier_id, str(rid), r.area_key)
        if key in seen:
            continue
        seen.add(key)
        resp = r.response
        if isinstance(resp, str):
            resp = json.loads(resp)
        out.append({
            "id": str(uuid.uuid4()), "supplier_id": r.supplier_id, "reseller_id": str(rid),
            "country_iso2": r.area_key, "zone_id": r.zone_id, "zone_name": r.zone_name,
            "request": req, "response": resp, "created_by": r.created_by,
            "created_at": r.created_at, "updated_at": r.updated_at,
        })  # fmt: skip
    if out:
        op.bulk_insert(table, out)


def downgrade() -> None:
    op.drop_table("supplier_location_zones")
