"""Tracker links can let the music tab play the cut

Revision ID: e4a6c8e0b2d3
Revises: d2f4a6c8e0b1
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'e4a6c8e0b2d3'
down_revision: Union[str, Sequence[str], None] = 'd2f4a6c8e0b1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('tracker_links', sa.Column('allow_cut', sa.Boolean(), nullable=False, server_default='false'))


def downgrade() -> None:
    op.drop_column('tracker_links', 'allow_cut')
