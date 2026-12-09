"""add documents (PDF review)

New asset and file type `document`, and media_files.page_count for the pages
a PDF version was rendered to.

ALTER TYPE ... ADD VALUE cannot be undone in PostgreSQL short of rebuilding
the type, so downgrade drops only the column; the enum keeps the value, which
nothing reads once no row uses it.

Revision ID: b8d4f0e2a3c5
Revises: a7c3e9d1f2b4
Create Date: 2026-12-08

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b8d4f0e2a3c5'
down_revision: Union[str, Sequence[str], None] = 'a7c3e9d1f2b4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # ADD VALUE may not run inside the migration's transaction on older
    # servers; an autocommit block makes it safe everywhere.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE assettype ADD VALUE IF NOT EXISTS 'document'")
        op.execute("ALTER TYPE filetype ADD VALUE IF NOT EXISTS 'document'")
    op.add_column('media_files', sa.Column('page_count', sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column('media_files', 'page_count')
