"""Merge upstream's share link previews (#506, #724) into the fork's chain.

Revision ID: c7e9a1d3f5b8
Revises: f1a3c5e7b9d2, b6f1d8a3c5e7
"""
from typing import Sequence, Union

revision: str = "c7e9a1d3f5b8"
down_revision: Union[str, Sequence[str], None] = ("f1a3c5e7b9d2", "b6f1d8a3c5e7")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
