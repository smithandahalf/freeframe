"""Frame rates on the server (fork): exact fractions, variable-rate
detection, marker export at every rate, drop-frame or not as the source is."""
import json
import subprocess
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from apps.api.services import comment_export as ce
from apps.api.services.frame_rate import exact_rate, is_variable, parse_ratio, rate_info


@pytest.mark.parametrize("fps,expected", [
    (24000 / 1001, (24000, 1001)), (23.976, (24000, 1001)), (23.98, (24000, 1001)),
    (24.0, (24, 1)), (25.0, (25, 1)), (30000 / 1001, (30000, 1001)), (30.0, (30, 1)),
    (48000 / 1001, (48000, 1001)), (48.0, (48, 1)), (50.0, (50, 1)),
    (60000 / 1001, (60000, 1001)), (60.0, (60, 1)), (100.0, (100, 1)),
    (120000 / 1001, (120000, 1001)), (120.0, (120, 1)), (12.5, (12500, 1000)),
])
def test_exact_rate(fps, expected):
    assert exact_rate(fps) == expected


def test_exact_rate_never_confuses_24_and_23976():
    assert exact_rate(24.0) != exact_rate(23.976)
    assert exact_rate(30.0) != exact_rate(29.97)
    assert exact_rate(None) is None and exact_rate(0) is None and exact_rate("x") is None


def test_parse_ratio():
    assert parse_ratio("24000/1001") == pytest.approx(23.976, abs=1e-3)
    assert parse_ratio("25") == 25.0
    assert parse_ratio("0/0") is None and parse_ratio("") is None and parse_ratio(None) is None


def test_variable_frame_rate():
    # Constant: nominal and average agree (to rounding).
    assert is_variable(24000 / 1001, 2997 / 125) is False
    assert is_variable(25.0, 25.0) is False
    # A phone recording: nominal 30, average 29.73.
    assert is_variable(30.0, 29.73) is True
    # A screen recording: timestamps on a 1/1000 grid.
    assert is_variable(1000.0, 41.2) is True
    # Interlaced 29.97 reporting its field rate: not variable.
    assert is_variable(60000 / 1001, 30000 / 1001) is False
    assert is_variable(None, 25.0) is None
    assert rate_info({"r_frame_rate": "30/1", "avg_frame_rate": "8919/300"}) == {"avg_fps": pytest.approx(29.73), "vfr": True}


@pytest.mark.parametrize("fps,tb", [(47.952, 48), (100.0, 100), (119.88, 120), (120.0, 120)])
def test_marker_export_has_the_high_rates(fps, tb):
    spec = ce.snap_fps(fps)
    assert spec is not None and spec.timebase == tb and spec.drop_frame is False
    n = 2 * 3600 * tb + 7
    assert ce.tc_to_frames(ce.frames_to_tc(n, spec), spec) == n


def test_three_digit_frames_from_100():
    assert ce.frames_to_tc(119, ce.snap_fps(120.0)) == "00:00:00:119"
    assert ce.frames_to_tc(105, ce.snap_fps(100.0)) == "00:00:01:005"
    assert ce.frames_to_tc(23, ce.snap_fps(24.0)) == "00:00:00:23"


def test_snap_keeps_24_and_23976_apart_and_nondrop_on_request():
    assert ce.snap_fps(24.0).ntsc is False and ce.snap_fps(23.976).ntsc is True
    assert ce.snap_fps(29.97).drop_frame is True
    ndf = ce.snap_fps(29.97, drop_frame=False)
    assert ndf.drop_frame is False and ndf.timebase == 30 and ndf.ntsc is True
    assert ce.frames_to_tc(1800, ndf) == "00:01:00:00"
    assert ce.snap_fps(59.94, drop_frame=False).drop_frame is False
    # No effect where there is no drop-frame.
    assert ce.snap_fps(25.0, drop_frame=True).drop_frame is False


def test_drop_frame_labels_that_do_not_exist():
    df, df60 = ce.snap_fps(29.97), ce.snap_fps(59.94)
    assert not ce.drop_label_is_valid("00:01:00;00", df)
    assert not ce.drop_label_is_valid("00:01:00;01", df)
    assert ce.drop_label_is_valid("00:01:00;02", df)
    assert ce.drop_label_is_valid("00:10:00;00", df)
    assert not ce.drop_label_is_valid("00:01:00;03", df60)
    assert ce.drop_label_is_valid("00:01:00;04", df60)
    # Non-drop-frame labels are all real.
    assert ce.drop_label_is_valid("00:01:00:00", ce.snap_fps(29.97, drop_frame=False))


