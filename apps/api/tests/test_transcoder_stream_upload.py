"""Segments are uploaded while ffmpeg is still encoding (fork), so "Finishing"
only has the last segment of each variant and the playlists left to send."""
import time
from pathlib import Path
from unittest.mock import MagicMock

from packages.transcoder.ffmpeg_transcoder import FFmpegTranscoder, _SegmentStreamer, _numbered


def _transcoder(sent: list) -> FFmpegTranscoder:
    s3 = MagicMock()
    s3.upload_file = lambda path, bucket, key, **kw: sent.append(key)
    return FFmpegTranscoder(s3, "bucket")


def _write(root: Path, rel: str) -> None:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"\0" * 8)


def _wait_for(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end and not cond():
        time.sleep(0.02)


def test_finished_segments_go_up_during_the_encode_but_not_the_newest_or_playlists(tmp_path):
    sent: list = []
    t = _transcoder(sent)
    hls = tmp_path / "hls"
    for rel in ("0/seg_000.ts", "0/seg_001.ts", "0/seg_002.ts", "0/playlist.m3u8", "1/seg_000.ts"):
        _write(hls, rel)
    streamer = _SegmentStreamer(t, hls, "out", poll_seconds=0.02).start()
    _wait_for(lambda: len(sent) >= 2)
    done = streamer.stop()
    assert sorted(sent) == ["out/0/seg_000.ts", "out/0/seg_001.ts"]
    assert done == {"0/seg_000.ts", "0/seg_001.ts"}
    # Stopping twice is harmless and answers the same.
    assert streamer.stop() == done


def test_finalize_sends_only_what_is_left_and_returns_every_key(tmp_path):
    sent: list = []
    t = _transcoder(sent)
    hls = tmp_path / "hls"
    for rel in ("master.m3u8", "0/playlist.m3u8", "0/seg_000.ts", "0/seg_001.ts"):
        _write(hls, rel)
    keys = t._upload_directory(hls, "out", already_sent={"0/seg_000.ts"})
    assert sorted(sent) == ["out/0/playlist.m3u8", "out/0/seg_001.ts", "out/master.m3u8"]
    assert keys == ["out/0/playlist.m3u8", "out/0/seg_000.ts", "out/0/seg_001.ts", "out/master.m3u8"]


def test_segments_sort_by_number_past_999():
    names = [Path("v/seg_1000.ts"), Path("v/seg_999.ts"), Path("v/seg_001.ts")]
    assert [p.name for p in sorted(names, key=_numbered)] == ["seg_001.ts", "seg_999.ts", "seg_1000.ts"]
