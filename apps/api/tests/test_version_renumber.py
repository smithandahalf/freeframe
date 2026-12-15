"""Versions numbered by place (fork): the SQL renumber runs in two steps."""
import uuid
from unittest.mock import MagicMock

from apps.api.services import versions


def test_renumber_goes_through_numbers_no_version_holds():
    db = MagicMock()
    versions.renumber(db, uuid.uuid4())
    sql = [str(c.args[0]) for c in db.execute.call_args_list]
    assert "-1000000 - version_number" in sql[0]
    # By place (stack_position, new arrivals on top), live ones first.
    assert "ORDER BY stack_position NULLS LAST" in sql[1] and "ORDER BY (deleted_at IS NOT NULL), place" in sql[1]
    assert "last_version_number" in sql[2]
    assert "continuity_versions" in sql[3]
