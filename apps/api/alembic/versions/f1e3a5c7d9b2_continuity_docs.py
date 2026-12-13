"""Continuity: a cut's scene list

Revision ID: f1e3a5c7d9b2
Revises: e0d2f4b6c8a1
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'f1e3a5c7d9b2'
down_revision: Union[str, Sequence[str], None] = 'e0d2f4b6c8a1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

U = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        'continuity_docs',
        sa.Column('asset_id', U, sa.ForeignKey('assets.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('project_id', U, sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('version_id', U, sa.ForeignKey('asset_versions.id', ondelete='SET NULL'), nullable=True),
        sa.Column('rows', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('edits', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('scripts', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('built_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_continuity_docs_project_id', 'continuity_docs', ['project_id'])
    op.create_table(
        'continuity_versions',
        sa.Column('id', U, primary_key=True),
        sa.Column('asset_id', U, sa.ForeignKey('assets.id', ondelete='CASCADE'), nullable=False),
        sa.Column('project_id', U, sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('version_id', U, sa.ForeignKey('asset_versions.id', ondelete='SET NULL'), nullable=True),
        sa.Column('version_number', sa.Integer(), nullable=True),
        sa.Column('rows', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('edits', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('scripts', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('built_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_continuity_versions_asset_id', 'continuity_versions', ['asset_id'])


def downgrade() -> None:
    op.drop_table('continuity_versions')
    op.drop_table('continuity_docs')
