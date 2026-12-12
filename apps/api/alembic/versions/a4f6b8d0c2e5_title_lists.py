"""Titles and credits: the list and its saved versions

Revision ID: a4f6b8d0c2e5
Revises: f3e5a7c9b1d4
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'a4f6b8d0c2e5'
down_revision: Union[str, Sequence[str], None] = 'f3e5a7c9b1d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'title_lists',
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('doc', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('rev', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('updated_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        'title_list_versions',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('label', sa.String(200), nullable=False, server_default=''),
        sa.Column('cut_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('edit_import_snapshots.id', ondelete='SET NULL'), nullable=True),
        sa.Column('doc', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_title_list_versions_project_id', 'title_list_versions', ['project_id'])


def downgrade() -> None:
    op.drop_table('title_list_versions')
    op.drop_table('title_lists')
