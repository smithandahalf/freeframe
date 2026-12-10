"""add upload_links

Public links that let anyone send files into one folder of a project.

Revision ID: c2e4a6b8d0f1
Revises: b9d3f5a7c1e4
Create Date: 2026-12-09

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c2e4a6b8d0f1'
down_revision: Union[str, Sequence[str], None] = 'b9d3f5a7c1e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'upload_links',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('folder_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('folders.id', ondelete='CASCADE'), nullable=True),
        sa.Column('token', sa.String(64), nullable=False),
        sa.Column('title', sa.String(255), nullable=False),
        sa.Column('message', sa.Text(), nullable=True),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('is_enabled', sa.Boolean(), nullable=False, server_default='true'),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('upload_count', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('last_upload_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_upload_links_project_id', 'upload_links', ['project_id'])
    op.create_index('ix_upload_links_token', 'upload_links', ['token'], unique=True)


def downgrade() -> None:
    op.drop_index('ix_upload_links_token', table_name='upload_links')
    op.drop_index('ix_upload_links_project_id', table_name='upload_links')
    op.drop_table('upload_links')
