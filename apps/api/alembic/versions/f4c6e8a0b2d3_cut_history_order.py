"""cut history order (fork)

Revision ID: f4c6e8a0b2d3
Revises: e3b5d7f9a1c2
"""
from alembic import op
import sqlalchemy as sa

revision = "f4c6e8a0b2d3"
down_revision = "e3b5d7f9a1c2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("sort_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "sort_at")
