"""Change lists for sound (fork): what picture changed between two cuts, in
the shape sound and music editors conform from.

A zip with, for each reel:
  - Reel N change list.csv: every change in order, with the new and old
    record timecode, its length, and how far everything after it has moved
    (the running shift), which is what a sound editor walks a session with;
  - Reel N old.edl / Reel N new.edl: CMX 3600 EDLs of the picture as it was
    and as it is, for conform tools that compare two EDLs (Conformalizer,
    EdiLoad, Matchbox and the like);
and one change list for the whole cut.
"""
from __future__ import annotations

import csv
import io
import re
import zipfile

from .aaf_import import timecode
from .cut_diff import visible

ACTION = {"added": "Insert", "removed": "Delete", "replaced": "Replace", "trimmed": "Trim", "moved": "Move"}


def reel_of(frame: int, reels: list[dict]) -> int:
    """The reel a record frame is in: the last reel break at or before it."""
    n = 1
    for r in sorted(reels or [], key=lambda r: int(r["frame"])):
        if int(r["frame"]) <= frame:
            n = int(r["reel"])
    return n


def _tape(ev: dict) -> str:
    name = (ev.get("tape") or ev.get("clip") or "AX").strip()
    return re.sub(r"[^A-Za-z0-9_.-]", "_", name)[:32] or "AX"


def edl(title: str, events: list[dict], fps: int) -> str:
    """CMX 3600, picture only. Source timecode from the clip's own frames."""
    lines = [f"TITLE: {title}", "FCM: NON-DROP FRAME", ""]
    for n, ev in enumerate(events, 1):
        sfps = int(ev.get("src_fps") or fps)
        s_in = ev.get("src_in")
        s_out = ev.get("src_out")
        if s_in is None:
            s_in, s_out = 0, ev["rec_out"] - ev["rec_in"]
        a, b = min(s_in, s_out), max(s_in, s_out)
        if b == a:
            b = a + 1
        lines.append(f"{n:03d}  {_tape(ev):<32} V     C        {timecode(a, sfps)} {timecode(b, sfps)} "
                     f"{timecode(ev['rec_in'], fps)} {timecode(ev['rec_out'], fps)}")
        if ev.get("clip"):
            lines.append(f"* FROM CLIP NAME: {ev['clip']}")
        if ev.get("speed") not in (None, 1.0):
            lines.append(f"* SPEED: {ev['speed']:g}")
        lines.append("")
    return "\r\n".join(lines)


def _row(c: dict, fps_new: int, fps_old: int, reels_new: list[dict], reels_old: list[dict], running: int) -> dict:
    n, o = c.get("new"), c.get("old")
    reel = reel_of(n["rec_in"] if n else c["at"], reels_new)
    length = (n["rec_out"] - n["rec_in"]) if n else -(o["rec_out"] - o["rec_in"]) if o else 0
    return {
        "Reel": reel,
        "Action": ACTION.get(c["kind"], c["kind"]) + (" (overlay)" if c.get("overlay") else ""),
        "New in": timecode(n["rec_in"], fps_new) if n else timecode(c["at"], fps_new),
        "New out": timecode(n["rec_out"], fps_new) if n else "",
        "Old in": timecode(o["rec_in"], fps_old) if o else "",
        "Old out": timecode(o["rec_out"], fps_old) if o else "",
        "Length (frames)": length,
        "Head (frames)": c.get("head") or 0,
        "Tail (frames)": c.get("tail") or 0,
        "Change in length (frames)": c.get("length") or 0,
        # How far everything after this change now sits from where it was.
        "Shift after (frames)": running,
        "Clip": (n or o or {}).get("clip") or "",
        "Was": (o or {}).get("clip") or "" if c["kind"] == "replaced" else "",
        "Old reel": reel_of(o["rec_in"], reels_old) if o else "",
    }


def _csv(rows: list[dict]) -> str:
    buf = io.StringIO()
    if not rows:
        return "No picture changes\r\n"
    w = csv.DictWriter(buf, fieldnames=list(rows[0].keys()), lineterminator="\r\n")
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()


def package(*, name: str, diff: dict, old_pic: list, old_tracks: list, new_pic: list, new_tracks: list,
            fps_old: int, fps_new: int, reels_old: list[dict], reels_new: list[dict]) -> bytes:
    rows = []
    running = 0
    for c in diff.get("changes") or []:
        if not c.get("overlay"):
            running += int(c.get("length") or 0)
        rows.append(_row(c, fps_new, fps_old, reels_new, reels_old, running))
    ev_old = visible(old_pic, old_tracks)
    ev_new = visible(new_pic, new_tracks)
    reels = sorted({r["Reel"] for r in rows} | {reel_of(e["rec_in"], reels_new) for e in ev_new} or {1})
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{name} change list.csv", "\ufeff" + _csv(rows))
        for reel in reels:
            z.writestr(f"Reel {reel} change list.csv", "\ufeff" + _csv([r for r in rows if r["Reel"] == reel]))
            z.writestr(f"Reel {reel} new.edl", edl(f"{name} R{reel} NEW", [e for e in ev_new if reel_of(e["rec_in"], reels_new) == reel], fps_new))
            z.writestr(f"Reel {reel} old.edl", edl(f"{name} R{reel} OLD", [e for e in ev_old if reel_of(e["rec_in"], reels_old) == reel], fps_old))
    return out.getvalue()
