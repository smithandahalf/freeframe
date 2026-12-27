"""The sound sits on its picture in review streams, and none of it is cut (fork).
See packages/transcoder/sound_timing.py."""
import json
import shutil
import struct
import subprocess

import pytest

from packages.transcoder import sound_timing as st
from packages.transcoder.ffmpeg_transcoder import DOWNLOAD_TIMING_ARGS, HLS_TIMING_ARGS


def _box(kind: bytes, *parts: bytes) -> bytes:
    body = b"".join(parts)
    return struct.pack(">I4s", 8 + len(body), kind) + body


def _track(kind: bytes, scale: int, length: int, offsets=(), wide=False, extra=b"") -> bytes:
    table = _box(b"co64" if wide else b"stco",
                 struct.pack(f">II{len(offsets)}{'Q' if wide else 'I'}", 0, len(offsets), *offsets))
    return _box(b"trak", _box(b"tkhd", bytes(84)), extra, _box(
        b"mdia",
        _box(b"mdhd", struct.pack(">IIIIII", 0, 0, 0, scale, length, 0)),
        _box(b"hdlr", bytes(8), kind, bytes(13)),
        _box(b"minf", _box(b"stbl", table)),
    ))


def _moov(*tracks: bytes) -> bytes:
    return _box(b"moov", _box(b"mvhd", struct.pack(">IIIII", 0, 0, 0, 1000, 0), bytes(80)), *tracks)


def _find(data: bytes, kind: bytes) -> list[int]:
    out, at = [], data.find(kind)
    while at >= 0:
        out.append(at + 4)
        at = data.find(kind, at + 1)
    return out


def _whole(data: bytes) -> None:
    """Every box still ends where the next begins, all the way down."""
    for at, size, kind in st._boxes(data, 0, len(data)):
        if kind in (b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts"):
            _whole(data[at + 8:at + size])


def test_only_the_sound_gets_an_edit_list():
    before = _moov(_track(b"vide", 24000, 0), _track(b"soun", 48000, 0))
    after = st.start_sound_at(before, 1024 / 48000)
    _whole(after)
    [at] = _find(after, b"elst")
    # version, one entry, to the end (its length isn't known), 1024 in, normal speed
    assert struct.unpack_from(">IIIiHH", after, at) == (0, 1, 0, 1024, 1, 0)
    assert after.find(b"vide") < at < after.find(b"soun")
    assert after.replace(after[at - 16:at + 20], b"")[4:].count(b"trak") == 2


@pytest.mark.parametrize("rate", [32000, 44100, 48000, 96000])
def test_the_encoders_block_is_1024_samples_at_any_rate(rate):
    after = st.start_sound_at(_moov(_track(b"soun", rate, 0)), st.AAC_ENCODER_DELAY / rate)
    assert struct.unpack_from(">i", after, _find(after, b"elst")[0] + 12)[0] == 1024


def test_a_finished_file_is_shown_to_the_end_of_the_programme():
    # 60 s of programme, the encoder's block ahead of it and a part block after.
    after = st.start_sound_at(_moov(_track(b"soun", 48000, 2881536)), 1024 / 48000)
    shown = struct.unpack_from(">I", after, _find(after, b"elst")[0] + 8)[0]
    assert 60_000 <= shown <= 60_011


def test_a_track_that_has_one_already_is_refused():
    with pytest.raises(ValueError):
        st.start_sound_at(_moov(_track(b"soun", 48000, 0, extra=_box(b"edts", bytes(8)))), 1024 / 48000)


@pytest.mark.parametrize("wide", [False, True])
def test_a_downloads_chunks_are_still_where_the_header_says(tmp_path, wide):
    media = b"PICTURE.SOUND..."
    size = len(_moov(_track(b"vide", 24000, 48000, [0], wide), _track(b"soun", 48000, 96000, [0], wide)))
    head = _box(b"ftyp", b"isom")
    at = len(head) + size + 8
    moov = _moov(_track(b"vide", 24000, 48000, [at], wide), _track(b"soun", 48000, 96000, [at + 8], wide))
    path = tmp_path / "download.mp4"
    path.write_bytes(head + moov + _box(b"mdat", media))
    st.fix_download(path, 1024 / 48000)
    data = path.read_bytes()
    _whole(data)
    form = ">Q" if wide else ">I"
    found = [struct.unpack_from(form, data, p + 8)[0] for p in _find(data, b"co64" if wide else b"stco")]
    assert [data[o:o + 8] for o in found] == [b"PICTURE.", b"SOUND..."]
    assert [p.name for p in tmp_path.iterdir()] == ["download.mp4"]


def test_a_header_at_the_back_is_left_alone(tmp_path):
    path = tmp_path / "x.mp4"
    path.write_bytes(_box(b"ftyp", b"isom") + _box(b"mdat", b"abc") + _moov(_track(b"soun", 48000, 10)))
    before = path.read_bytes()
    with pytest.raises(ValueError):
        st.fix_download(path, 1024 / 48000)
    assert path.read_bytes() == before


@pytest.mark.parametrize("video,audio,wait", [
    ("0.000000", "0.500000", 0.5),       # sound comes in half a second later
    ("1.400000", "1.413000", 0.013),     # a transport stream's own clock
    ("0.500000", "0.000000", -0.5),      # the picture is the later one
    ("0.000000", "0.000021", 0.0),       # rounding
    ("0.000000", None, 0.0), (None, "0.5", 0.0), ("N/A", "0.5", 0.0), ("nan", "0.5", 0.0),
])
def test_sound_that_starts_later_waits(video, audio, wait):
    got = st.sound_after_picture({"start_time": video}, {"start_time": audio})
    assert got == pytest.approx(wait)
    assert (st.silence_filter(got) is not None) == (wait > 0)


# ── encoded for real ─────────────────────────────────────────────────────────

def _ffmpeg(*args, cwd=None):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True, timeout=120, cwd=cwd)


