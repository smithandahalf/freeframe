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


def test_rates_disagreeing_is_a_hint_not_proof():
    assert is_variable(24000 / 1001, 2997 / 125) is False
    assert is_variable(30.0, 29.73) is True        # a phone recording
    assert is_variable(1000.0, 41.2) is True       # timestamps on a 1/1000 grid
    # Twice the average is a field rate only where the stream says interlaced.
    assert is_variable(60000 / 1001, 30000 / 1001, field_order="tt") is False
    assert is_variable(60000 / 1001, 30000 / 1001, field_order="progressive") is True
    assert is_variable(60000 / 1001, 30000 / 1001) is True
    assert is_variable(None, 25.0) is None


def _even(n, fps, start=0.0):
    return [start + i / fps for i in range(n)]


def test_three_states_constant_only_with_evidence():
    cfr = {"r_frame_rate": "24000/1001", "avg_frame_rate": "24000/1001", "field_order": "progressive"}
    # Rates agree and the first frames are evenly spaced (in any packet order).
    pts = _even(120, 24000 / 1001)
    pts[3], pts[4] = pts[4], pts[3]  # B-frames: decode order
    assert rate_info(cfr, pts)["frame_rate_mode"] == "constant"
    assert rate_info(cfr, pts)["vfr"] is False
    # Rates agree but nothing sampled: unknown, not constant.
    assert rate_info(cfr, None)["frame_rate_mode"] == "unknown"
    assert rate_info(cfr, None)["vfr"] is None
    # Rates agree but the frames wander: suspected variable.
    wobbly = _even(60, 30) + [2.0 + i / 24 for i in range(60)]
    assert rate_info({"r_frame_rate": "30/1", "avg_frame_rate": "30/1"}, wobbly)["frame_rate_mode"] == "variable"
    # Rates disagree: suspected variable whatever the sample.
    assert rate_info({"r_frame_rate": "30/1", "avg_frame_rate": "8919/300"}, None)["vfr"] is True
    # Interlaced 29.97 reporting its field rate, frames evenly spaced: constant.
    tt = {"r_frame_rate": "60000/1001", "avg_frame_rate": "30000/1001", "field_order": "tt"}
    assert rate_info(tt, _even(120, 30000 / 1001))["frame_rate_mode"] == "constant"
    assert rate_info(tt, None)["interlaced"] is True
    # No rates at all.
    assert rate_info({}, None)["frame_rate_mode"] == "unknown"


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
    status: dict = {"rate_wanted": True}
    with patch.object(comments.s3_service, "generate_internal_presigned_get_url", return_value="http://x"), \
         patch("subprocess.run", return_value=out) as run:
        tc = comments._probe_source_timecode(SimpleNamespace(id=1, s3_key_raw="raw/x.mov"), ce.snap_fps(30.0), status)
    assert tc == "01:00:00:00"
    assert status["rate"]["vfr"] is True
    assert "r_frame_rate,avg_frame_rate,field_order" in " ".join(run.call_args_list[0].args[0])
    # And the first frames' timestamps, from the packet headers.
    assert "packet=pts_time" in " ".join(run.call_args_list[1].args[0])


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
        assert status.get("rate_wanted")
        status["rate"] = {"avg_fps": 29.73, "vfr": True, "frame_rate_mode": "variable"}
        return None

    with patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch("apps.api.routers.comments._probe_source_timecode", side_effect=probe) as p, \
         patch("apps.api.routers.editorial.sync_offset_for", return_value=0):
        a = fr.source_timecode(MagicMock(), asset, mf)
        b = fr.source_timecode(MagicMock(), asset, mf)
    assert a["fps_num"] == 30 and a["fps_den"] == 1
    assert a["vfr"] is True and a["avg_fps"] == 29.73 and a["frame_rate_mode"] == "variable"
    assert b == a
    p.assert_called_once()


@pytest.mark.parametrize("asked,start_tc,source_tc,drop", [
    (None, None, "00:59:55:00", False),   # the source numbers non-drop-frame
    (None, None, "00:59:55;00", True),
    (None, None, None, True),             # nothing says: drop-frame (documented)
    (None, "01:00:00:00", "00:59:55;00", False),  # a given start wins over the source
    (None, "01:00:00;00", "00:59:55:00", True),
    (False, None, "00:59:55;00", False),  # asked wins over everything
    (True, None, "00:59:55:00", True),
    (True, "01:00:00;00", None, True),
])
def test_one_drop_frame_decision_for_every_format(asked, start_tc, source_tc, drop):
    from apps.api.routers.comments import _export_drop_frame

    assert _export_drop_frame(ce.snap_fps(29.97), asked, start_tc, source_tc).drop_frame is drop
    assert _export_drop_frame(ce.snap_fps(59.94), asked, start_tc, source_tc).drop_frame is drop
    # No choice where the rate has no drop-frame.
    assert _export_drop_frame(ce.snap_fps(25.0), asked, start_tc, source_tc).drop_frame is False


def test_a_start_that_contradicts_the_asked_mode_is_refused():
    from apps.api.routers.comments import _export_drop_frame

    with pytest.raises(ValueError):
        _export_drop_frame(ce.snap_fps(29.97), False, "01:00:00;00", None)
    with pytest.raises(ValueError):
        _export_drop_frame(ce.snap_fps(29.97), True, "01:00:00:00", None)


