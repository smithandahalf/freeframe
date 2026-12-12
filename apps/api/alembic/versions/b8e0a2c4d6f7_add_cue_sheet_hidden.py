"""cue sheet: music and cues taken off by hand

music_cues.hidden (one use), music_sources.hidden (that music everywhere).

Revision ID: b8e0a2c4d6f7
Revises: a7d9f1b3c5e6
Create Date: 2026-12-11

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b8e0a2c4d6f7'
down_revision: Union[str, Sequence[str], None] = 'a7d9f1b3c5e6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('music_cues', sa.Column('hidden', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('music_sources', sa.Column('hidden', sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column('music_sources', 'hidden')
    op.drop_column('music_cues', 'hidden')
