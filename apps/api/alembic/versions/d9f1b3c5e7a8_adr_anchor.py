"""ADR lines remember their picture, to follow recuts (fork).

Revision ID: d9f1b3c5e7a8
Revises: c8e0a2b4d6f7
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "d9f1b3c5e7a8"
down_revision: Union[str, Sequence[str], None] = "c8e0a2b4d6f7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("adr_lines", sa.Column("anchor", postgresql.JSONB(), nullable=True))
    op.add_column("adr_lines", sa.Column("check", sa.String(200), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("adr_lines", "check")
    op.drop_column("adr_lines", "anchor")
