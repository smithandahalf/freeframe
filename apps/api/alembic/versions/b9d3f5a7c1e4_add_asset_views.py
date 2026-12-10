"""add asset_views ("Seen by")

One row per person per asset version: who watched it and how far they got.
version_id cascades so the retention purge's bulk DELETE of a version takes its
views along.

Revision ID: b9d3f5a7c1e4
Revises: e4a7c9b1d5f2
Create Date: 2026-12-09

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'b9d3f5a7c1e4'
down_revision: Union[str, Sequence[str], None] = 'e4a7c9b1d5f2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'asset_views',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('version_id', postgresql.UUID(as_uuid=True),
                  sa.ForeignKey('asset_versions.id', ondelete='CASCADE'), nullable=False),
        sa.Column('viewer_key', sa.String(320), nullable=False),
        sa.Column('user_id', postgresql.UUID(as_uuid=True),
                  sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('viewer_name', sa.String(255), nullable=True),
        sa.Column('viewer_email', sa.String(255), nullable=True),
        sa.Column('via_share', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('furthest_seconds', sa.Float(), nullable=False, server_default='0'),
        sa.Column('duration_seconds', sa.Float(), nullable=True),
        sa.Column('sessions', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('first_seen_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('last_seen_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('version_id', 'viewer_key', name='uq_asset_views_version_viewer'),
    )
    op.create_index('ix_asset_views_version_id', 'asset_views', ['version_id'])


def downgrade() -> None:
    op.drop_index('ix_asset_views_version_id', table_name='asset_views')
    op.drop_table('asset_views')
