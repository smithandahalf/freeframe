"""Number every stack's versions by place, v1…vN, as Frame.io does (fork).

Live versions first in their order, then any in the trash; each asset's
counter set to its total. Ids are untouched, so nothing that points at a
version moves. See services/versions.renumber, which keeps it so.

Revision ID: e7f9a1b3c5d7
Revises: d6e8f0a2b4c6
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "e7f9a1b3c5d7"
down_revision: Union[str, Sequence[str], None] = "d6e8f0a2b4c6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("asset_versions", sa.Column("stack_position", sa.Integer(), nullable=True))
    # Each stack's order as it stands: by its numbers.
    op.execute("UPDATE asset_versions SET stack_position = version_number")
    op.execute("UPDATE asset_versions SET version_number = -1000000 - version_number")
    op.execute("""
        WITH r AS (
            SELECT id, ROW_NUMBER() OVER (
                PARTITION BY asset_id ORDER BY (deleted_at IS NOT NULL), stack_position
            ) AS n
            FROM asset_versions
        )
        UPDATE asset_versions v SET version_number = r.n FROM r WHERE v.id = r.id
    """)
    op.execute("""
        UPDATE assets a SET last_version_number = c.n
        FROM (SELECT asset_id, count(*) AS n FROM asset_versions GROUP BY asset_id) c
        WHERE c.asset_id = a.id
    """)
    op.execute("""
        UPDATE continuity_versions cv SET version_number = av.version_number
        FROM asset_versions av WHERE cv.version_id = av.id
    """)


def downgrade() -> None:
    # The old numbers aren't kept; the new ones stay valid either way.
    op.drop_column("asset_versions", "stack_position")
