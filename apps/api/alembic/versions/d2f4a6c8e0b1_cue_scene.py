"""A music cue's scene description

Revision ID: d2f4a6c8e0b1
Revises: c0e2a4b6d8f0
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd2f4a6c8e0b1'
down_revision: Union[str, Sequence[str], None] = 'c0e2a4b6d8f0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('music_cues', sa.Column('scene', sa.String(500), nullable=False, server_default=''))


def downgrade() -> None:
    op.drop_column('music_cues', 'scene')
