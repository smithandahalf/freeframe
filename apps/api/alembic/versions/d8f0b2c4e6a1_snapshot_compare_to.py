"""What each cut is compared with (fork).

Revision ID: d8f0b2c4e6a1
Revises: c7e9a1d3f5b8
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "d8f0b2c4e6a1"
down_revision: Union[str, Sequence[str], None] = "c7e9a1d3f5b8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("compare_to", sa.String(length=40), nullable=True))


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "compare_to")
