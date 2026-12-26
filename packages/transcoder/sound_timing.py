"""Where the sound sits against the picture in review streams (fork).

AAC is encoded in blocks of 1024 samples that lean on the block before, so an
encoder puts one block of its own ahead of the programme. In our fragmented MP4
the picture starts at 0 with no edit list (see HLS_TIMING_ARGS), so that block
played as if it were programme and all the sound came 1024 samples (21 ms at
48 kHz) late. It also moved each segment's sound away from its picture by a
block: clearing the buffer at a picture boundary, as a quality switch does, lost
a block every time, and in Chrome the sound then ran 21 ms further ahead with
each switch.

Nothing is cut to fix it. An edit list on the sound alone, in the header, says
where the programme starts, and the player skips the encoder's block. The
picture gets none: its first frame stays at 0.
"""
from __future__ import annotations

import math
import os
import struct
from pathlib import Path
from typing import Iterator, Optional

# What ffmpeg's AAC encoder puts ahead of the programme, at any sample rate.
AAC_ENCODER_DELAY = 1024

# Sound and picture that start this close together (seconds) start together.
_TOGETHER = 0.0005


def _start(stream: dict) -> Optional[float]:
    try:
        value = float(stream.get("start_time"))
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def sound_after_picture(video: dict, audio: dict) -> float:
    """Seconds the file starts its sound after its picture; negative when the
    picture is the later one, 0 when they start together or can't be read."""
    v, a = _start(video), _start(audio)
    if v is None or a is None or abs(a - v) < _TOGETHER:
        return 0.0
    return a - v


def silence_filter(seconds: float) -> Optional[str]:
    """Silence ahead of sound that starts after the picture. The muxer starts
    every track at 0, which dropped the wait and played the sound early.

    A picture that starts after the sound needs nothing: ffmpeg holds its first
    frame from 0 until its time, on the frame grid."""
    if seconds <= 0:
        return None
    return f"asetpts=PTS-STARTPTS,adelay=delays={seconds * 1000:.4f}:all=1"


# ── the edit list ────────────────────────────────────────────────────────────

def _boxes(b: bytes, start: int, end: int) -> Iterator[tuple[int, int, bytes]]:
    """(offset, size, type) of the boxes in b[start:end]."""
    while start + 8 <= end:
        size, kind = struct.unpack_from(">I4s", b, start)
        if size < 8 or start + size > end:
            raise ValueError("unexpected MP4 structure")
        yield start, size, kind
        start += size


def _child(b: bytes, box: tuple[int, int, bytes], kind: bytes) -> Optional[tuple[int, int, bytes]]:
    return next((c for c in _boxes(b, box[0] + 8, box[0] + box[1]) if c[2] == kind), None)


def _timescale(b: bytes, box: tuple[int, int, bytes]) -> tuple[int, int]:
    """(timescale, duration) of an mdhd or mvhd box."""
    if b[box[0] + 8]:
        return struct.unpack_from(">IQ", b, box[0] + 28)
    return struct.unpack_from(">II", b, box[0] + 20)


def start_sound_at(moov: bytes, delay_seconds: float) -> bytes:
    """`moov` with an edit list on each sound track that starts `delay_seconds`
    in. Raises ValueError for anything it doesn't recognise, or a track that has
    an edit list already."""
    [root] = list(_boxes(moov, 0, len(moov)))
    if root[2] != b"moov":
        raise ValueError("not a moov box")
    mvhd = _child(moov, root, b"mvhd")
    movie_scale, _ = _timescale(moov, mvhd)
    out, grown = bytearray(moov), 0
    for trak in _boxes(moov, 8, len(moov)):
        if trak[2] != b"trak":
            continue
        mdia = _child(moov, trak, b"mdia")
        hdlr = _child(moov, mdia, b"hdlr")
        if moov[hdlr[0] + 16:hdlr[0] + 20] != b"soun":
            continue
        if _child(moov, trak, b"edts"):
            raise ValueError("the sound has an edit list already")
        scale, length = _timescale(moov, _child(moov, mdia, b"mdhd"))
        skip = round(delay_seconds * scale)
        # 0 for a fragmented file, whose length isn't in its header: to the end.
        # Rounded up, so the end of the programme is never cut.
        shown = math.ceil(max(0, length - skip) * movie_scale / scale) if length else 0
        elst = struct.pack(">I4sIIIiHH", 28, b"elst", 0, 1, shown, skip, 1, 0)
        edts = struct.pack(">I4s", 8 + len(elst), b"edts") + elst
        at = mdia[0] + grown
        out[at:at] = edts
        struct.pack_into(">I", out, trak[0] + grown, trak[1] + len(edts))
        grown += len(edts)
    struct.pack_into(">I", out, 0, len(out))
    return bytes(out)


def fix_stream_headers(hls_dir: Path, delay_seconds: float) -> int:
    """Say where the programme starts in every rendition's header. Returns how
    many. The segments aren't touched."""
    done = 0
    for header in sorted(hls_dir.rglob("init*.mp4")):
        data = header.read_bytes()
        moov = next(x for x in _boxes(data, 0, len(data)) if x[2] == b"moov")
        fixed = start_sound_at(data[moov[0]:moov[0] + moov[1]], delay_seconds)
        header.write_bytes(data[:moov[0]] + fixed + data[moov[0] + moov[1]:])
        done += 1
    return done


def _move_chunks(moov: bytearray, box: tuple[int, int, bytes], by: int) -> None:
    """Add `by` to every chunk offset under `box`."""
    for kid in _boxes(moov, box[0] + 8, box[0] + box[1]):
        if kid[2] in (b"trak", b"mdia", b"minf", b"stbl"):
            _move_chunks(moov, kid, by)
        elif kid[2] in (b"stco", b"co64"):
            wide = kid[2] == b"co64"
            [count] = struct.unpack_from(">I", moov, kid[0] + 12)
            form, at = f">{count}{'Q' if wide else 'I'}", kid[0] + 16
            moved = [o + by for o in struct.unpack_from(form, moov, at)]
            if not wide and moved and max(moved) > 0xFFFFFFFF:
                raise ValueError("chunk offsets would not fit")
            struct.pack_into(form, moov, at, *moved)


def fix_download(path: Path, delay_seconds: float) -> None:
    """The same for a finished MP4 whose header is at the front (faststart)."""
    size = path.stat().st_size
    with path.open("rb") as src:
        at = 0
        while True:
            src.seek(at)
            head = src.read(16)
            if len(head) < 8:
                raise ValueError("no moov box")
            n, kind = struct.unpack_from(">I4s", head)
            if n == 1:
                [n] = struct.unpack_from(">Q", head, 8)
            if kind == b"moov":
                break
            if kind == b"mdat" or n < 8:
                raise ValueError("the header isn't at the front")
            at += n
        src.seek(at)
        moov = src.read(n)
        fixed = bytearray(start_sound_at(moov, delay_seconds))
        _move_chunks(fixed, (0, len(fixed), b"moov"), len(fixed) - len(moov))
        part = path.with_name(path.name + ".part")
        try:
            with part.open("wb") as dst:
                src.seek(0)
                dst.write(src.read(at))
                dst.write(fixed)
                src.seek(at + n)
                while chunk := src.read(8 * 1024 * 1024):
                    dst.write(chunk)
            if part.stat().st_size != size + len(fixed) - len(moov):
                raise ValueError("the copy came out the wrong size")
            os.replace(part, path)
        finally:
            part.unlink(missing_ok=True)