def test_codex_reproduction_a_colon_start_is_read_non_drop():
    from apps.api.routers.comments import _export_drop_frame

    spec = _export_drop_frame(ce.snap_fps(29.97), None, "00:01:00:00", None)
    assert spec.drop_frame is False
    assert ce.frames_to_tc(ce.tc_to_frames("00:01:00:00", spec), spec) == "00:01:00:00"


def test_a_cold_and_a_warm_cache_give_the_same_source_timecode():
    from apps.api.routers import comments

    store: dict = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v

    media = SimpleNamespace(id=1, s3_key_raw="raw/x.mov")
    with patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch.object(comments, "_probe_source_timecode", return_value="00:59:55:00") as probe:
        cold = comments._export_source_timecode(MagicMock(), "v1", media, ce.snap_fps(29.97))
        warm = comments._export_source_timecode(MagicMock(), "v1", media, ce.snap_fps(29.97))
    assert cold == warm == "00:59:55:00"
    probe.assert_called_once()
    # FCPXML and Premiere XML: the same mode either way.
    for tc in (cold, warm):
        spec = comments._export_drop_frame(ce.snap_fps(29.97), None, None, tc)
        assert 'tcFormat="NDF"' in ce.to_fcpxml([], spec, "Demo", 1800)
        assert "<displayformat>NDF</displayformat>" in ce.to_premiere_xml([], spec, "Demo", 1800)


def test_a_file_with_no_timecode_is_remembered_as_none_and_falls_back_to_drop_frame():
    from apps.api.routers import comments

    store: dict = {}

    class R:
        def get(self, k):
            return store.get(k)

        def set(self, k, v, ex=None):
            store[k] = v

    media = SimpleNamespace(id=1, s3_key_raw="raw/x.mov")
    with patch("apps.api.services.redis_service.get_redis", return_value=R()), \
         patch.object(comments, "_probe_source_timecode", return_value=None) as probe:
        assert comments._export_source_timecode(MagicMock(), "v2", media, ce.snap_fps(29.97)) is None
        assert comments._export_source_timecode(MagicMock(), "v2", media, ce.snap_fps(29.97)) is None
    probe.assert_called_once()
    assert comments._export_drop_frame(ce.snap_fps(29.97), None, None, None).drop_frame is True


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


def _export(client, mock_db, auth_headers, query, source_tc="00:59:55;00", fps=29.97):
    import uuid
    from datetime import datetime, timezone

    asset = MagicMock(id=uuid.uuid4(), asset_type=ce_asset_video(), deleted_at=None)
    asset.name = "Demo"
    version = MagicMock(id=uuid.uuid4(), version_number=2, deleted_at=None)
    media = MagicMock(fps=fps, duration_seconds=60.0, s3_key_raw="raw/x.mov")
    c = MagicMock(id=uuid.uuid4(), parent_id=None, author_id=None, guest_author_id=None, body="Fix logo",
                  timecode_start=2.52, timecode_end=None, resolved=False,
                  created_at=datetime(2026, 7, 13, tzinfo=timezone.utc))
    mock_db.first.side_effect = [asset, version, media]
    mock_db.order_by.return_value = mock_db
    mock_db.all.side_effect = [[c]]
    out = subprocess.CompletedProcess(["ffprobe"], 0, json.dumps({
        "streams": [{"codec_type": "video", "tags": {"timecode": source_tc}}] if source_tc else [],
        "format": {"tags": {}},
    }), "")
    with patch("apps.api.routers.comments.require_asset_access"), \
         patch("apps.api.routers.comments._cached_source_timecode", return_value=None), \
         patch("apps.api.routers.comments.s3_service.generate_internal_presigned_get_url", return_value="http://x"), \
         patch("subprocess.run", return_value=out):
        return client.get(f"/assets/{asset.id}/comments/export?version_id={version.id}&{query}", headers=auth_headers)


@pytest.mark.parametrize("query,mode,record", [
    ("format=edl", "DROP FRAME", "00:59:57;15"),                       # the source's ';'
    ("format=edl&drop_frame=false", "NON-DROP FRAME", "00:59:57:15"),   # forced NDF
    ("format=edl&start_tc=01:00:00:00", "NON-DROP FRAME", "01:00:02:15"),  # given ':' start
    ("format=edl&start_tc=01:00:00;00", "DROP FRAME", "01:00:02;15"),
])
def test_edl_drop_frame_resolved_before_the_start_is_read(client, mock_db, auth_headers, query, mode, record):
    r = _export(client, mock_db, auth_headers, query)
    assert r.status_code == 200, r.text
    assert f"FCM: {mode}" in r.text
    assert record in r.text


def test_avid_forced_drop_frame_over_a_non_drop_source(client, mock_db, auth_headers):
    r = _export(client, mock_db, auth_headers, "format=avid&drop_frame=true", source_tc="00:59:55:00")
    assert r.status_code == 200, r.text
    assert "00:59:57;15" in r.text


@pytest.mark.parametrize("query", [
    "format=edl&start_tc=00:01:00;00",                    # a label that doesn't exist
    "format=edl&start_tc=01:00:00;00&drop_frame=false",   # contradicts the asked mode
    "format=avid&start_tc=00:10:00:00&drop_frame=true",
])
def test_refused_starts(client, mock_db, auth_headers, query):
    assert _export(client, mock_db, auth_headers, query).status_code == 422
