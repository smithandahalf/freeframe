"""merge heads: the fork's cue sheet chain and upstream's non-media uploads

Revision ID: c9f1a3b5d7e9
Revises: b8e0a2c4d6f7, d4a8e1c6b372
Create Date: 2026-12-12

"""
from typing import Sequence, Union


revision: str = 'c9f1a3b5d7e9'
down_revision: Union[str, Sequence[str], None] = ('b8e0a2c4d6f7', 'd4a8e1c6b372')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
