"""tracker links: picture changes and cut list (fork)

Revision ID: a6b8c0d2e4f5
Revises: f4c6e8a0b2d3
"""
from alembic import op
import sqlalchemy as sa

revision = "a6b8c0d2e4f5"
down_revision = "f4c6e8a0b2d3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tracker_links", sa.Column("include_changes", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("tracker_links", sa.Column("include_cutlist", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("tracker_links", "include_cutlist")
    op.drop_column("tracker_links", "include_changes")
