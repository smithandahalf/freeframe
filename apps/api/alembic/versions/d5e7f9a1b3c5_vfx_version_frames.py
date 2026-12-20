"""vfx deliveries: the file's own frame count and start timecode, and a head set by hand (fork)

Revision ID: d5e7f9a1b3c5
Revises: c4d6e8f0a2b4
"""
from alembic import op
import sqlalchemy as sa

revision = "d5e7f9a1b3c5"
down_revision = "c4d6e8f0a2b4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("vfx_versions", sa.Column("frame_count", sa.Integer(), nullable=True))
    op.add_column("vfx_versions", sa.Column("start_tc", sa.String(20), nullable=True))
    op.add_column("vfx_versions", sa.Column("probed", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("vfx_versions", sa.Column("head_frames", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("vfx_versions", "head_frames")
    op.drop_column("vfx_versions", "probed")
    op.drop_column("vfx_versions", "start_tc")
    op.drop_column("vfx_versions", "frame_count")
