"""Frame grabs for the comment report (fork)."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import apps.api.routers.frames as fr
from apps.api.models.asset import AssetType

A, V = uuid.uuid4(), uuid.uuid4()


def _ready(asset_type=AssetType.video, duration=10.0):
    asset = SimpleNamespace(id=A, project_id=uuid.uuid4(), asset_type=asset_type)
    mf = SimpleNamespace(id=uuid.uuid4(), version_id=V, duration_seconds=duration, s3_key_download="d.mp4", s3_key_raw="r.mov", fps=24.0)
    return asset, mf


def test_frame_is_cached_under_the_version_prefix(client, mock_db, auth_headers):
    asset, mf = _ready()
    with patch.object(fr, "_ready_media_file", return_value=(asset, mf)), \
         patch.object(fr, "head_object_size", return_value=1234), \
         patch.object(fr, "generate_presigned_get_url", side_effect=lambda k: f"https://s3/{k}"), \
         patch.object(fr.subprocess, "run") as run:
        resp = client.get(f"/assets/{A}/versions/{V}/frame?t=12.34", headers=auth_headers)
    assert resp.status_code == 200
    # clamped to the duration, in tenths
    assert resp.json()["url"].endswith(f"/{A}/{V}/frames/00000100.jpg")
    assert resp.json()["url"].startswith(f"https://s3/processed/{asset.project_id}/")
    run.assert_not_called()


def test_frame_is_grabbed_once_when_missing(client, mock_db, auth_headers):
    asset, mf = _ready()

    def fake_ffmpeg(cmd, **_k):
        open(cmd[-1], "wb").write(b"\xff\xd8jpeg")

    with patch.object(fr, "_ready_media_file", return_value=(asset, mf)), \
         patch.object(fr, "head_object_size", return_value=None), \
         patch.object(fr, "generate_internal_presigned_get_url", return_value="http://minio/d.mp4"), \
         patch.object(fr, "generate_presigned_get_url", return_value="https://s3/x"), \
         patch.object(fr, "put_object") as put, \
         patch.object(fr, "_trim_frames") as trim, \
         patch.object(fr.subprocess, "run", side_effect=fake_ffmpeg) as run:
        resp = client.get(f"/assets/{A}/versions/{V}/frame?t=2.5", headers=auth_headers)
    assert resp.status_code == 200
    cmd = run.call_args.args[0]
    assert cmd[cmd.index("-ss") + 1] == "2.5" and "http://minio/d.mp4" in cmd
    assert put.call_args.args[0].endswith("/frames/00000025.jpg")
    trim.assert_called_once()


def test_frames_are_video_only(client, mock_db, auth_headers):
    with patch.object(fr, "_ready_media_file", return_value=_ready(AssetType.image)):
        resp = client.get(f"/assets/{A}/versions/{V}/frame?t=1", headers=auth_headers)
    assert resp.status_code == 400


def test_a_versions_frames_are_capped_oldest_first():
    from datetime import datetime, timedelta

    base = datetime(2026, 1, 1)
    keys = [(f"p/frames/{i:08d}.jpg", base + timedelta(minutes=i), 30_000) for i in range(fr.MAX_FRAMES_PER_VERSION + 5)]
    with patch.object(fr, "_get_listing_client"), \
         patch.object(fr, "list_keys", return_value=iter(reversed(keys))), \
         patch.object(fr, "delete_object") as delete:
        assert fr._trim_frames("p/frames/") == 5
    assert [c.args[0] for c in delete.call_args_list] == [k for k, _m, _s in keys[:5]]


def test_trimming_never_fails_the_request():
    with patch.object(fr, "_get_listing_client"), \
         patch.object(fr, "list_keys", side_effect=RuntimeError("storage down")):
        assert fr._trim_frames("p/frames/") == 0


def test_source_timecode_is_probed_once_then_cached():
    asset, mf = _ready()
    mf.fps = 23.976
    mf.s3_key_raw = "raw/x.mov"
    store = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v

    with patch.object(fr, "_ready_media_file", return_value=(asset, mf)), \
         patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch("apps.api.routers.comments._probe_source_timecode", return_value="01:00:00:00") as probe:
        a = fr.get_source_timecode(A, V, db=MagicMock(), current_user=MagicMock())
        b = fr.get_source_timecode(A, V, db=MagicMock(), current_user=MagicMock())
    assert a == {"start_tc": "01:00:00:00", "fps": 23.976, "drop_frame": False, "sync_offset": 0,
                 "fps_num": 24000, "fps_den": 1001, "vfr": None, "avg_fps": None, "frame_rate_mode": "unknown"}
    assert b == a
    probe.assert_called_once()


def test_no_embedded_timecode_is_remembered_as_none():
    asset, mf = _ready()
    mf.fps = 29.97
    mf.s3_key_raw = "raw/x.mov"
    store = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v

    with patch.object(fr, "_ready_media_file", return_value=(asset, mf)), \
         patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch("apps.api.routers.comments._probe_source_timecode", return_value=None):
        out = fr.get_source_timecode(A, V, db=MagicMock(), current_user=MagicMock())
    assert out["start_tc"] is None and list(store.values()) == [""]


def test_a_failed_read_is_tried_again_soon_not_remembered_for_a_month():
    asset, mf = _ready()
    mf.fps = 25
    mf.s3_key_raw = "raw/x.mov"
    store = {}
    expiry = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v
            expiry[k] = ex

    def probe(media_file, spec, status=None, timeout=15):
        status["failed"] = True
        return None

    with patch.object(fr, "_ready_media_file", return_value=(asset, mf)), \
         patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch("apps.api.routers.comments._probe_source_timecode", side_effect=probe):
        fr.get_source_timecode(A, V, db=MagicMock(), current_user=MagicMock())
    assert list(expiry.values()) == [300]
