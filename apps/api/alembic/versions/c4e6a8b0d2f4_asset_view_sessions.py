"""Watch history: one row per sitting

Revision ID: c4e6a8b0d2f4
Revises: b3d5f7a9c1e2
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c4e6a8b0d2f4'
down_revision: Union[str, Sequence[str], None] = 'b3d5f7a9c1e2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'asset_view_sessions',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('view_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('asset_views.id', ondelete='CASCADE'), nullable=False),
        sa.Column('started_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('last_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('start_position', sa.Float(), nullable=False, server_default='0'),
        sa.Column('last_position', sa.Float(), nullable=False, server_default='0'),
        sa.Column('played_seconds', sa.Float(), nullable=False, server_default='0'),
        sa.Column('ranges', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('seeks', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('reports', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('device', sa.String(120), nullable=True),
    )
    op.create_index('ix_asset_view_sessions_view_id', 'asset_view_sessions', ['view_id'])


def downgrade() -> None:
    op.drop_table('asset_view_sessions')
