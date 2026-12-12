"""VFX tracker: what is known about each shot

vfx_shot_info, per project and shot ID.

Revision ID: a7d9f1b3c5e6
Revises: f6c8e0a2b4d5
Create Date: 2026-12-11

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'a7d9f1b3c5e6'
down_revision: Union[str, Sequence[str], None] = 'f6c8e0a2b4d5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'vfx_shot_info',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('shot_id', sa.String(200), nullable=False),
        sa.Column('description', sa.Text(), nullable=False, server_default=''),
        sa.Column('status', sa.String(50), nullable=False, server_default=''),
        sa.Column('vendor', sa.String(200), nullable=False, server_default=''),
        sa.Column('due_date', sa.String(10), nullable=False, server_default=''),
        sa.Column('notes', sa.Text(), nullable=False, server_default=''),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('project_id', 'shot_id', name='uq_vfx_shot_info_project_shot'),
    )
    op.create_index('ix_vfx_shot_info_project_id', 'vfx_shot_info', ['project_id'])


def downgrade() -> None:
    op.drop_index('ix_vfx_shot_info_project_id', table_name='vfx_shot_info')
    op.drop_table('vfx_shot_info')
