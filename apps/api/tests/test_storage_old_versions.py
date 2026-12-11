"""Clear old versions (fork): which versions are offered."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from apps.api.services import admin_panel


def _row(asset, n, size, vid=None):
    return SimpleNamespace(
        asset_id=asset, asset_name="Cut", project_id=uuid.UUID(int=1),
        version_id=vid or uuid.uuid4(), version_number=n, original_bytes=size, derived_bytes=0,
    )


def test_keeps_each_files_newest_and_lists_the_rest_largest_first():
    a, b = uuid.uuid4(), uuid.uuid4()
    a3, a2, a1 = _row(a, 3, 10), _row(a, 2, 30), _row(a, 1, 20)
    b1 = _row(b, 1, 99)
    q = MagicMock()
    q.group_by.return_value.all.return_value = [a1, a3, b1, a2]
    with patch.object(admin_panel.storage_service, "live_media", return_value=q), \
         patch.object(admin_panel, "latest_version_ids", return_value={a: a3.version_id, b: b1.version_id}):
        rows = admin_panel.old_version_rows(MagicMock(), keep=1)
        assert [r["version_id"] for r in rows] == [a2.version_id, a1.version_id]
        rows = admin_panel.old_version_rows(MagicMock(), keep=2)
        assert [r["version_id"] for r in rows] == [a1.version_id]


def test_the_showable_newest_is_never_offered():
    # v3 failed, so v2 is what people see: keep=1 must not offer v2.
    a = uuid.uuid4()
    v3, v2, v1 = _row(a, 3, 1), _row(a, 2, 5), _row(a, 1, 7)
    q = MagicMock()
    q.group_by.return_value.all.return_value = [v3, v2, v1]
    with patch.object(admin_panel.storage_service, "live_media", return_value=q), \
         patch.object(admin_panel, "latest_version_ids", return_value={a: v2.version_id}):
        rows = admin_panel.old_version_rows(MagicMock(), keep=1)
    assert [r["version_id"] for r in rows] == [v1.version_id]
