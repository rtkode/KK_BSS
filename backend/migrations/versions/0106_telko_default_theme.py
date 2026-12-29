"""telko.lab is the default theme

New accounts start on the telko.lab theme, and the platform's own account moves to it with its
sign-in page and fonts. Partners and resellers that already exist keep their look. What the
platform account had is kept in system_settings, so a downgrade puts it back.

Revision ID: 0106
Revises: 0105
Create Date: 2026-12-29 17:00:00
"""

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0106"
down_revision: str | None = "0105"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

BEFORE = "branding_before_telko"


def _default(theme: str) -> None:
    op.alter_column(
        "branding",
        "theme",
        existing_type=sa.String(20),
        existing_nullable=False,
        server_default=theme,
    )


def upgrade() -> None:
    _default("telko")
    bind = op.get_bind()
    row = bind.execute(
        sa.text(
            "SELECT theme, login_layout, font_body, font_heading FROM branding "
            "WHERE tenant_id IN (SELECT id FROM tenants WHERE parent_id IS NULL)"
        )
    ).first()
    if row is None or row.theme == "telko":
        return
    bind.execute(
        sa.text(
            "REPLACE INTO system_settings (`key`, value, updated_at) "
            "VALUES (:key, :value, UTC_TIMESTAMP(6))"
        ),
        {"key": BEFORE, "value": json.dumps(dict(row._mapping))},
    )
    bind.execute(
        sa.text(
            "UPDATE branding SET theme = 'telko', login_layout = NULL, font_body = NULL, "
            "font_heading = NULL "
            "WHERE tenant_id IN (SELECT id FROM tenants WHERE parent_id IS NULL)"
        )
    )


def downgrade() -> None:
    _default("standard")
    bind = op.get_bind()
    saved = bind.execute(
        sa.text("SELECT value FROM system_settings WHERE `key` = :key"), {"key": BEFORE}
    ).scalar()
    if saved is not None:
        old = json.loads(saved) if isinstance(saved, str) else saved
        bind.execute(
            sa.text(
                "UPDATE branding SET theme = :theme, login_layout = :login_layout, "
                "font_body = :font_body, font_heading = :font_heading "
                "WHERE tenant_id IN (SELECT id FROM tenants WHERE parent_id IS NULL)"
            ),
            old,
        )
        bind.execute(sa.text("DELETE FROM system_settings WHERE `key` = :key"), {"key": BEFORE})
    # Older versions do not know the theme.
    bind.execute(sa.text("UPDATE branding SET theme = 'standard' WHERE theme = 'telko'"))
