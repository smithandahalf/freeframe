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


def is_variable(nominal: Optional[float], average: Optional[float], tolerance: float = 0.002) -> Optional[bool]:
    """Whether a stream's frame rate varies: its nominal and average rates
    disagree by more than 0.2%. A nominal rate twice the average is a field
    rate (interlaced), not variable. None when either is unknown."""
    if not nominal or not average:
        return None
    if abs(nominal - average) / average <= tolerance:
        return False
    if abs(nominal - 2 * average) / average <= tolerance:
        return False
    return True


def rate_info(stream: dict) -> dict:
    """A video stream's rates, for the timecode answer and its cache."""
    nominal = parse_ratio(stream.get("r_frame_rate"))
    average = parse_ratio(stream.get("avg_frame_rate"))
    return {"avg_fps": average, "vfr": is_variable(nominal, average)}
