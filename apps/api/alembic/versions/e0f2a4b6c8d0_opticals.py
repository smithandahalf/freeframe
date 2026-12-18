"""opticals: effects and transitions on the picture, kept from the AAF (fork)

Revision ID: e0f2a4b6c8d0
Revises: d9e1f3a5b7c9
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "e0f2a4b6c8d0"
down_revision = "d9e1f3a5b7c9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("edit_imports", "edit_import_snapshots"):
        op.add_column(table, sa.Column("opticals", postgresql.JSONB(), nullable=False, server_default="[]"))


def downgrade() -> None:
    for table in ("edit_imports", "edit_import_snapshots"):
        op.drop_column(table, "opticals")
