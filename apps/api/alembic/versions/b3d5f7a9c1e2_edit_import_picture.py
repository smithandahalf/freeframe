"""Picture clips and their sources, for VFX pulls

edit_imports.picture: every clip on the AAF's picture tracks with its master
clip, tape/source file and source timecode.

Revision ID: b3d5f7a9c1e2
Revises: a2c4e6f8b0d3
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'b3d5f7a9c1e2'
down_revision: Union[str, Sequence[str], None] = 'a2c4e6f8b0d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('edit_imports', sa.Column('picture', postgresql.JSONB(), nullable=False, server_default='[]'))


def downgrade() -> None:
    op.drop_column('edit_imports', 'picture')
