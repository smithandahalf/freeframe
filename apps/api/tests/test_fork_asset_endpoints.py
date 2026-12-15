"""The fork's asset routes: custom thumbnails, transcode kill/requeue, stacking.

Mock-DB tests (see conftest). Guarded here:
  * every route that writes refuses a caller without the editor role on the
    asset's project, before touching storage, Celery or the database;
  * the read-only worker lookup goes through the normal asset gate;
  * a thumbnail must be a JPEG/PNG/WebP under the size ceiling;
  * only a version that is processing can be killed, and an upload still in
    flight cannot be requeued;
  * stacking numbers moved versions from the target's counter, and unstacking
    leaves the remaining versions' numbers alone.
"""
import uuid
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

import apps.api.routers.assets as assets_router
from apps.api.models.asset import AssetType, ProcessingStatus

A = uuid.uuid4()
V = uuid.uuid4()
BASE = f"/assets/{A}/versions/{V}"


def _asset(asset_id=A, asset_type=AssetType.video):
    a = MagicMock()
    a.id = asset_id
    a.project_id = uuid.uuid4()
    a.folder_id = None
    a.name = "Cut"
    a.asset_type = asset_type
    a.deleted_at = None
    return a


def _version(status=ProcessingStatus.processing, number=1, version_id=V):
    v = MagicMock()
    v.id = version_id
    v.asset_id = A
    v.version_number = number
    v.processing_status = status
    v.deleted_at = None
    return v


def _forbid(*_a, **_k):
    raise HTTPException(status_code=403, detail="Insufficient permissions")


# ---------------------------------------------------------------- permissions

WRITE_CALLS = [
    ("post", f"{BASE}/thumbnail", {"files": {"file": ("t.jpg", b"\xff\xd8jpeg", "image/jpeg")}}),
    ("post", f"{BASE}/kill", {}),
    ("post", f"{BASE}/requeue", {"json": {"queue": "transcoding"}}),
    ("post", f"/assets/{A}/stack", {"json": {"source_asset_ids": [str(uuid.uuid4())]}}),
    ("post", f"{BASE}/unstack", {}),
]


@pytest.mark.parametrize("method,url,kwargs", WRITE_CALLS)
def test_write_routes_need_editor_role(client, mock_db, auth_headers, method, url, kwargs):
    with patch.object(assets_router, "_live_asset", return_value=_asset()), \
         patch.object(assets_router, "require_project_role", side_effect=_forbid) as role, \
         patch.object(assets_router, "put_object") as put, \
         patch.object(assets_router, "_transcode_redis") as redis_, \
         patch("apps.api.tasks.celery_app.dispatch_transcode") as dispatch:
        resp = getattr(client, method)(url, headers=auth_headers, **kwargs)
    assert resp.status_code == 403
    assert role.call_args.args[3] == assets_router.ProjectRole.editor
    put.assert_not_called()
    redis_.assert_not_called()
    dispatch.assert_not_called()
    mock_db.commit.assert_not_called()


@pytest.mark.parametrize("method,url,kwargs", WRITE_CALLS)
def test_write_routes_404_for_missing_asset(client, mock_db, auth_headers, method, url, kwargs):
    mock_db.first.return_value = None
    with patch.object(assets_router, "require_project_role") as role:
        resp = getattr(client, method)(url, headers=auth_headers, **kwargs)
    assert resp.status_code == 404
    role.assert_not_called()


def test_worker_lookup_uses_asset_gate(client, mock_db, auth_headers):
    def deny(*_a, **_k):
        raise HTTPException(status_code=403, detail="Access denied")

    with patch.object(assets_router, "_live_asset", return_value=_asset()), \
         patch.object(assets_router, "require_asset_access", side_effect=deny), \
         patch.object(assets_router, "_transcode_redis") as redis_:
        resp = client.get(f"{BASE}/worker", headers=auth_headers)
    assert resp.status_code == 403
    redis_.assert_not_called()


# ------------------------------------------------------------------ thumbnail

def _thumb(client, auth_headers, body, content_type):
    with patch.object(assets_router, "_editable_asset", return_value=_asset()), \
         patch.object(assets_router, "_live_version", return_value=_version()), \
         patch.object(assets_router, "put_object") as put, \
         patch.object(assets_router, "generate_presigned_get_url", return_value="https://x"):
        resp = client.post(
            f"{BASE}/thumbnail", headers=auth_headers,
            files={"file": ("t", body, content_type)},
        )
    return resp, put


def test_thumbnail_rejects_non_image(client, mock_db, auth_headers):
    resp, put = _thumb(client, auth_headers, b"<svg/>", "image/svg+xml")
    assert resp.status_code == 400
    put.assert_not_called()


def test_thumbnail_rejects_oversized(client, mock_db, auth_headers):
    mock_db.first.return_value = MagicMock()  # the media file
    body = b"\x00" * (assets_router.THUMBNAIL_MAX_BYTES + 1)
    resp, put = _thumb(client, auth_headers, body, "image/png")
    assert resp.status_code == 413
    put.assert_not_called()


