"""Linked logins; reseller-only custom plans

partner_catalogue_bundles.reseller_id: a bundle made for one reseller only (Give plans > New
custom plan). It lives in the parent's catalogue but not in its bundle list, shop or promotions.

A partner's admin may also run a reseller account: the reseller gets its own user row with the
same email, linked to the main one (users.login_user_id). People sign in with the main row
(password, 2FA) and switch between the accounts. Emails stay unique among main sign-ins;
a linked row is unique per account.

Revision ID: 0077
Revises: 0076
Create Date: 2026-12-13 15:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0077"
down_revision: str | None = "0076"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("login_user_id", sa.BINARY(16), nullable=True))
    op.create_foreign_key(
        "fk_users_login_user_id_users",
        "users",
        "users",
        ["login_user_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index("ix_users_login_user_id", "users", ["login_user_id"])
    op.create_index("ix_users_email", "users", ["email"])
    op.drop_constraint("uq_users_email", "users", type_="unique")
    op.create_unique_constraint("uq_users_tenant_email", "users", ["tenant_id", "email"])
    op.add_column(
        "partner_catalogue_bundles", sa.Column("reseller_id", sa.BINARY(16), nullable=True)
    )
    op.create_index(
        "ix_partner_catalogue_bundles_reseller_id", "partner_catalogue_bundles", ["reseller_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_partner_catalogue_bundles_reseller_id", "partner_catalogue_bundles")
    op.drop_column("partner_catalogue_bundles", "reseller_id")
    op.drop_constraint("uq_users_tenant_email", "users", type_="unique")
    op.execute("DELETE FROM users WHERE login_user_id IS NOT NULL")
    op.create_unique_constraint("uq_users_email", "users", ["email"])
    op.drop_index("ix_users_email", "users")
    op.drop_constraint("fk_users_login_user_id_users", "users", type_="foreignkey")
    op.drop_index("ix_users_login_user_id", "users")
    op.drop_column("users", "login_user_id")
