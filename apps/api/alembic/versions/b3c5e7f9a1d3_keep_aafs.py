"""cuts: the imported AAF file kept on the server (fork)

Revision ID: b3c5e7f9a1d3
Revises: a2b4d6f8c0e2
"""
from alembic import op
import sqlalchemy as sa

revision = "b3c5e7f9a1d3"
down_revision = "a2b4d6f8c0e2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("edit_imports", "edit_import_snapshots"):
        op.add_column(table, sa.Column("aaf_key", sa.String(1000), nullable=True))


def downgrade() -> None:
    for table in ("edit_imports", "edit_import_snapshots"):
        op.drop_column(table, "aaf_key")
