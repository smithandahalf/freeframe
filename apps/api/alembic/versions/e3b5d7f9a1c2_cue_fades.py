"""music cue fades (fork)

Revision ID: e3b5d7f9a1c2
Revises: d8f0b2c4e6a1
"""
from alembic import op
import sqlalchemy as sa

revision = "e3b5d7f9a1c2"
down_revision = "d8f0b2c4e6a1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("music_cues", sa.Column("fade_in", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("music_cues", sa.Column("fade_out", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("music_cues", "fade_out")
    op.drop_column("music_cues", "fade_in")
