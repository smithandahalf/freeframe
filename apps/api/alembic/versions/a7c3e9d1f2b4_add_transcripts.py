"""add transcripts

One speech-to-text transcript per asset version, written by the Whisper
worker's callback. version_id cascades so the retention purge's bulk DELETE of
a version takes its transcript along.

Revision ID: a7c3e9d1f2b4
Revises: f236700f0707
Create Date: 2026-12-08

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'a7c3e9d1f2b4'
down_revision: Union[str, Sequence[str], None] = 'f236700f0707'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    status = postgresql.ENUM('queued', 'ready', 'failed', name='transcriptstatus', create_type=False)
    status.create(op.get_bind(), checkfirst=True)
    op.create_table(
        'transcripts',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('version_id', postgresql.UUID(as_uuid=True),
                  sa.ForeignKey('asset_versions.id', ondelete='CASCADE'), nullable=False),
        sa.Column('status', status, nullable=False, server_default='queued'),
        sa.Column('language', sa.String(16), nullable=True),
        sa.Column('model', sa.String(255), nullable=True),
        sa.Column('segments', postgresql.JSONB(), nullable=True),
        sa.Column('text', sa.Text(), nullable=True),
        sa.Column('error', sa.Text(), nullable=True),
        sa.Column('requested_by', postgresql.UUID(as_uuid=True),
                  sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index('ix_transcripts_version_id', 'transcripts', ['version_id'], unique=True)


def downgrade() -> None:
    op.drop_index('ix_transcripts_version_id', table_name='transcripts')
    op.drop_table('transcripts')
    postgresql.ENUM(name='transcriptstatus').drop(op.get_bind(), checkfirst=True)
