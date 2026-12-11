"""Partner business types in three layers (MVNO/Travel, MVNE/Wholesale/Distributor/Enterprise,
Retail) in place of one segment

Existing partners get types from their segment: MVNO stays MVNO, everything else is Travel (what
the platform sold so far), a second-layer segment is kept, and Retail is added for a retail
segment or an account that already has a shop with a template picked (so no shop closes).

Revision ID: 0062
Revises: 0061
Create Date: 2026-12-11 18:00:00
"""

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SECOND = ("mvne", "wholesale", "distributor", "enterprise")
NOT_FOR_RESELLERS = ("mvne", "wholesale", "distributor")


def upgrade() -> None:
    op.add_column("tenant_profiles", sa.Column("business_types", sa.JSON(), nullable=True))
    bind = op.get_bind()
    rows = bind.execute(sa.text(
        "SELECT p.tenant_id, p.segment, t.type, "
        "(SELECT COUNT(*) FROM storefronts s WHERE s.tenant_id = p.tenant_id "
        " AND s.version_id IS NOT NULL) AS shops "
        "FROM tenant_profiles p JOIN tenants t ON t.id = p.tenant_id"
    )).all()  # fmt: skip
    for tid, segment, ttype, shops in rows:
        s = (segment or "").lower()
        types = ["mvno"] if s == "mvno" else ["travel"]
        if s in SECOND and not (ttype == "reseller" and s in NOT_FOR_RESELLERS):
            types.append(s)
        if s == "retail" or shops:
            types.append("retail")
        bind.execute(sa.text("UPDATE tenant_profiles SET business_types = :b WHERE tenant_id = :t"),
                     {"b": json.dumps(types), "t": tid})  # fmt: skip
    op.alter_column("tenant_profiles", "business_types", existing_type=sa.JSON(), nullable=False)


def downgrade() -> None:
    op.drop_column("tenant_profiles", "business_types")
