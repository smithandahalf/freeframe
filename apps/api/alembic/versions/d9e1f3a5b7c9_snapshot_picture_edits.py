"""cut history: the picture edit from the cut compared with, kept (fork)

Revision ID: d9e1f3a5b7c9
Revises: c8d0e2f4a6b8
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "d9e1f3a5b7c9"
down_revision = "c8d0e2f4a6b8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("picture_edits", postgresql.JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "picture_edits")
