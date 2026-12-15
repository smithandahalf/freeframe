"""ADR list (fork): adr_lines, and tracker links can show it.

Revision ID: c8e0a2b4d6f7
Revises: b7d9f1a3c5e6
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c8e0a2b4d6f7"
down_revision: Union[str, Sequence[str], None] = "b7d9f1a3c5e6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "adr_lines",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("asset_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("assets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("number", sa.String(40), nullable=False, server_default=""),
        sa.Column("t_in", sa.Float(), nullable=False, server_default="0"),
        sa.Column("t_out", sa.Float(), nullable=False, server_default="0"),
        sa.Column("character", sa.String(200), nullable=False, server_default=""),
        sa.Column("actor", sa.String(200), nullable=False, server_default=""),
        sa.Column("line", sa.Text(), nullable=False, server_default=""),
        sa.Column("reason", sa.String(20), nullable=False, server_default=""),
        sa.Column("scene", sa.String(300), nullable=False, server_default=""),
        sa.Column("status", sa.String(20), nullable=False, server_default="to_record"),
        sa.Column("priority", sa.String(10), nullable=False, server_default="normal"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("thumb_t", sa.Float(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_adr_lines_project_id", "adr_lines", ["project_id"])
    op.create_index("ix_adr_lines_asset_id", "adr_lines", ["asset_id"])
    op.add_column("tracker_links", sa.Column("include_adr", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("tracker_links", "include_adr")
    op.drop_index("ix_adr_lines_asset_id", table_name="adr_lines")
    op.drop_index("ix_adr_lines_project_id", table_name="adr_lines")
    op.drop_table("adr_lines")
