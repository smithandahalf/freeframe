"""music: temp and master files for each piece of music (fork)

Revision ID: f1a3c5e7b9d1
Revises: e0f2a4b6c8d0
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f1a3c5e7b9d1"
down_revision = "e0f2a4b6c8d0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("music_sources", sa.Column("files", postgresql.JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    op.drop_column("music_sources", "files")
