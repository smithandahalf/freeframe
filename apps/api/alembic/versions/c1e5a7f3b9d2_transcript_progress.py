"""transcript progress

transcripts.progress: 0..1 while the Whisper worker sends lines back window
by window.

Revision ID: c1e5a7f3b9d2
Revises: b8d4f0e2a3c5
Create Date: 2026-12-08

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'c1e5a7f3b9d2'
down_revision: Union[str, Sequence[str], None] = 'b8d4f0e2a3c5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('transcripts', sa.Column('progress', sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column('transcripts', 'progress')
