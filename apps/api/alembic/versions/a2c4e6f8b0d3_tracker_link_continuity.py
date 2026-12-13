"""Tracker links can show the continuity

tracker_links.include_continuity.

Revision ID: a2c4e6f8b0d3
Revises: f1e3a5c7d9b2
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a2c4e6f8b0d3'
down_revision: Union[str, Sequence[str], None] = 'f1e3a5c7d9b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('tracker_links', sa.Column('include_continuity', sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column('tracker_links', 'include_continuity')
