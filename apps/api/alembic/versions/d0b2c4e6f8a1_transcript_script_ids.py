"""transcripts matched against several scripts

transcripts.script_asset_ids.

Revision ID: d0b2c4e6f8a1
Revises: c9f1a3b5d7e9
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'd0b2c4e6f8a1'
down_revision: Union[str, Sequence[str], None] = 'c9f1a3b5d7e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('transcripts', sa.Column('script_asset_ids', postgresql.JSONB(), nullable=False, server_default='[]'))


def downgrade() -> None:
    op.drop_column('transcripts', 'script_asset_ids')
