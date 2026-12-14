"""Chat: channels, members, invites, guests, messages, reactions

Revision ID: c0e2a4b6d8f0
Revises: b9d1f3a5c7e9
Create Date: 2026-12-14

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'c0e2a4b6d8f0'
down_revision: Union[str, Sequence[str], None] = 'b9d1f3a5c7e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

U = postgresql.UUID(as_uuid=True)
TS = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        'chat_channels',
        sa.Column('id', U, primary_key=True),
        sa.Column('project_id', U, sa.ForeignKey('projects.id', ondelete='CASCADE'), nullable=True),
        sa.Column('kind', sa.String(10), nullable=False, server_default='project'),
        sa.Column('name', sa.String(80), nullable=False, server_default='general'),
        sa.Column('topic', sa.String(300), nullable=False, server_default=''),
        sa.Column('created_by', U, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', TS, server_default=sa.func.now()),
        sa.Column('last_message_at', TS, nullable=True),
        sa.Column('archived_at', TS, nullable=True),
        sa.UniqueConstraint('project_id', 'name', name='uq_chat_channels_project_name'),
    )
    op.create_index('ix_chat_channels_project_id', 'chat_channels', ['project_id'])
    op.create_table(
        'chat_members',
        sa.Column('id', U, primary_key=True),
        sa.Column('channel_id', U, sa.ForeignKey('chat_channels.id', ondelete='CASCADE'), nullable=False),
        sa.Column('user_id', U, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('last_read_at', TS, nullable=True),
        sa.Column('joined_at', TS, server_default=sa.func.now()),
        sa.UniqueConstraint('channel_id', 'user_id', name='uq_chat_members_channel_user'),
    )
    op.create_index('ix_chat_members_channel_id', 'chat_members', ['channel_id'])
    op.create_index('ix_chat_members_user_id', 'chat_members', ['user_id'])
    op.create_table(
        'chat_invites',
        sa.Column('id', U, primary_key=True),
        sa.Column('channel_id', U, sa.ForeignKey('chat_channels.id', ondelete='CASCADE'), nullable=False),
        sa.Column('token', sa.String(64), nullable=False, unique=True),
        sa.Column('label', sa.String(120), nullable=False, server_default=''),
        sa.Column('created_by', U, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', TS, server_default=sa.func.now()),
        sa.Column('revoked_at', TS, nullable=True),
    )
    op.create_index('ix_chat_invites_channel_id', 'chat_invites', ['channel_id'])
    op.create_table(
        'chat_guests',
        sa.Column('id', U, primary_key=True),
        sa.Column('channel_id', U, sa.ForeignKey('chat_channels.id', ondelete='CASCADE'), nullable=False),
        sa.Column('invite_id', U, sa.ForeignKey('chat_invites.id', ondelete='CASCADE'), nullable=False),
        sa.Column('name', sa.String(80), nullable=False),
        sa.Column('email', sa.String(200), nullable=False, server_default=''),
        sa.Column('key_hash', sa.String(64), nullable=False),
        sa.Column('last_read_at', TS, nullable=True),
        sa.Column('created_at', TS, server_default=sa.func.now()),
        sa.Column('removed_at', TS, nullable=True),
    )
    op.create_index('ix_chat_guests_channel_id', 'chat_guests', ['channel_id'])
    op.create_table(
        'chat_messages',
        sa.Column('id', U, primary_key=True),
        sa.Column('channel_id', U, sa.ForeignKey('chat_channels.id', ondelete='CASCADE'), nullable=False),
        sa.Column('user_id', U, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('guest_id', U, sa.ForeignKey('chat_guests.id', ondelete='SET NULL'), nullable=True),
        sa.Column('body', sa.Text(), nullable=False, server_default=''),
        sa.Column('data', postgresql.JSONB(), nullable=False, server_default='{}'),
        sa.Column('created_at', TS, server_default=sa.func.now()),
        sa.Column('edited_at', TS, nullable=True),
        sa.Column('deleted_at', TS, nullable=True),
    )
    op.create_index('ix_chat_messages_channel_created', 'chat_messages', ['channel_id', 'created_at'])
    op.create_table(
        'chat_reactions',
        sa.Column('id', U, primary_key=True),
        sa.Column('message_id', U, sa.ForeignKey('chat_messages.id', ondelete='CASCADE'), nullable=False),
        sa.Column('who', sa.String(40), nullable=False),
        sa.Column('emoji', sa.String(16), nullable=False),
        sa.UniqueConstraint('message_id', 'who', 'emoji', name='uq_chat_reactions_message_who_emoji'),
    )
    op.create_index('ix_chat_reactions_message_id', 'chat_reactions', ['message_id'])


def downgrade() -> None:
    for t in ('chat_reactions', 'chat_messages', 'chat_guests', 'chat_invites', 'chat_members', 'chat_channels'):
        op.drop_table(t)
