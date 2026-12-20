"""Comps delivered for VFX shots (fork): which shot and version a file is,
by its name, and whether it will cut in (its length against the shot with
handles, its frame rate, its version number against the ones before it)."""
from __future__ import annotations

import re
from typing import Optional

#: Video formats a comp can come in (what uploads take as video); image
#: sequences (DPX, EXR) don't, and MXF isn't taken as video yet.
VIDEO_EXT = (".mov", ".mp4", ".m4v", ".avi", ".mkv", ".webm", ".mpg", ".mpeg", ".wmv")
STATUSES = ("review", "notes", "approved", "final")
#: The tracker's status for a shot when one of its versions is set so.
TRACKER_STATUS = {"review": "Review", "notes": "Changes", "approved": "Approved", "final": "Final"}

_SHOT = re.compile(r"^([A-Za-z]{2,6}[_-]\d{2,4}[_-]\d{2,4}[A-Za-z]?)")
_VERSION = re.compile(r"(?:^|[_\-. ])v(\d{1,4})(?=$|[_\-. ])", re.I)


def _norm(s: str) -> str:
    return re.sub(r"[\s_\-.]+", "_", (s or "").strip()).lower()


def parse_name(name: str, known: list[str]) -> tuple[str, Optional[int]]:
    """(shot ID, version) from a file's name: the longest known shot ID it
    starts with, else something shaped like one; the last "v003" in it."""
    stem = re.sub(r"\.[A-Za-z0-9]{2,5}$", "", (name or "").strip())
    n = _norm(stem)
    shot = ""
    for k in sorted(known, key=len, reverse=True):
        kn = _norm(k)
        if kn and (n == kn or n.startswith(kn + "_")):
            shot = k
            break
    if not shot:
        m = _SHOT.match(stem)
        shot = m.group(1) if m else ""
    vs = _VERSION.findall(stem)
    return shot, (int(vs[-1]) if vs else None)


def length_of(frame_count: Optional[int], duration: Optional[float], fps: Optional[float]) -> tuple[Optional[float], bool]:
    """(frames, exact): the file's own frame count where it states one (a
    QuickTime or MP4 sample table), else its duration times its frame rate,
    an estimate that can be a fraction of a frame either way."""
    if frame_count:
        return float(frame_count), True
    if duration and fps:
        return duration * fps, False
    return None, False


def checks(*, frames: Optional[float], fps: Optional[float], cut_frames: Optional[int], handles: int,
           cut_fps: Optional[float], version: Optional[int], earlier: list[Optional[int]],
           width: Optional[int] = None, height: Optional[int] = None, exact: bool = True) -> list[dict]:
    """Whether a delivered comp will cut in: [{"ok": bool | None, "text"}].
    None: nothing to say yet (still processing, or the shot isn't in the cut).

    `frames` is exact (the file's own count) or estimated from its duration
    (`exact` False). Exact: right only when it is the length wanted, a frame
    off is a frame off. Estimated: within half a frame is a match, and within
    a frame and a half can't be told from rounding, so it's said, not flagged."""
    out: list[dict] = []
    if frames is not None and cut_frames:
        want = cut_frames + 2 * handles
        n = int(round(frames))
        about = "" if exact else "about "
        how = "" if exact else " (from its duration; the file doesn't state its frame count)"
        near = (lambda target: n == target) if exact else (lambda target: abs(frames - target) <= 0.5)
        unsure = (lambda target: False) if exact else (lambda target: abs(frames - target) < 1.5)
        if near(want):
            out.append({"ok": True, "text": f"{about}{n} frames: the cut's {cut_frames} with {handles} handles each side{how}."})
        elif near(cut_frames):
            out.append({"ok": False, "text": f"{about}{n} frames: the cut's length with no handles (wanted {want} with {handles} each side){how}."})
        elif unsure(want) or unsure(cut_frames):
            target = want if unsure(want) else cut_frames
            out.append({"ok": None, "text": f"About {frames:.1f} frames{how}: within a frame of {target}, too close to tell from rounding."})
        elif exact and abs(n - want) == 1:
            out.append({"ok": False, "text": f"{n} frames: one frame {'short of' if n < want else 'more than'} the cut's {cut_frames} with {handles} handles each side ({want})."})
        elif n < want:
            frames = n
            out.append({"ok": False, "text": f"{frames} frames: {want - frames} short of the cut's {cut_frames} with {handles} handles each side ({want}). The shot may have been lengthened since it was pulled."})
        else:
            frames = n
            out.append({"ok": False, "text": f"{frames} frames: {frames - want} more than the cut's {cut_frames} with {handles} handles each side ({want}). The shot may have been shortened since it was pulled."})
    elif cut_frames is None:
        out.append({"ok": None, "text": "The shot isn't in the current cut, so its length can't be checked."})
    if fps and cut_fps and abs(fps - cut_fps) > 0.02:
        out.append({"ok": False, "text": f"{fps:g} fps; the cut is {cut_fps:g}."})
    elif fps and cut_fps:
        out.append({"ok": True, "text": f"{fps:g} fps, as the cut."})
    if width and height:
        out.append({"ok": None, "text": f"{width}×{height}."})
    if version is not None:
        prior = sorted(v for v in earlier if v is not None)
        if version in prior:
            out.append({"ok": False, "text": f"There's already a v{version:03d} of this shot."})
        elif prior and version != prior[-1] + 1 and version > prior[-1]:
            gap = ", ".join(f"v{v:03d}" for v in range(prior[-1] + 1, version))
            out.append({"ok": False, "text": f"Comes after v{prior[-1]:03d}: {gap} missing?"})
        elif prior and version < prior[-1]:
            out.append({"ok": None, "text": f"Older than the newest here (v{prior[-1]:03d})."})
    else:
        out.append({"ok": False, "text": "No version number in its name (like _v003)."})
    return out


