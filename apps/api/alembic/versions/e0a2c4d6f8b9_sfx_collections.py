"""Sound effects: collections, and who wrote a sound's tags (fork).

Revision ID: e0a2c4d6f8b9
Revises: d9f1b3c5e7a8
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "e0a2c4d6f8b9"
down_revision: Union[str, Sequence[str], None] = "d9f1b3c5e7a8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sfx_files", sa.Column("tagged_by", sa.String(20), nullable=False, server_default=""))
    op.create_table(
        "sfx_collections",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("shared", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_sfx_collections_owner_id", "sfx_collections", ["owner_id"])
    op.create_table(
        "sfx_collection_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("collection_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sfx_collections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("file_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sfx_files.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_sfx_collection_items_collection_id", "sfx_collection_items", ["collection_id"])


def downgrade() -> None:
    op.drop_index("ix_sfx_collection_items_collection_id", table_name="sfx_collection_items")
    op.drop_table("sfx_collection_items")
    op.drop_index("ix_sfx_collections_owner_id", table_name="sfx_collections")
    op.drop_table("sfx_collections")
    op.drop_column("sfx_files", "tagged_by")
