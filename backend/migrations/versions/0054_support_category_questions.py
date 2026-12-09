"""support categories: what the chatbot asks before raising a complaint

`support_categories.questions` (JSON list of strings) holds the questions the chatbot asks a
verified customer before it shows them the complaint it wrote and raises the ticket. Empty means
the built-in questions for the category's kind (services/service_care.QUESTIONS).

Revision ID: 0054
Revises: 0053
Create Date: 2026-12-09 11:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0054"
down_revision: str | None = "0053"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("support_categories", sa.Column("questions", sa.JSON(), nullable=True))
    op.execute("UPDATE support_categories SET questions = JSON_ARRAY() WHERE questions IS NULL")
    op.alter_column("support_categories", "questions", existing_type=sa.JSON(), nullable=False)


def downgrade() -> None:
    op.drop_column("support_categories", "questions")
