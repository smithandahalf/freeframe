"""tracker links: transcript (fork)

Revision ID: b7c9d1e3f5a6
Revises: a6b8c0d2e4f5
"""
from alembic import op
import sqlalchemy as sa

revision = "b7c9d1e3f5a6"
down_revision = "a6b8c0d2e4f5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tracker_links", sa.Column("include_transcript", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("tracker_links", "include_transcript")
