"""The project's current cut for its trackers (fork).

Revision ID: d6e8f0a2b4c6
Revises: 4cc3f80c98ca
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "d6e8f0a2b4c6"
down_revision: Union[str, Sequence[str], None] = "4cc3f80c98ca"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("vfx_settings", sa.Column("current_cut_asset_id", postgresql.UUID(as_uuid=True), nullable=True))


def downgrade() -> None:
    op.drop_column("vfx_settings", "current_cut_asset_id")
