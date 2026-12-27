from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from apps.api import workspace_speakers as ws


@pytest.fixture
def review(mock_db):
    version = uuid4()
    now = datetime.now(timezone.utc)
    rows = [dict(start=i, end=i + 1, text=str(i)) for i in range(3)]
    record = SimpleNamespace(segments=rows, status=SimpleNamespace(value="ready"),
                             updated_at=now, memory={"excluded": ["Hidden"]})
    mock_db.populate_existing.return_value = mock_db
    mock_db.with_for_update.return_value = mock_db
    mock_db.first.return_value = record
    ws.app.dependency_overrides[ws.get_db] = lambda: mock_db
    ws.app.dependency_overrides[ws.get_current_user] = lambda: object()
    body = dict(asset=str(uuid4()), version=str(version), revision=now.isoformat(), count=3,
                assignments=[dict(index=0, speaker="Guide"), dict(index=2, speaker="Reader")])
    with patch.object(ws, "_asset_and_version", return_value=(
            SimpleNamespace(project_id=uuid4()), SimpleNamespace(id=version))), \
            patch.object(ws, "require_project_role") as role, \
            patch("apps.api.routers.transcripts._body", side_effect=lambda t: {"segments": t.segments}):
        try:
            yield TestClient(ws.app), body, record, role
        finally:
            ws.app.dependency_overrides.clear()


def test_atomic_save(review, mock_db):
    client, body, record, role = review
    r = client.post("/approve", json=body)
    assert r.status_code == 200
    assert role.call_args.args[-1] == ws.ProjectRole.editor
    mock_db.with_for_update.assert_called_once()
    mock_db.commit.assert_called_once()
    assert [s.get("speaker") for s in record.segments] == ["Guide", None, "Reader"]
    assert record.segments[0]["speaker_manual"] and record.segments[2]["speaker_confidence"] == 1
    assert record.memory["carry"]


@pytest.mark.parametrize("case", ["revision", "count", "manual", "assigned", "locked", "excluded",
                                  "duplicate", "missing", "empty", "busy", "denied", "anonymous"])
def test_refusal_leaves_even_the_first_row_untouched(review, mock_db, case):
    client, body, record, role = review
    change = body["assignments"][1]
    if case == "revision":
        body["revision"] = "before"
    elif case == "count":
        body["count"] = 2
    elif case == "manual":
        record.segments[2]["speaker_manual"] = True
    elif case == "assigned":
        record.segments[2]["speaker"] = "Other"
    elif case == "locked":
        record.segments[2]["speaker_confidence"] = 1
    elif case == "excluded":
        change["speaker"] = " hidden "
    elif case == "duplicate":
        change["index"] = 0
    elif case == "missing":
        change["index"] = 3
    elif case == "empty":
        change["speaker"] = " "
    elif case == "busy":
        record.status.value = "queued"
    elif case == "denied":
        role.side_effect = HTTPException(403)
    elif case == "anonymous":
        del ws.app.dependency_overrides[ws.get_current_user]
    r = client.post("/approve", json=body)
    if case in ("denied", "anonymous"):
        assert r.status_code in (401, 403)
    else:
        assert r.status_code == (422 if case in ("duplicate", "missing", "empty") else 409)
    assert "speaker" not in record.segments[0]
    mock_db.commit.assert_not_called()