def _first_click(path) -> float:
    """When the click is heard, as a player that follows the file plays it."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-copyts", "-i", str(path), "-map", "0:a",
         "-af", "aresample=async=1:first_pts=0:min_hard_comp=0.000001", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"],
        capture_output=True, check=True, timeout=60).stdout
    samples = struct.unpack(f"<{len(raw) // 2}h", raw)
    return next(i for i, s in enumerate(samples) if abs(s) > 6000) / 48000


@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="needs ffmpeg")
@pytest.mark.parametrize("rate", ["24000/1001", "24", "25", "30000/1001", "60000/1001"])
def test_a_click_is_heard_when_it_is_in_the_stream_and_the_download(tmp_path, rate):
    source = tmp_path / "source.mov"
    _ffmpeg("-f", "lavfi", "-i", f"testsrc2=s=320x180:r={rate}:d=5",
            "-f", "lavfi", "-i", "aevalsrc='0.8*between(t,3,3.004)*sin(2*PI*3000*t)':s=48000:d=5",
            "-c:v", "libx264", "-bf", "0", "-c:a", "pcm_s16le", source)
    hls = tmp_path / "0"
    hls.mkdir()
    _ffmpeg("-i", source, "-map", "0:v", "-bf:v:0", "0", "-c:v:0", "libx264", "-map", "0:a",
            "-force_key_frames:v:0", "expr:gte(t,n_forced*2)", "-f", "hls", "-hls_time", "2",
            "-hls_playlist_type", "vod", *HLS_TIMING_ARGS, "-hls_segment_filename", "seg_%03d.m4s",
            "playlist.m3u8", cwd=hls)
    segments = {p.name: p.read_bytes() for p in hls.glob("*.m4s")}
    download = tmp_path / "download.mp4"
    _ffmpeg("-i", hls / "playlist.m3u8", "-c", "copy", *DOWNLOAD_TIMING_ARGS, download)

    assert st.fix_stream_headers(tmp_path, st.AAC_ENCODER_DELAY / 48000) == 1
    st.fix_download(download, st.AAC_ENCODER_DELAY / 48000)

    assert {p.name: p.read_bytes() for p in hls.glob("*.m4s")} == segments
    whole = tmp_path / "whole.mp4"
    whole.write_bytes(b"".join([(hls / "init.mp4").read_bytes(), *(segments[n] for n in sorted(segments))]))
    for path in (whole, download):
        assert _first_click(path) == pytest.approx(_first_click(source), abs=0.0005)
        first = json.loads(subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time",
             "-read_intervals", "%+#1", "-of", "json", str(path)],
            capture_output=True, text=True, check=True).stdout)["packets"][0]
        assert float(first["pts_time"]) == 0


# ── what the transcoder asks for ─────────────────────────────────────────────

_PCM = {"codec_name": "pcm_s16le", "channels": 2}


def _command(**kwargs):
    from apps.api.tests.test_source_copy import _transcode

    return _transcode(["1080p", "720p", "360p"], source_copy=None, **kwargs)[0]


def test_sound_that_starts_with_the_picture_is_encoded_as_it_was():
    assert not any(a.startswith("-filter:a") for a in _command(audio_streams=[_PCM]))
    assert not any(a.startswith("-filter:a") for a in _command(audio_streams=[{**_PCM, "start_time": "0.000000"}]))


def test_sound_that_starts_later_gets_silence_on_every_rung():
    from apps.api.tests.test_source_copy import _H264_8BIT

    cmd = _command(video_stream={**_H264_8BIT, "start_time": "0.000000"},
                   audio_streams=[{**_PCM, "start_time": "0.500000"}])
    for i in range(3):
        assert cmd[cmd.index(f"-filter:a:{i}") + 1] == "asetpts=PTS-STARTPTS,adelay=delays=500.0000:all=1"


def test_a_file_whose_sound_starts_later_is_not_copied():
    from apps.api.tests.test_source_copy import _H264_8BIT, _transcode

    def copied(audio_start):
        cmd = _transcode(["1080p"], video_stream={**_H264_8BIT, "start_time": "0.000000"},
                         audio_streams=[{"codec_name": "aac", "start_time": audio_start}])[0]
        return cmd[cmd.index("-c:v") + 1] == "copy" if "-c:v" in cmd else False

    assert copied("0.000000")
    assert not copied("0.500000")
