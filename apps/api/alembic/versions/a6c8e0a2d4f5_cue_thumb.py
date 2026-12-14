"""A music cue's chosen thumbnail frame

Revision ID: a6c8e0a2d4f5
Revises: f5b7d9f1c3e4
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a6c8e0a2d4f5'
down_revision: Union[str, Sequence[str], None] = 'f5b7d9f1c3e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('music_cues', sa.Column('thumb_t', sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column('music_cues', 'thumb_t')
