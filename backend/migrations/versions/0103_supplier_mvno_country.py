"""MVNO suppliers: the one country they operate in

suppliers.mvno_country: every MVNO package of the supplier is for this country. Filled in for
suppliers whose packages are all for the same single country; the others choose it in the setup's
fourth step.

Revision ID: 0103
Revises: 0101
Create Date: 2026-12-26 08:30:00
"""

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0103"
down_revision: str | None = "0101"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has() -> bool:
    cols = sa.inspect(op.get_bind()).get_columns("suppliers")
    return "mvno_country" in {c["name"] for c in cols}


def upgrade() -> None:
    if not _has():
        op.add_column("suppliers", sa.Column("mvno_country", sa.String(2), nullable=True))
    db = op.get_bind()
    found: dict[str, set[tuple[str, ...]]] = {}
    for sid, raw in db.execute(sa.text("SELECT supplier_id, countries FROM mvno_packages")):
        codes = json.loads(raw) if isinstance(raw, str | bytes) else raw
        found.setdefault(sid, set()).add(tuple(codes or ()))
    for sid, places in found.items():
        only = next(iter(places))
        if len(places) == 1 and len(only) == 1:
            db.execute(
                sa.text("UPDATE suppliers SET mvno_country = :c, updated_at = updated_at"
                        " WHERE id = :s AND mvno_country IS NULL"),
                {"c": only[0], "s": sid},
            )  # fmt: skip


def downgrade() -> None:
    if _has():
        op.drop_column("suppliers", "mvno_country")
