"""VFX tracker: hide shots, handles, the project's own columns

vfx_shot_info.hidden, vfx_shot_info.extra, vfx_settings.

Revision ID: e2d4f6a8b0c3
Revises: d0b2c4e6f8a1
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'e2d4f6a8b0c3'
down_revision: Union[str, Sequence[str], None] = 'd0b2c4e6f8a1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('vfx_shot_info', sa.Column('hidden', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('vfx_shot_info', sa.Column('handles', sa.Integer(), nullable=True))
    op.add_column('vfx_shot_info', sa.Column('extra', postgresql.JSONB(), nullable=False, server_default='{}'))
    op.create_table(
        'vfx_settings',
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('columns', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('handles', sa.Integer(), nullable=False, server_default='8'),
    )


def downgrade() -> None:
    op.drop_table('vfx_settings')
    op.drop_column('vfx_shot_info', 'extra')
    op.drop_column('vfx_shot_info', 'handles')
    op.drop_column('vfx_shot_info', 'hidden')
