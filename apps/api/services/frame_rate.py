"""Frame rates, exactly (fork), the server's side of apps/web/lib/frame-rate.

A rate is a fraction: 24 is 24/1 and 23.976 is 24000/1001, never the same
rate. The database keeps a file's rate as a float (`MediaFile.fps`, from the
stream's own fraction); `exact_rate` gives the fraction back, and the
timecode answer sends it so no one has to guess from a rounded number.

Variable frame rate: a stream whose nominal rate (`r_frame_rate`) and real
average (`avg_frame_rate`) disagree has no single frame length. Interlaced
video whose nominal rate is its field rate (59.94 for 29.97i) isn't
variable. See docs/frame-rates.md.
"""
from __future__ import annotations

from typing import Optional

NTSC_BASES = (24, 30, 48, 60, 120)


def exact_rate(fps: Optional[float]) -> Optional[tuple[int, int]]:
    """(num, den) for a rate: n×1000/1001 within 0.005 of an NTSC rate, whole
    rates over 1, anything else to the thousandth. None for nothing."""
    if fps is None:
        return None
    try:
        fps = float(fps)
    except (TypeError, ValueError):
        return None
    if not fps > 0 or fps != fps or fps == float("inf"):
        return None
    for base in NTSC_BASES:
        if abs(fps - base * 1000 / 1001) < 0.005:
            return base * 1000, 1001
    if abs(fps - round(fps)) < 0.001:
        return round(fps), 1
    return round(fps * 1000), 1000


def parse_ratio(text: object) -> Optional[float]:
    """ffprobe's "24000/1001" (or "25") as a number; None for 0/0 or junk."""
    if not isinstance(text, str) or not text:
        return None
    num, sep, den = text.partition("/")
    try:
        n = float(num)
        d = float(den) if sep else 1.0
    except ValueError:
        return None
    if d == 0 or n <= 0:
        return None
    return n / d


INTERLACED = {"tt", "bb", "tb", "bt"}

# How much the first frames' spacing may wander and still be called even: a
# tenth of a frame (timestamps are rounded to the container's tick).
_EVEN = 0.1


def is_variable(nominal: Optional[float], average: Optional[float], tolerance: float = 0.002,
                field_order: Optional[str] = None) -> Optional[bool]:
    """Whether nominal and average rates disagree (more than 0.2%): a hint of
    a variable frame rate, not proof either way. A nominal rate twice the
    average is a field rate only where the stream says it is interlaced
    (its field order); elsewhere it is a disagreement like any other. None
    when either rate is unknown."""
    if not nominal or not average:
        return None
    if abs(nominal - average) / average <= tolerance:
        return False
    if field_order in INTERLACED and abs(nominal - 2 * average) / average <= tolerance:
        return False
    return True


def evenly_spaced(pts: list[float], fps: float) -> Optional[bool]:
    """Whether sampled frame timestamps sit one frame apart (sorted, as
    packets come in decode order). None with too few to say."""
    times = sorted(t for t in pts if t is not None)
    if len(times) < 24 or not fps:
        return None
    step = 1 / fps
    gaps = [b - a for a, b in zip(times, times[1:])]
    return all(abs(g - step) <= _EVEN * step for g in gaps)


def rate_info(stream: dict, sample_pts: Optional[list[float]] = None) -> dict:
    """A video stream's frame-rate mode, from what one quick look can tell:

    - "variable" (suspected): nominal and average disagree, or the sampled
      first frames aren't one frame apart;
    - "constant": nominal and average agree and the sampled first frames are
      evenly spaced. Evidence, not a guarantee for the whole file;
    - "unknown": not enough to say (no rates, or no sample).

    `vfr` is True, False or None to match.
    """
    nominal = parse_ratio(stream.get("r_frame_rate"))
    average = parse_ratio(stream.get("avg_frame_rate"))
    field_order = stream.get("field_order") if isinstance(stream.get("field_order"), str) else None
    disagree = is_variable(nominal, average, field_order=field_order)
    frame_fps = average if field_order in INTERLACED and nominal and average and nominal > 1.5 * average else (nominal or average)
    even = evenly_spaced(sample_pts or [], frame_fps or 0) if frame_fps else None
    if disagree or even is False:
        mode = "variable"
    elif disagree is False and even:
        mode = "constant"
    else:
        mode = "unknown"
    return {
        "avg_fps": average,
        "frame_rate_mode": mode,
        "vfr": {"variable": True, "constant": False}.get(mode),
        "interlaced": field_order in INTERLACED if field_order else None,
    }
