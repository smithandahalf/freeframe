"""Picture clips on each cut in the history, for the picture change list

edit_import_snapshots.picture: as edit_imports.picture, kept per cut.

Revision ID: e6a8c0d2f4b6
Revises: d5f7b9c1e3a5
Create Date: 2026-12-13

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'e6a8c0d2f4b6'
down_revision: Union[str, Sequence[str], None] = 'd5f7b9c1e3a5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('edit_import_snapshots', sa.Column('picture', postgresql.JSONB(), nullable=False, server_default='[]'))
    # The cut each video's import still holds: its picture is known.
    op.execute("""
        UPDATE edit_import_snapshots s SET picture = i.picture
        FROM edit_imports i
        WHERE i.asset_id = s.asset_id
          AND s.created_at = (SELECT max(created_at) FROM edit_import_snapshots WHERE asset_id = s.asset_id)
    """)


def downgrade() -> None:
    op.drop_column('edit_import_snapshots', 'picture')
