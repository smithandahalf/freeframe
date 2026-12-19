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


def checks(*, frames: Optional[int], fps: Optional[float], cut_frames: Optional[int], handles: int,
           cut_fps: Optional[float], version: Optional[int], earlier: list[Optional[int]],
           width: Optional[int] = None, height: Optional[int] = None) -> list[dict]:
    """Whether a delivered comp will cut in: [{"ok": bool | None, "text"}].
    None: nothing to say yet (still processing, or the shot isn't in the cut)."""
    out: list[dict] = []
    if frames is not None and cut_frames:
        want = cut_frames + 2 * handles
        if abs(frames - want) <= 1:
            out.append({"ok": True, "text": f"{frames} frames: the cut's {cut_frames} with {handles} handles each side."})
        elif abs(frames - cut_frames) <= 1:
            out.append({"ok": False, "text": f"{frames} frames: the cut's length with no handles (wanted {want} with {handles} each side)."})
        elif frames < want:
            out.append({"ok": False, "text": f"{frames} frames: {want - frames} short of the cut's {cut_frames} with {handles} handles each side ({want}). The shot may have been lengthened since it was pulled."})
        else:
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
