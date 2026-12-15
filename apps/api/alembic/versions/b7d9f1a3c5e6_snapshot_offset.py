"""each cut in the history keeps its own picture sync (fork)

Revision ID: b7d9f1a3c5e6
Revises: a6c8e0a2d4f5
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "b7d9f1a3c5e6"
down_revision: Union[str, Sequence[str], None] = "a6c8e0a2d4f5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("edit_import_snapshots", sa.Column("frame_offset", sa.Integer(), nullable=True))
    # The newest cut of each video takes the sync already set on it.
    op.execute("""
        UPDATE edit_import_snapshots s SET frame_offset = i.frame_offset
        FROM edit_imports i
        WHERE i.asset_id = s.asset_id AND i.frame_offset IS NOT NULL
          AND s.id = (SELECT s2.id FROM edit_import_snapshots s2 WHERE s2.asset_id = s.asset_id
                      ORDER BY s2.created_at DESC LIMIT 1)
    """)


def downgrade() -> None:
    op.drop_column("edit_import_snapshots", "frame_offset")
