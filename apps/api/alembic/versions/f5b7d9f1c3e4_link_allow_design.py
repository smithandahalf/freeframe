"""Tracker links can open the title designer

Revision ID: f5b7d9f1c3e4
Revises: e4a6c8e0b2d3
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'f5b7d9f1c3e4'
down_revision: Union[str, Sequence[str], None] = 'e4a6c8e0b2d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('tracker_links', sa.Column('allow_design', sa.Boolean(), nullable=False, server_default='false'))


def downgrade() -> None:
    op.drop_column('tracker_links', 'allow_design')
