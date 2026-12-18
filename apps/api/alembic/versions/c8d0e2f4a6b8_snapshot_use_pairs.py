"""cut history: music and VFX uses paired by hand (fork)

Revision ID: c8d0e2f4a6b8
Revises: b7c9d1e3f5a6
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "c8d0e2f4a6b8"
down_revision = "b7c9d1e3f5a6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("use_pairs", postgresql.JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "use_pairs")
