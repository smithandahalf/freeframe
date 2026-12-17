"""Uploads seen from every window (fork): the sending window's report, and
what another window is told."""
import json
import time
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from apps.api.models.asset import ProcessingStatus
from apps.api.routers import upload_activity as ua


class FakeRedis:
    def __init__(self):
        self.d = {}

    def set(self, k, v, ex=None):
        self.d[k] = v

    def mget(self, keys):
        return [self.d.get(k) for k in keys]


def test_progress_is_kept_and_a_quiet_upload_is_stalled(client, mock_db, auth_headers):
    r = FakeRedis()
    vid, aid, pid = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    v = SimpleNamespace(id=vid, asset_id=aid, version_number=1, processing_status=ProcessingStatus.uploading,
                        created_by=None, deleted_at=None)
    a = SimpleNamespace(id=aid, name="Longplay.mov", folder_id=None, project_id=pid, deleted_at=None)
    mock_db.query.return_value.filter.return_value.first.side_effect = [v, a]
    with patch.object(ua, "_redis", return_value=r), patch.object(ua, "require_asset_access"):
        resp = client.post(f"/upload/{vid}/progress", headers=auth_headers, json={"percent": 41.7, "speed": 1e6, "bytes_total": 10**9})
    assert resp.status_code == 204
    stored = json.loads(r.d[ua.upload_key(vid)])
    assert stored["percent"] == 41.7

    q = mock_db.query.return_value.join.return_value.filter.return_value.order_by.return_value.limit.return_value
    q.all.return_value = [(v, a)]
    mock_db.query.return_value.filter.return_value.all.return_value = []
    with patch.object(ua, "_redis", return_value=r), patch.object(ua, "require_project_visible"), \
            patch.object(ua, "accessible_asset_clause", return_value=True):
        out = client.get(f"/projects/{pid}/uploads/active", headers=auth_headers).json()
    assert out[0]["percent"] == 41.7 and out[0]["stalled"] is False
    # The sending window went quiet.
    stored["at"] = time.time() - 120
    r.d[ua.upload_key(vid)] = json.dumps(stored)
    with patch.object(ua, "_redis", return_value=r), patch.object(ua, "require_project_visible"), \
            patch.object(ua, "accessible_asset_clause", return_value=True):
        out = client.get(f"/projects/{pid}/uploads/active", headers=auth_headers).json()
    assert out[0]["stalled"] is True
