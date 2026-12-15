"""Merge upstream v1.24 (custom thumbnails, share link defaults) with the fork's chain.

Revision ID: 4cc3f80c98ca
Revises: 8eee7f29cce9, 5d3304e7ce8d
"""
from typing import Sequence, Union

revision: str = "4cc3f80c98ca"
down_revision: Union[str, Sequence[str], None] = ("8eee7f29cce9", "5d3304e7ce8d")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
