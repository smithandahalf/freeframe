"""vfx deliveries: comps delivered for VFX shots, with their review (fork)

Revision ID: c4d6e8f0a2b4
Revises: b3c5e7f9a1d3
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "c4d6e8f0a2b4"
down_revision = "b3c5e7f9a1d3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "vfx_versions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("media_asset_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("assets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("shot_id", sa.String(200), nullable=False, server_default=""),
        sa.Column("version", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="review"),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint("media_asset_id", name="uq_vfx_versions_media_asset"),
    )
    op.create_index("ix_vfx_versions_project_id", "vfx_versions", ["project_id"])
    op.create_index("ix_vfx_versions_shot_id", "vfx_versions", ["shot_id"])


def downgrade() -> None:
    op.drop_index("ix_vfx_versions_shot_id", table_name="vfx_versions")
    op.drop_index("ix_vfx_versions_project_id", table_name="vfx_versions")
    op.drop_table("vfx_versions")