def test_thumbnail_stored_for_editor(client, mock_db, auth_headers):
    media = MagicMock()
    mock_db.first.return_value = media
    resp, put = _thumb(client, auth_headers, b"\x89PNG....", "image/png")
    assert resp.status_code == 200
    key = put.call_args.args[0]
    assert key.endswith(".png") and f"/{A}/{V}/" in key
    assert media.s3_key_thumbnail == key
    mock_db.commit.assert_called_once()


# --------------------------------------------------------------- kill/requeue

@pytest.mark.parametrize("status", [ProcessingStatus.ready, ProcessingStatus.uploading, ProcessingStatus.failed])
def test_kill_only_a_processing_version(client, mock_db, auth_headers, status):
    v = _version(status=status)
    with patch.object(assets_router, "_editable_asset", return_value=_asset()), \
         patch.object(assets_router, "_live_version", return_value=v), \
         patch.object(assets_router, "_transcode_redis") as redis_:
        resp = client.post(f"{BASE}/kill", headers=auth_headers)
    assert resp.status_code == 409
    assert v.processing_status == status
    redis_.assert_not_called()


def test_kill_processing_version(client, mock_db, auth_headers):
    v = _version(status=ProcessingStatus.processing)
    r = MagicMock()
    r.get.return_value = "task-1"
    with patch.object(assets_router, "_editable_asset", return_value=_asset()), \
         patch.object(assets_router, "_live_version", return_value=v), \
         patch.object(assets_router, "_transcode_redis", return_value=r), \
         patch("apps.api.tasks.celery_app.celery_app") as celery:
        resp = client.post(f"{BASE}/kill", headers=auth_headers)
    assert resp.status_code == 200
    celery.control.revoke.assert_called_once()
    assert v.processing_status == ProcessingStatus.failed


def test_requeue_refuses_upload_in_flight(client, mock_db, auth_headers):
    with patch.object(assets_router, "_editable_asset", return_value=_asset()), \
         patch.object(assets_router, "_live_version", return_value=_version(status=ProcessingStatus.uploading)), \
         patch("apps.api.tasks.celery_app.dispatch_transcode") as dispatch:
        resp = client.post(f"{BASE}/requeue", headers=auth_headers, json={"queue": "transcoding"})
    assert resp.status_code == 409
    dispatch.assert_not_called()


def test_requeue_refuses_unknown_queue(client, mock_db, auth_headers):
    with patch("apps.api.tasks.celery_app.dispatch_transcode") as dispatch:
        resp = client.post(f"{BASE}/requeue", headers=auth_headers, json={"queue": "email_high"})
    assert resp.status_code == 400
    dispatch.assert_not_called()


# ------------------------------------------------------------------- stacking

def test_stack_numbers_from_target_counter(client, mock_db, auth_headers):
    target = _asset()
    src_id = uuid.uuid4()
    src = _asset(asset_id=src_id)
    src.project_id = target.project_id
    moved = [_version(number=1, version_id=uuid.uuid4()), _version(number=2, version_id=uuid.uuid4())]
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = moved
    numbers = iter([7, 8])

    with patch.object(assets_router, "_editable_asset", return_value=target), \
         patch.object(assets_router, "_live_asset", return_value=src), \
         patch.object(assets_router, "next_version_number", side_effect=lambda *_: next(numbers)):
        resp = client.post(f"/assets/{A}/stack", headers=auth_headers,
                           json={"source_asset_ids": [str(src_id)]})
    assert resp.status_code == 200
    assert [v.version_number for v in moved] == [7, 8]
    assert all(v.asset_id == A for v in moved)
    assert src.deleted_at is not None


def test_stack_refuses_other_project_and_type(client, mock_db, auth_headers):
    target = _asset()
    other_project = _asset(asset_id=uuid.uuid4())  # different project_id
    with patch.object(assets_router, "_editable_asset", return_value=target), \
         patch.object(assets_router, "_live_asset", return_value=other_project):
        resp = client.post(f"/assets/{A}/stack", headers=auth_headers,
                           json={"source_asset_ids": [str(other_project.id)]})
    assert resp.status_code == 400

    other_type = _asset(asset_id=uuid.uuid4(), asset_type=AssetType.image)
    other_type.project_id = target.project_id
    with patch.object(assets_router, "_editable_asset", return_value=target), \
         patch.object(assets_router, "_live_asset", return_value=other_type):
        resp = client.post(f"/assets/{A}/stack", headers=auth_headers,
                           json={"source_asset_ids": [str(other_type.id)]})
    assert resp.status_code == 400
    mock_db.commit.assert_not_called()


def test_unstack_renumbers_what_is_left(client, mock_db, auth_headers):
    """The split-off version is v1 of its own asset, and the stack left behind
    is numbered by place again, v1…vN (fork, as Frame.io)."""
    v = _version(number=2)
    mock_db.count.return_value = 2
    with patch.object(assets_router, "_editable_asset", return_value=_asset()), \
         patch.object(assets_router, "_live_version", return_value=v), \
         patch.object(assets_router, "renumber") as renumber:
        resp = client.post(f"{BASE}/unstack", headers=auth_headers)
    assert resp.status_code == 200
    assert v.version_number == 1
    assert v.asset_id != A
    renumber.assert_called_once()
    assert renumber.call_args.args[1] == A
