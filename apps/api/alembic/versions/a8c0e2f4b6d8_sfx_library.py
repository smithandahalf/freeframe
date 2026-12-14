"""The sound effects library: an index of sound files, and favourites

Revision ID: a8c0e2f4b6d8
Revises: f7b9d1e3a5c7
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'a8c0e2f4b6d8'
down_revision: Union[str, Sequence[str], None] = 'f7b9d1e3a5c7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SEARCH_EXPR = (
    "to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(description,'') || ' ' || coalesce(category,'') || ' ' "
    "|| coalesce(subcategory,'') || ' ' || coalesce(keywords,'') || ' ' || coalesce(library,'') || ' ' || coalesce(folder,''))"
)


def upgrade() -> None:
    op.create_table(
        'sfx_files',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('rel_path', sa.String(2000), nullable=False),
        sa.Column('library', sa.String(300), nullable=False, server_default=''),
        sa.Column('folder', sa.String(1500), nullable=False, server_default=''),
        sa.Column('name', sa.String(500), nullable=False),
        sa.Column('ext', sa.String(10), nullable=False, server_default=''),
        sa.Column('size', sa.BigInteger(), nullable=False, server_default='0'),
        sa.Column('mtime', sa.Float(), nullable=False, server_default='0'),
        sa.Column('duration', sa.Float(), nullable=True),
        sa.Column('sample_rate', sa.Integer(), nullable=True),
        sa.Column('channels', sa.Integer(), nullable=True),
        sa.Column('bits', sa.Integer(), nullable=True),
        sa.Column('description', sa.Text(), nullable=False, server_default=''),
        sa.Column('category', sa.String(100), nullable=False, server_default=''),
        sa.Column('subcategory', sa.String(100), nullable=False, server_default=''),
        sa.Column('keywords', sa.Text(), nullable=False, server_default=''),
        sa.Column('peaks', postgresql.JSONB(), nullable=True),
        sa.Column('search', postgresql.TSVECTOR(), sa.Computed(SEARCH_EXPR, persisted=True)),
        sa.Column('indexed_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('rel_path', name='uq_sfx_files_rel_path'),
    )
    op.create_index('ix_sfx_files_search', 'sfx_files', ['search'], postgresql_using='gin')
    op.create_index('ix_sfx_files_library', 'sfx_files', ['library'])
    op.create_index('ix_sfx_files_category', 'sfx_files', ['category'])
    op.create_table(
        'sfx_favorites',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('file_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('sfx_files.id', ondelete='CASCADE'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('user_id', 'file_id', name='uq_sfx_favorites_user_file'),
    )
    op.create_index('ix_sfx_favorites_user_id', 'sfx_favorites', ['user_id'])


def downgrade() -> None:
    op.drop_table('sfx_favorites')
    op.drop_table('sfx_files')
