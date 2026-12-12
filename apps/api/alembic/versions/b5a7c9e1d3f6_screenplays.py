"""Screenplays written in FreeFrame, and their saved drafts

Revision ID: b5a7c9e1d3f6
Revises: a4f6b8d0c2e5
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'b5a7c9e1d3f6'
down_revision: Union[str, Sequence[str], None] = 'a4f6b8d0c2e5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'screenplays',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('project_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('title', sa.String(300), nullable=False, server_default='Untitled'),
        sa.Column('doc', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('rev', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('updated_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_screenplays_project_id', 'screenplays', ['project_id'])
    op.create_table(
        'screenplay_versions',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('screenplay_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('screenplays.id', ondelete='CASCADE'), nullable=False),
        sa.Column('label', sa.String(200), nullable=False, server_default=''),
        sa.Column('doc', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_screenplay_versions_screenplay_id', 'screenplay_versions', ['screenplay_id'])


def downgrade() -> None:
    op.drop_table('screenplay_versions')
    op.drop_table('screenplays')
