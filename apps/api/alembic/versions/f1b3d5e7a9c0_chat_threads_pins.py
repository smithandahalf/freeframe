"""Chat: threads and pins (fork).

Revision ID: f1b3d5e7a9c0
Revises: e0a2c4d6f8b9
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "f1b3d5e7a9c0"
down_revision: Union[str, Sequence[str], None] = "e0a2c4d6f8b9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("chat_messages", sa.Column("thread_id", postgresql.UUID(as_uuid=True),
                                             sa.ForeignKey("chat_messages.id", ondelete="CASCADE"), nullable=True))
    op.create_index("ix_chat_messages_thread_id", "chat_messages", ["thread_id"])
    op.add_column("chat_messages", sa.Column("pinned_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("chat_messages", sa.Column("pinned_by", postgresql.UUID(as_uuid=True),
                                             sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))


def downgrade() -> None:
    op.drop_column("chat_messages", "pinned_by")
    op.drop_column("chat_messages", "pinned_at")
    op.drop_index("ix_chat_messages_thread_id", table_name="chat_messages")
    op.drop_column("chat_messages", "thread_id")
