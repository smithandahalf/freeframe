"""Every AAF import kept, for cut history

edit_import_snapshots, filled with the imports there are now.

Revision ID: f3e5a7c9b1d4
Revises: e2d4f6a8b0c3
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'f3e5a7c9b1d4'
down_revision: Union[str, Sequence[str], None] = 'e2d4f6a8b0c3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'edit_import_snapshots',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('asset_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('assets.id', ondelete='CASCADE'), nullable=False),
        sa.Column('version_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('asset_versions.id', ondelete='SET NULL'), nullable=True),
        sa.Column('file_name', sa.String(500), nullable=False, server_default=''),
        sa.Column('sequence_name', sa.String(500), nullable=False, server_default=''),
        sa.Column('fps', sa.Integer(), nullable=False, server_default='24'),
        sa.Column('start_frame', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('reels', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('tracks', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('uses', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('shots', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_edit_import_snapshots_project_id', 'edit_import_snapshots', ['project_id'])
    op.create_index('ix_edit_import_snapshots_asset_id', 'edit_import_snapshots', ['asset_id'])
    op.create_index('ix_edit_import_snapshots_created_at', 'edit_import_snapshots', ['created_at'])
    # The imports there are now become each cut's first entry.
    op.execute("""
        INSERT INTO edit_import_snapshots
            (id, project_id, asset_id, version_id, file_name, sequence_name, fps, start_frame,
             reels, tracks, uses, shots, created_by, created_at)
        SELECT gen_random_uuid(), e.project_id, e.asset_id,
               (SELECT v.id FROM asset_versions v WHERE v.asset_id = e.asset_id AND v.deleted_at IS NULL
                ORDER BY v.version_number DESC LIMIT 1),
               e.file_name, e.sequence_name, e.fps, e.start_frame,
               e.reels, e.tracks, e.uses, e.shots, e.created_by, e.updated_at
        FROM edit_imports e
    """)


def downgrade() -> None:
    op.drop_table('edit_import_snapshots')
