"""music cues and VFX shots from an AAF

edit_imports, music_sources, music_cues.

Revision ID: f6c8e0a2b4d5
Revises: e5b7d9f1a3c4
Create Date: 2026-12-11

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'f6c8e0a2b4d5'
down_revision: Union[str, Sequence[str], None] = 'e5b7d9f1a3c4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'edit_imports',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('asset_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('assets.id', ondelete='CASCADE'), nullable=False, unique=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('file_name', sa.String(500), nullable=False),
        sa.Column('sequence_name', sa.String(500), nullable=False, server_default=''),
        sa.Column('fps', sa.Integer(), nullable=False, server_default='24'),
        sa.Column('start_frame', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('reels', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('tracks', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('uses', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('shots', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index('ix_edit_imports_project_id', 'edit_imports', ['project_id'])
    op.create_table(
        'music_sources',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('source_name', sa.String(500), nullable=False),
        sa.Column('title', sa.String(500), nullable=False, server_default=''),
        sa.Column('composer', sa.String(500), nullable=False, server_default=''),
        sa.Column('publisher', sa.String(500), nullable=False, server_default=''),
        sa.Column('pro', sa.String(200), nullable=False, server_default=''),
        sa.Column('license_status', sa.String(100), nullable=False, server_default=''),
        sa.Column('notes', sa.Text(), nullable=False, server_default=''),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('project_id', 'source_name', name='uq_music_sources_project_source'),
    )
    op.create_index('ix_music_sources_project_id', 'music_sources', ['project_id'])
    op.create_table(
        'music_cues',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('asset_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('assets.id', ondelete='CASCADE'), nullable=False),
        sa.Column('cue_number', sa.String(20), nullable=False),
        sa.Column('reel', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('position', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('source_name', sa.String(500), nullable=False),
        sa.Column('record_in', sa.Integer(), nullable=False),
        sa.Column('record_out', sa.Integer(), nullable=False),
        sa.Column('usage', sa.String(50), nullable=False, server_default=''),
        sa.Column('notes', sa.Text(), nullable=False, server_default=''),
        sa.Column('needs_review', sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index('ix_music_cues_asset_id', 'music_cues', ['asset_id'])


def downgrade() -> None:
    op.drop_index('ix_music_cues_asset_id', table_name='music_cues')
    op.drop_table('music_cues')
    op.drop_index('ix_music_sources_project_id', table_name='music_sources')
    op.drop_table('music_sources')
    op.drop_index('ix_edit_imports_project_id', table_name='edit_imports')
    op.drop_table('edit_imports')
