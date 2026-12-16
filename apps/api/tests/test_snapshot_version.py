"""Older cuts (fork): picking which video in the stack an import goes with."""
import uuid
from types import SimpleNamespace
from unittest.mock import patch

from apps.api.models.asset import AssetVersion
from apps.api.models.editorial import EditImportSnapshot
import apps.api.routers.editorial as ed

P = uuid.uuid4()
A = uuid.uuid4()


def _snap():
    return EditImportSnapshot(id=uuid.uuid4(), project_id=P, asset_id=A, version_id=None, frame_offset=3)


def test_pick_the_version_of_an_older_cut_clears_its_sync(client, mock_db, auth_headers):
    snap = _snap()
    v = AssetVersion(id=uuid.uuid4(), asset_id=A, version_number=1)
    asset = SimpleNamespace(id=A, project_id=P, deleted_at=None)
    mock_db.first.return_value = v
    with patch.object(ed, "_snapshot", return_value=(snap, asset)), patch.object(ed, "_asset", return_value=asset), \
            patch.object(ed, "_latest_snapshot", return_value=None), patch.object(ed.picture_sync, "queue") as queued:
        resp = client.put(f"/edit-history/{snap.id}/version", headers=auth_headers, json={"version_id": str(v.id)})
    assert resp.status_code == 200
    assert snap.version_id == v.id
    assert snap.frame_offset is None
    assert resp.json()["version_number"] == 1
    queued.assert_called_once_with(snap.id)  # found again in the background


def test_a_video_that_has_an_aaf_already_is_refused(client, mock_db, auth_headers):
    snap = _snap()
    v = AssetVersion(id=uuid.uuid4(), asset_id=A, version_number=2)
    other = EditImportSnapshot(id=uuid.uuid4(), project_id=P, asset_id=A, version_id=v.id)
    asset = SimpleNamespace(id=A, project_id=P, deleted_at=None)
    mock_db.first.return_value = v
    with patch.object(ed, "_snapshot", return_value=(snap, asset)), patch.object(ed, "_asset", return_value=asset), \
            patch.object(ed, "_snapshot_for", return_value=other):
        resp = client.put(f"/edit-history/{snap.id}/version", headers=auth_headers, json={"version_id": str(v.id)})
    assert resp.status_code == 409
    assert snap.version_id is None


def test_a_version_from_another_stack_is_refused(client, mock_db, auth_headers):
    snap = _snap()
    asset = SimpleNamespace(id=A, project_id=P, deleted_at=None)
    mock_db.first.return_value = None
    with patch.object(ed, "_snapshot", return_value=(snap, asset)), patch.object(ed, "_asset", return_value=asset):
        resp = client.put(f"/edit-history/{snap.id}/version", headers=auth_headers, json={"version_id": str(uuid.uuid4())})
    assert resp.status_code == 400
    assert snap.version_id is None and snap.frame_offset == 3
