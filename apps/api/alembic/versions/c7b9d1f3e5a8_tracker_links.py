"""Tracker links, their collaborators, and the trackers' change log

Revision ID: c7b9d1f3e5a8
Revises: b5a7c9e1d3f6
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c7b9d1f3e5a8'
down_revision: Union[str, Sequence[str], None] = 'b5a7c9e1d3f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

U = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.create_table(
        'tracker_links',
        sa.Column('id', U, primary_key=True),
        sa.Column('project_id', U, sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('asset_id', U, sa.ForeignKey('assets.id', ondelete='CASCADE'), nullable=True),
        sa.Column('token', sa.String(64), nullable=False, unique=True),
        sa.Column('title', sa.String(200), nullable=False, server_default=''),
        sa.Column('include_vfx', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('include_music', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('include_titles', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('show_notes', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('allow_history', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('view_password_hash', sa.String(200), nullable=True),
        sa.Column('edit_enabled', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('edit_password_hash', sa.String(200), nullable=True),
        sa.Column('enabled', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_by', U, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_tracker_links_project_id', 'tracker_links', ['project_id'])
    op.create_index('ix_tracker_links_token', 'tracker_links', ['token'], unique=True)
    op.create_table(
        'tracker_collaborators',
        sa.Column('id', U, primary_key=True),
        sa.Column('link_id', U, sa.ForeignKey('tracker_links.id', ondelete='CASCADE'), nullable=False),
        sa.Column('name', sa.String(80), nullable=False),
        sa.Column('session_hash', sa.String(64), nullable=False, unique=True),
        sa.Column('can_edit', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('revoked', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('edits', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('last_seen_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_tracker_collaborators_link_id', 'tracker_collaborators', ['link_id'])
    op.create_index('ix_tracker_collaborators_session_hash', 'tracker_collaborators', ['session_hash'], unique=True)
    op.create_table(
        'tracker_changes',
        sa.Column('id', U, primary_key=True),
        sa.Column('project_id', U, sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=False),
        sa.Column('area', sa.String(20), nullable=False),
        sa.Column('target', sa.String(500), nullable=False, server_default=''),
        sa.Column('field', sa.String(60), nullable=False, server_default=''),
        sa.Column('old', sa.Text(), nullable=False, server_default=''),
        sa.Column('new', sa.Text(), nullable=False, server_default=''),
        sa.Column('user_id', U, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('collaborator_id', U, sa.ForeignKey('tracker_collaborators.id', ondelete='SET NULL'), nullable=True),
        sa.Column('who', sa.String(200), nullable=False, server_default=''),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_tracker_changes_project_id', 'tracker_changes', ['project_id'])
    op.create_index('ix_tracker_changes_created_at', 'tracker_changes', ['created_at'])


def downgrade() -> None:
    op.drop_table('tracker_changes')
    op.drop_table('tracker_collaborators')
    op.drop_table('tracker_links')
