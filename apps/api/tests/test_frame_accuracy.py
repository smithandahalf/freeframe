"""Comments and exported markers land on the frame that was on screen.

From upstream #731, against this fork's own rules: `seconds_to_frames` is the
frame a time is in (upstream's `frame_at`), at the exact rate; a range includes
the frame it ends on; and the review stream is fragmented MP4 (HLS_TIMING_ARGS),
whose picture starts at 0 without upstream's cut of the first 1024 samples of
sound, which isn't adopted (see the pull request that brought this in)."""
from datetime import datetime

import pytest

from apps.api.services import comment_export as ce
from apps.api.tests.test_transcoder_audio_bitrate import _encode_cmd


@pytest.mark.parametrize("spec", ce.FPS_TABLE)
def test_any_moment_within_a_frame_is_that_frame(spec):
    for n in (0, 1, 98, 719, 17982, 215784):
        for part in (0.0, 0.25, 0.5, 0.75, 0.99):
            assert ce.seconds_to_frames((n + part) / spec.fps, spec) == n


def test_marker_from_a_player_parked_mid_frame():
    spec = ce.snap_fps(24000 / 1001)
    rows = [ce.CommentRow("1", None, "Reviewer", "", "x", (99 + 0.5) / spec.fps, None, False, datetime(2026, 1, 1), 1)]
    assert ce.build_markers(rows, spec)[0].frames == 99


def test_csv_timecode_from_a_player_parked_mid_frame():
    spec = ce.snap_fps(25)
    row = ce.CommentRow("1", None, "Reviewer", "", "x", 99.5 / 25, None, False, datetime(2026, 1, 1), 1)
    assert "00:00:03:24" in ce.to_csv([row], spec)


def test_a_range_is_as_long_as_the_frames_it_spans():
    spec = ce.snap_fps(25)
    row = ce.CommentRow("1", None, "Reviewer", "", "x", 10.6 / 25, 20.6 / 25, False, datetime(2026, 1, 1), 1)
    # Frame 10 to frame 20, both included, as the viewer shows the range (fork).
    assert ce.build_markers([row], spec)[0].duration_frames == 11


def test_every_rung_is_encoded_to_start_on_its_first_frame():
    """What the real encode below checks, asked of the command the ladder runs."""
    cmd = _encode_cmd()
    rungs = sum(a.startswith("-c:v:") for a in cmd)
    assert rungs == 3
    for i in range(rungs):
        assert cmd[cmd.index(f"-bf:v:{i}") + 1] == "0"
    # The sound is encoded whole (fork): nothing may be cut from it unnoticed.
    assert not any("atrim" in a for a in cmd)


@pytest.mark.parametrize("audio", [True, False])
def test_the_picture_starts_at_zero_in_the_stream(tmp_path, audio):
    """Encoded for real with the ladder's options: the first picture is shown at
    0, when it is decoded, or every position the player reports is late."""
    import json
    import shutil
    import subprocess

    from packages.transcoder.ffmpeg_transcoder import HLS_TIMING_ARGS
    if not shutil.which("ffmpeg"):
        pytest.skip("needs ffmpeg")
    cmd = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=3"]
    if audio:
        cmd += ["-f", "lavfi", "-i", "sine=r=48000:d=3"]
    cmd += ["-map", "0:v", "-c:v:0", "libx264", "-bf:v:0", "0"]
    if audio:
        cmd += ["-map", "1:a"]
    subprocess.run([*cmd, "-f", "hls", "-hls_playlist_type", "vod", *HLS_TIMING_ARGS,
                    "-hls_segment_filename", "seg_%03d.m4s", "playlist.m3u8"],
                   check=True, timeout=60, cwd=tmp_path)
    whole = tmp_path / "whole.mp4"
    whole.write_bytes(b"".join(f.read_bytes() for f in
                               [tmp_path / "init.mp4", *sorted(tmp_path.glob("seg_*.m4s"))]))
    first = json.loads(subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time,dts_time",
         "-read_intervals", "%+#1", "-of", "json", str(whole)],
        capture_output=True, text=True, check=True).stdout)["packets"][0]
    assert float(first["pts_time"]) == float(first["dts_time"]) == 0
