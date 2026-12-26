"""A stale Character Lab suggestion must never replace manual work."""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest

from apps.api.routers import transcripts as tr


@pytest.mark.parametrize("row,stale,expected", [
    ({"speaker_manual": True}, False, 409),
    ({"speaker": "Editor", "speaker_confidence": 1}, False, 409),
    ({}, True, 409),
    ({}, False, 200),
])
def test_suggestion_guard(client, auth_headers, mock_db, row, stale, expected):
    rev = datetime.now(timezone.utc)
    transcript = SimpleNamespace(updated_at=rev, status=SimpleNamespace(value="ready"), segments=[{}])

    def refresh(obj, with_for_update):
        assert with_for_update
        obj.segments = [row]

    mock_db.refresh.side_effect = refresh
    with patch.object(tr, "_editable", return_value=(transcript, [{}])), \
            patch.object(tr, "_save", return_value={"ok": True}) as save:
        resp = client.patch(f"/assets/{uuid4()}/versions/{uuid4()}/transcript/segments/0",
                            headers=auth_headers, json={"speaker": "Alex", "expect_count": 1,
                            "suggestion_revision": "old" if stale else rev.isoformat()})
        assert resp.status_code == expected
        if expected == 409:
            save.assert_not_called()
        else:
            assert save.call_args.args[-1][0]["speaker_manual"] is True
