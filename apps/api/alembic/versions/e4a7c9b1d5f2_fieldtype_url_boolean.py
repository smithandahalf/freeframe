"""metadata field types url and boolean

The API schema has always offered "url" and "boolean" field types, but the
database enum did not have them, so creating one failed. Downgrade is a no-op:
PostgreSQL cannot drop an enum value without rebuilding the type.

Revision ID: e4a7c9b1d5f2
Revises: d3f6b8a4c0e1
Create Date: 2026-12-08

"""
from typing import Sequence, Union

from alembic import op


revision: str = 'e4a7c9b1d5f2'
down_revision: Union[str, Sequence[str], None] = 'd3f6b8a4c0e1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE fieldtype ADD VALUE IF NOT EXISTS 'url'")
        op.execute("ALTER TYPE fieldtype ADD VALUE IF NOT EXISTS 'boolean'")


def downgrade() -> None:
    pass
