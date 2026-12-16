"""When each cut's AAF was last imported (fork).

A cut keeps its place in the history (created_at) when its AAF is imported
again; imported_at says when that was.

Revision ID: f1a3c5e7b9d2
Revises: e7f9a1b3c5d7
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "f1a3c5e7b9d2"
down_revision: Union[str, Sequence[str], None] = "e7f9a1b3c5d7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("imported_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "imported_at")
