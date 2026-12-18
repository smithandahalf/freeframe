"""tracker links: which tabs can be edited (fork)

Revision ID: a2b4d6f8c0e2
Revises: f1a3c5e7b9d1
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "a2b4d6f8c0e2"
down_revision = "f1a3c5e7b9d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tracker_links", sa.Column("edit_tabs", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("tracker_links", "edit_tabs")
