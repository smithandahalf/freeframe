"""Picture sync, found on the server (fork).

Where the AAF says the picture cuts, the video should cut too. Around a
dozen of those cuts the worker reads the frames either side (tiny grey
copies, with ffmpeg) and finds where the picture really changes: if it's a
frame later than the AAF says, the picture runs a frame late.

This used to run in the browser of the first editor to open the VFX list,
who had to wait for it. Now it's queued as soon as an AAF is matched with a
video and runs on the worker; the answer is kept on the cut (frame_offset),
and how far it got is kept in Redis for the page to show.
"""
from __future__ import annotations

import json
import logging
import time
from typing import Optional

log = logging.getLogger(__name__)

#: Frames looked at either side of each cut.
SPAN = 5
#: How many cuts, spread through the cut.
LIMIT = 12
_KEY = "picsync:{}"


def _redis():
    from .redis_service import get_redis

    return get_redis()


def status(snapshot_id) -> dict:
    """{"state": idle|queued|checking|done|unsure|failed, ...}"""
    try:
        raw = _redis().get(_KEY.format(snapshot_id))
    except Exception:  # noqa: BLE001 - no Redis: nothing known
        raw = None
    if not raw:
        return {"state": "idle"}
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return {"state": "idle"}


def set_status(snapshot_id, **fields) -> None:
    try:
        _redis().set(_KEY.format(snapshot_id), json.dumps({**fields, "at": time.time()}), ex=7 * 86400)
    except Exception:  # noqa: BLE001
        pass


def queue(snapshot_id, force: bool = False) -> None:
    """Check this cut's picture sync on the worker. `force`: even when it
    has an answer already (Check again)."""
    from ..tasks.celery_app import send_task_safe
    from ..tasks.conform_tasks import picture_sync

    set_status(snapshot_id, state="queued")
    send_task_safe(picture_sync, str(snapshot_id), force)


def pick(frames: list[int], limit: int = LIMIT) -> list[int]:
    """Up to `limit` cut frames, spread through the cut."""
    ordered = sorted(set(int(f) for f in frames))
    step = max(1, len(ordered) // max(1, limit))
    return ordered[::step][:limit]


def _diff(a: bytes, b: bytes) -> float:
    n = min(len(a), len(b))
    if not n:
        return 0.0
    return sum(abs(a[i] - b[i]) for i in range(n)) / n


def vote(lumas: list[bytes], span: int = SPAN) -> Optional[int]:
    """Frames late (+) or early (-) at one cut, from the 2·span+1 frames
    around it (the AAF's first frame of the new shot in the middle); None
    when there's no clear cut there (a dissolve, a still, a black gap)."""
    if len(lumas) != 2 * span + 1:
        return None
    d = [_diff(lumas[j - 1], lumas[j]) for j in range(1, len(lumas))]
    best = max(range(len(d)), key=lambda j: d[j])
    top = sorted(d, reverse=True)
    if top[0] < 8 or top[0] < 2.5 * (top[1] if len(top) > 1 else 0.001):
        return None
    # d[j] is the change into frame j+1-span.
    return best + 1 - span


def decide(votes: list[int]) -> tuple[Optional[int], int, int]:
    """(frames or None when unsure, cuts that answered, how many agreed)."""
    if not votes:
        return None, 0, 0
    counts: dict[int, int] = {}
    for x in votes:
        counts[x] = counts.get(x, 0) + 1
    frames, agreed = max(counts.items(), key=lambda kv: kv[1])
    sure = len(votes) >= 3 and agreed / len(votes) >= 0.6
    return (frames if sure else None), len(votes), agreed


def timeline_base(start_tc: Optional[str], file_fps: Optional[float], aaf_start: int, aaf_fps: float) -> tuple[int, float]:
    """Where the video's first frame sits on the AAF's timeline, and its
    frame rate: its own start timecode when that's near the AAF's start
    (as the trackers do, lib/vfx useSourceBase), else the AAF's start."""
    from ..tasks.conform_tasks import _tc_frames

    if start_tc and file_fps and file_fps > 0:
        f = _tc_frames(start_tc, file_fps)
        if f is not None and abs(f - aaf_start) <= (aaf_fps or 24) * 10:
            return f, float(file_fps)
    return int(aaf_start or 0), float(aaf_fps or 24)


def stream_frames(shift: float | None, fps: float) -> int:
    """Frames the stream puts the picture later than the file, as a player
    sampling half a frame in sees it: a frame starting after that half
    shows the one before."""
    import math

    if not shift or shift <= 0:
        return 0
    return max(0, math.ceil(shift * (fps or 24) - 0.5 - 1e-6))
