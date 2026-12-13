"""Tracker links can play each VFX shot (a clip of it, never the cut)

tracker_links.allow_previews.

Revision ID: e0d2f4b6c8a1
Revises: d9c1e3a5b7f0
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'e0d2f4b6c8a1'
down_revision: Union[str, Sequence[str], None] = 'd9c1e3a5b7f0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('tracker_links', sa.Column('allow_previews', sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column('tracker_links', 'allow_previews')
