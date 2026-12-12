"""VFX shots hidden one by one in a cut; picture sync offset

edit_imports.hidden_shots, edit_imports.frame_offset.

Revision ID: d9c1e3a5b7f0
Revises: c7b9d1f3e5a8
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'd9c1e3a5b7f0'
down_revision: Union[str, Sequence[str], None] = 'c7b9d1f3e5a8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('edit_imports', sa.Column('hidden_shots', postgresql.JSONB(), nullable=False, server_default='[]'))
    op.add_column('edit_imports', sa.Column('frame_offset', sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column('edit_imports', 'frame_offset')
    op.drop_column('edit_imports', 'hidden_shots')