def tc_frames(tc: Optional[str], fps: Optional[float]) -> Optional[int]:
    """Frames from "hh:mm:ss:ff" at a whole-frame rate; None for drop-frame
    (";") or anything else that can't be counted plainly."""
    import re as _re

    m = _re.fullmatch(r"(\d{1,2}):(\d{2}):(\d{2}):(\d{2})", (tc or "").strip())
    if not m or not fps:
        return None
    base = int(round(fps))
    h, mi, s, f = (int(x) for x in m.groups())
    return ((h * 60 + mi) * 60 + s) * base + f


def alignment(*, frames: Optional[float], exact: bool, cut_frames: Optional[int], handles: int,
              manual: Optional[int] = None, tc_head: Optional[int] = None) -> dict:
    """Which frame of a delivered comp is the shot's first: {"head": frames
    before the shot or None when it can't be told, "how", "guess"}.

    In order: a head set by hand; the comp's own start timecode against the
    plate's, when that lands inside the comp; the comp's length, when it is
    the shot with its handles both sides (head = handles) or the shot alone
    (head = 0). Anything else (short, or extra frames that could be at
    either end) is ambiguous: no head, and a guess to start from."""
    if manual is not None:
        return {"head": int(manual), "how": "manual", "guess": int(manual)}
    if frames is None or not cut_frames:
        return {"head": None, "how": "unknown", "guess": handles}
    extra_f = frames - cut_frames
    if tc_head is not None and 0 <= tc_head <= max(0, round(extra_f)):
        return {"head": int(tc_head), "how": "timecode", "guess": int(tc_head)}
    close = (lambda a, b: round(a) == b) if exact else (lambda a, b: abs(a - b) <= 0.5)
    if close(extra_f, 2 * handles):
        return {"head": handles, "how": "handles", "guess": handles}
    if close(extra_f, 0):
        return {"head": 0, "how": "no_handles", "guess": 0}
    extra = int(round(extra_f))
    if extra < 0:
        return {"head": None, "how": "short", "guess": 0}
    return {"head": None, "how": "ambiguous", "guess": min(handles, extra // 2)}


def probe(url: str, timeout: float = 30.0) -> dict:
    """The file's own frame count and start timecode, from its header
    (ffprobe reads a QuickTime's sample table without reading the frames):
    {"frames": int | None, "tc": str | None}."""
    import json as _json
    import subprocess

    cmd = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
           "stream=nb_frames:stream_tags=timecode:format_tags=timecode", "-of", "json", url]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        data = _json.loads(res.stdout or "{}")
    except Exception:  # noqa: BLE001 - no probe: estimates stand
        return {"frames": None, "tc": None}
    stream = (data.get("streams") or [{}])[0]
    try:
        n = int(stream.get("nb_frames") or 0) or None
    except (TypeError, ValueError):
        n = None
    tc = (stream.get("tags") or {}).get("timecode") or ((data.get("format") or {}).get("tags") or {}).get("timecode")
    return {"frames": n, "tc": tc or None}


#: Best first: the version that drives the shot's tracker status.
RANK = {"final": 3, "approved": 2, "notes": 1, "review": 0}


def tracker_decision(statuses: list[str], current: str, extra: dict) -> tuple[Optional[str], dict, bool]:
    """What a shot's tracker status becomes after its versions change (fork):
    (the new status or None to leave it, the shot's new `extra`, whether a
    status set by hand is standing in the way).

    The tracker follows the shot's best version that's Approved or Final.
    With none (an approval taken back, or moved to another shot) it goes back
    to what it was before deliveries first set it. Notes and In review don't
    move it, so a newer version arriving leaves an older approval standing.
    A status set by hand since deliveries last set it is never overwritten.
    `extra` keeps, under "_delivery", "set" (what deliveries last set) and
    "pre" (what it was before); its other keys (custom columns) are kept."""
    ex = dict(extra or {})
    mine = dict(ex.get("_delivery") or {})
    set_by = mine.get("set")
    current = current or ""
    if set_by is not None and current != set_by:
        return None, ex, True
    approved = [s for s in statuses if s in ("approved", "final")]
    if approved:
        best = max(approved, key=lambda s: RANK[s])
        target = TRACKER_STATUS[best]
        if set_by is None:
            mine["pre"] = current
        mine["set"] = target
        ex["_delivery"] = mine
        return (target if target != current else None), ex, False
    if set_by is None:
        return None, ex, False
    target = mine.get("pre", "") or ""
    ex.pop("_delivery", None)
    return (target if target != current else None), ex, False
