"""VFX tracker (fork): hiding shots and the project's own columns."""
import uuid
from unittest.mock import patch

from apps.api.models.editorial import VfxSettings, VfxShotInfo
import apps.api.routers.editorial as ed

P = uuid.uuid4()


def test_hide_a_shot_and_fill_a_custom_column(client, mock_db, auth_headers):
    row = VfxShotInfo(project_id=P, shot_id="DDD_001_010", description="", status="", vendor="",
                      due_date="", notes="", hidden=False, handles=12, extra={"bid": "old"})
    mock_db.first.return_value = row
    with patch.object(ed, "require_project_role"):
        resp = client.patch(f"/projects/{P}/vfx/DDD_001_010", headers=auth_headers,
                            json={"hidden": True, "handles": -1, "extra": {"shot_count": "3", "bid": ""}})
    assert resp.status_code == 200
    assert row.hidden is True
    assert row.extra == {"shot_count": "3"}
    assert row.handles is None
    assert resp.json()["hidden"] is True


def test_project_columns_are_kept_in_order_without_repeats(client, mock_db, auth_headers):
    mock_db.first.return_value = None
    with patch.object(ed, "require_project_role"):
        resp = client.put(f"/projects/{P}/vfx-settings", headers=auth_headers, json={"columns": [
            {"key": "bid", "label": "Bid"}, {"key": "plates", "label": " Plates "}, {"key": "bid", "label": "Again"},
        ], "handles": 12})
    assert resp.status_code == 200
    assert resp.json()["columns"] == [{"key": "bid", "label": "Bid"}, {"key": "plates", "label": "Plates"}]
    added = mock_db.add.call_args[0][0]
    assert isinstance(added, VfxSettings) and added.columns == resp.json()["columns"]
    assert resp.json()["handles"] == 12


def test_bad_column_keys_are_refused(client, mock_db, auth_headers):
    with patch.object(ed, "require_project_role"):
        resp = client.put(f"/projects/{P}/vfx-settings", headers=auth_headers,
                          json={"columns": [{"key": "Bad Key!", "label": "x"}]})
    assert resp.status_code == 422
