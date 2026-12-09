"""transcript script

transcripts.script_asset_id: the script document speakers were matched
against. SET NULL when that asset is purged.

Revision ID: d3f6b8a4c0e1
Revises: c1e5a7f3b9d2
Create Date: 2026-12-08

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'd3f6b8a4c0e1'
down_revision: Union[str, Sequence[str], None] = 'c1e5a7f3b9d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('transcripts', sa.Column(
        'script_asset_id', postgresql.UUID(as_uuid=True),
        sa.ForeignKey('assets.id', ondelete='SET NULL'), nullable=True,
    ))


def downgrade() -> None:
    op.drop_column('transcripts', 'script_asset_id')
