"""Each user's own workspace (a project outside the projects list)

projects.workspace_of: the user whose workspace this is, else null.

Revision ID: f7b9d1e3a5c7
Revises: e6a8c0d2f4b6
Create Date: 2026-12-13

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = 'f7b9d1e3a5c7'
down_revision: Union[str, Sequence[str], None] = 'e6a8c0d2f4b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('projects', sa.Column('workspace_of', postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key('fk_projects_workspace_of_users', 'projects', 'users', ['workspace_of'], ['id'])
    op.create_unique_constraint('uq_projects_workspace_of', 'projects', ['workspace_of'])


def downgrade() -> None:
    op.drop_constraint('uq_projects_workspace_of', 'projects', type_='unique')
    op.drop_constraint('fk_projects_workspace_of_users', 'projects', type_='foreignkey')
    op.drop_column('projects', 'workspace_of')
