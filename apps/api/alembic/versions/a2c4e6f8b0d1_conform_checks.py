"""Conform checks (fork).

Revision ID: a2c4e6f8b0d1
Revises: f1b3d5e7a9c0
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a2c4e6f8b0d1"
down_revision: Union[str, Sequence[str], None] = "f1b3d5e7a9c0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conform_checks",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("asset_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("assets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("version_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("label", sa.String(500), nullable=False, server_default=""),
        sa.Column("other_asset_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("other_version_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="queued"),
        sa.Column("progress", sa.Float(), nullable=False, server_default="0"),
        sa.Column("error", sa.String(500), nullable=False, server_default=""),
        sa.Column("result", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_conform_checks_project_id", "conform_checks", ["project_id"])
    op.create_index("ix_conform_checks_asset_id", "conform_checks", ["asset_id"])


def downgrade() -> None:
    op.drop_index("ix_conform_checks_asset_id", table_name="conform_checks")
    op.drop_index("ix_conform_checks_project_id", table_name="conform_checks")
    op.drop_table("conform_checks")
