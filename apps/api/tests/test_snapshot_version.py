"""Older cuts (fork): picking which video in the stack an import goes with."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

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


def test_a_newer_video_without_its_aaf_is_reported():
    from unittest.mock import MagicMock

    from apps.api.models.editorial import EditImport

    imp = EditImport(asset_id=A, project_id=P)
    v2 = AssetVersion(id=uuid.uuid4(), asset_id=A, version_number=2)
    v3 = AssetVersion(id=uuid.uuid4(), asset_id=A, version_number=3)
    snap = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=v2.id)
    db = MagicMock()
    db.query.return_value.filter.return_value.order_by.return_value.first.return_value = v3
    db.query.return_value.filter.return_value.first.return_value = v2
    with patch("sqlalchemy.orm.object_session", return_value=db), patch.object(ed, "_latest_snapshot", return_value=snap):
        out = ed._aaf_video(imp)
    assert out["newer_video_without_aaf"] is True
    assert out["version_number"] == 2 and out["newest_version_number"] == 3
    db.query.return_value.filter.return_value.order_by.return_value.first.return_value = v2
    with patch("sqlalchemy.orm.object_session", return_value=db), patch.object(ed, "_latest_snapshot", return_value=snap):
        assert ed._aaf_video(imp)["newer_video_without_aaf"] is False
    assert ed._aaf_video(imp) == {}  # not in a session: nothing extra


def test_a_videos_sync_comes_from_its_own_aaf():
    from apps.api.models.editorial import EditImport

    v1 = uuid.uuid4()
    snap = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=v1, frame_offset=3)
    imp = EditImport(asset_id=A, project_id=P, frame_offset=2)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = imp
    with patch.object(ed, "_snapshot_for", return_value=snap), patch.object(ed, "_latest_snapshot", return_value=snap):
        assert ed.sync_offset_for(db, A, v1) == 2  # the current cut: the import's
    other = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=uuid.uuid4())
    with patch.object(ed, "_snapshot_for", return_value=snap), patch.object(ed, "_latest_snapshot", return_value=other):
        assert ed.sync_offset_for(db, A, v1) == 3  # an older cut: its own
    with patch.object(ed, "_snapshot_for", return_value=None), patch.object(ed, "_latest_snapshot", return_value=None):
        assert ed.sync_offset_for(db, A, v1) == 0  # no AAF


def test_an_unstacked_cut_takes_its_aaf_from_its_history():
    from apps.api.models.editorial import EditImport

    asset = SimpleNamespace(id=A, project_id=P)
    snap = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=uuid.uuid4(), file_name="cut.aaf",
                              sequence_name="Cut", fps=24, start_frame=86400, reels=[], tracks=[], uses=[],
                              shots=[{"record_in": 86500}], picture=[], frame_offset=2)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None  # no current import
    db.query.return_value.join.return_value.filter.return_value.order_by.return_value.first.return_value = snap
    with patch.object(ed, "_rebuild") as rebuild:
        assert ed.current_from_history(db, asset) is True
    imp = db.add.call_args.args[0]
    assert isinstance(imp, EditImport) and imp.file_name == "cut.aaf" and imp.frame_offset == 2
    rebuild.assert_called_once()
    db.query.return_value.filter.return_value.first.return_value = EditImport(asset_id=A)
    assert ed.current_from_history(db, asset) is False  # has one already


def test_a_separate_cut_is_compared_with_nothing_unless_chosen():
    from types import SimpleNamespace as NS

    snap = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, project_id=P, version_id=uuid.uuid4())
    v1 = AssetVersion(id=snap.version_id, asset_id=A, version_number=1)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = v1
    # The version below it in its stack: none (it's v1).
    db.query.return_value.join.return_value.filter.return_value.order_by.return_value.first.return_value = None
    assert ed._snapshot_before(db, snap) is None
    assert ed._compare_info(db, snap)["mode"] == "auto"
    snap.compare_to = "none"
    assert ed._snapshot_before(db, snap) is None and ed._compare_info(db, snap)["mode"] == "none"
    other = EditImportSnapshot(id=uuid.uuid4(), asset_id=uuid.uuid4(), project_id=P)
    snap.compare_to = str(other.id)
    db.query.return_value.join.return_value.filter.return_value.first.return_value = other
    assert ed._snapshot_before(db, snap) is other
    info = ed._compare_info(db, snap)
    assert info["mode"] == "chosen" and info["to"] == str(other.id)


def test_a_stacked_cut_is_compared_with_the_version_below():
    snap = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, project_id=P, version_id=uuid.uuid4())
    v2 = AssetVersion(id=snap.version_id, asset_id=A, version_number=2)
    below = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, project_id=P, version_id=uuid.uuid4())
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = v2
    db.query.return_value.join.return_value.filter.return_value.order_by.return_value.first.return_value = below
    assert ed._snapshot_before(db, snap) is below


def test_the_current_aaf_is_the_newest_videos_not_the_last_imported():
    """A newer cut stacked onto an older one brings an AAF imported before the
    older cut's (fork): the stack's current AAF is still the newer video's."""
    from datetime import datetime, timedelta

    v1, v2 = uuid.uuid4(), uuid.uuid4()
    now = datetime(2026, 12, 16)
    older_cut = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=v1, created_at=now)  # imported today
    newer_cut = EditImportSnapshot(id=uuid.uuid4(), asset_id=A, version_id=v2, created_at=now - timedelta(days=2))
    db = MagicMock()
    db.query.return_value.filter.return_value.order_by.return_value.all.return_value = [older_cut, newer_cut]
    db.query.return_value.filter.return_value.all.return_value = [(v1, 1, None), (v2, 2, None)]
    assert ed._latest_snapshot(db, A) is newer_cut
    # The newer video deleted: back to the older one's.
    db.query.return_value.filter.return_value.all.return_value = [(v1, 1, None), (v2, 2, now)]
    assert ed._latest_snapshot(db, A) is older_cut