def test_the_timecode_probe_reads_the_rates_too():
    from apps.api.routers import comments

    out = subprocess.CompletedProcess(["ffprobe"], 0, json.dumps({
        "streams": [{"codec_type": "video", "r_frame_rate": "30/1", "avg_frame_rate": "8919/300",
                     "tags": {"timecode": "01:00:00:00"}}],
        "format": {"tags": {}},
    }), "")
    status: dict = {}
    with patch.object(comments.s3_service, "generate_internal_presigned_get_url", return_value="http://x"), \
         patch("subprocess.run", return_value=out) as run:
        tc = comments._probe_source_timecode(SimpleNamespace(id=1, s3_key_raw="raw/x.mov"), ce.snap_fps(30.0), status)
    assert tc == "01:00:00:00"
    assert status["rate"]["vfr"] is True
    assert "r_frame_rate,avg_frame_rate" in " ".join(run.call_args.args[0])


def test_the_timecode_answer_says_the_exact_rate_and_whether_it_varies():
    from apps.api.routers import frames as fr

    asset = MagicMock()
    asset.asset_type = fr.AssetType.video
    mf = MagicMock()
    mf.fps = 30.0
    mf.s3_key_raw = "raw/phone.mov"
    mf.version_id = "v1"
    store: dict = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v

    def probe(media_file, spec, status=None, timeout=15):
        status["rate"] = {"avg_fps": 29.73, "vfr": True}
        return None

    with patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch("apps.api.routers.comments._probe_source_timecode", side_effect=probe) as p, \
         patch("apps.api.routers.editorial.sync_offset_for", return_value=0):
        a = fr.source_timecode(MagicMock(), asset, mf)
        b = fr.source_timecode(MagicMock(), asset, mf)
    assert a["fps_num"] == 30 and a["fps_den"] == 1
    assert a["vfr"] is True and a["avg_fps"] == 29.73
    assert b == a
    p.assert_called_once()


@pytest.mark.parametrize("cached,mode", [("00:59:55:00", 'tcFormat="NDF"'), ("00:59:55;00", 'tcFormat="DF"'), (None, 'tcFormat="DF"')])
def test_fcpxml_export_follows_the_source_drop_frame_mode(client, mock_db, auth_headers, cached, mode):
    from datetime import datetime, timezone
    import uuid

    asset = MagicMock(id=uuid.uuid4(), asset_type=ce_asset_video(), deleted_at=None)
    asset.name = "Demo"
    version = MagicMock(id=uuid.uuid4(), version_number=2, deleted_at=None)
    media = MagicMock(fps=29.97, duration_seconds=60.0)
    c = MagicMock(id=uuid.uuid4(), parent_id=None, author_id=None, guest_author_id=None, body="Fix",
                  timecode_start=2.52, timecode_end=None, resolved=False,
                  created_at=datetime(2026, 7, 13, tzinfo=timezone.utc))
    mock_db.first.side_effect = [asset, version, media]
    mock_db.order_by.return_value = mock_db
    mock_db.all.side_effect = [[c]]
    with patch("apps.api.routers.comments.require_asset_access"), \
         patch("apps.api.routers.comments._cached_source_timecode", return_value=cached):
        r = client.get(f"/assets/{asset.id}/comments/export?format=fcpxml&version_id={version.id}", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert mode in r.text


def test_an_explicit_drop_frame_choice_wins_and_bad_labels_are_refused(client, mock_db, auth_headers):
    import uuid

    asset = MagicMock(id=uuid.uuid4(), asset_type=ce_asset_video(), deleted_at=None)
    asset.name = "Demo"
    version = MagicMock(id=uuid.uuid4(), version_number=2, deleted_at=None)
    media = MagicMock(fps=29.97, duration_seconds=60.0, s3_key_raw="raw/x.mov")
    mock_db.first.side_effect = [asset, version, media]
    with patch("apps.api.routers.comments.require_asset_access"):
        r = client.get(f"/assets/{asset.id}/comments/export?format=edl&version_id={version.id}&start_tc=00:01:00;00",
                       headers=auth_headers)
    assert r.status_code == 422


def ce_asset_video():
    from apps.api.models.asset import AssetType
    return AssetType.video
