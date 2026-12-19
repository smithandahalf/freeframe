"""ADR lines follow recuts (fork).

A line is marked on the cut's video (seconds). Each line also remembers
what picture it sits on: the clip and the source frame at its In and Out
("anchors", from the cut's AAF). When a new AAF comes in for the cut (a
recut on a new version, or a stack), each line is found again in the new
cut by those clips and frames, and its times move with it. A line whose
picture isn't in the new cut any more keeps its old times and gets a note
to check it.
"""
from __future__ import annotations

from typing import Optional


def _events(imp) -> list[dict]:
    from . import cut_diff

    try:
        return cut_diff.visible(list(getattr(imp, "picture", None) or []), list(getattr(imp, "tracks", None) or []))
    except Exception:  # noqa: BLE001 - an odd AAF: nothing to anchor to
        return []


def to_rec(imp, t: float) -> int:
    fps = getattr(imp, "fps", None) or 24
    return int(getattr(imp, "start_frame", 0) or 0) + round(t * fps) - int(getattr(imp, "frame_offset", 0) or 0)


def to_t(imp, rec: int) -> float:
    fps = getattr(imp, "fps", None) or 24
    return round((rec - int(getattr(imp, "start_frame", 0) or 0) + int(getattr(imp, "frame_offset", 0) or 0)) / fps, 3)


def anchor_at(events: list[dict], rec: int) -> Optional[dict]:
    """The clip and its source frame under record frame `rec`."""
    for e in events:
        if e["rec_in"] <= rec < e["rec_out"] and e.get("src_in") is not None:
            return {"key": e.get("key") or "", "clip": e.get("clip") or "", "src": int(e["src_in"] + (rec - e["rec_in"]) * e.get("speed", 1.0))}
    return None


def _same(x: Optional[str], y: Optional[str]) -> bool:
    n = lambda v: " ".join((v or "").replace("*", " ").split()).lower()  # noqa: E731
    # Keys are "tape|" (or "tape|clip" kept from before): with a tape on
    # both, the tape decides, as cut_diff._key does.
    tx, ty = n(x).split("|", 1)[0], n(y).split("|", 1)[0]
    if tx and ty and "|" in (x or "") and "|" in (y or ""):
        return tx == ty
    return n(x) == n(y)


def rec_for(events: list[dict], a: dict) -> Optional[int]:
    """Where an anchor's source frame is cut in now (its first place)."""
    for e in events:
        # Names with or without Avid's * are the same clip (fork): anchors
        # kept before cut_diff._name dropped it still find their clip.
        same = (a.get("key") and _same(e.get("key"), a["key"])) or (a.get("clip") and _same(e.get("clip"), a["clip"]))
        if not same or e.get("src_in") is None:
            continue
        lo, hi = min(e["src_in"], e["src_out"]), max(e["src_in"], e["src_out"])
        if lo <= a["src"] < hi or (a["src"] == hi and hi > lo):
            speed = e.get("speed", 1.0) or 1.0
            return int(round(e["rec_in"] + (a["src"] - e["src_in"]) / speed))
    return None


def anchors_for(imp, t_in: float, t_out: float) -> Optional[dict]:
    events = _events(imp)
    if not events:
        return None
    a = anchor_at(events, to_rec(imp, t_in))
    # The last frame inside the line, not the one after it.
    b = anchor_at(events, max(to_rec(imp, t_in), to_rec(imp, t_out) - 1))
    if a is None and b is None:
        return None
    return {"in": a, "out": b}


def anchor_missing(db, asset_id, imp) -> None:
    """Lines made before anchors (or before the AAF): anchor them to the
    cut they were marked on, before it's replaced."""
    from ..models.adr import AdrLine

    if imp is None or not getattr(imp, "picture", None):
        return
    for x in db.query(AdrLine).filter(AdrLine.asset_id == asset_id).all():
        if isinstance(x, AdrLine) and not x.anchor:
            x.anchor = anchors_for(imp, x.t_in, x.t_out)


def follow(db, asset_id, imp) -> int:
    """Move the cut's lines to where their picture is in `imp` (the new
    import). Returns how many need checking."""
    from ..models.adr import AdrLine

    events = _events(imp)
    if not events:
        return 0
    lost = 0
    for x in db.query(AdrLine).filter(AdrLine.asset_id == asset_id).all():
        if not isinstance(x, AdrLine) or not x.anchor:
            continue
        a, b = (x.anchor or {}).get("in"), (x.anchor or {}).get("out")
        ra = rec_for(events, a) if a else None
        rb = rec_for(events, b) if b else None
        length = max(0.0, x.t_out - x.t_in)
        if ra is not None:
            new_in = to_t(imp, ra)
            new_out = to_t(imp, rb + 1) if rb is not None and rb >= ra else round(new_in + length, 3)
        elif rb is not None:
            new_out = to_t(imp, rb + 1)
            new_in = round(max(0.0, new_out - length), 3)
        else:
            x.check = "Not found in the new cut: check this line"
            lost += 1
            continue
        moved = round(new_in - x.t_in, 2)
        x.t_in, x.t_out = new_in, max(new_in, new_out)
        if ra is None or rb is None:
            x.check = "Partly cut in the new cut: check its In and Out"
            lost += 1
        elif abs(moved) >= 0.05:
            x.check = ""
        x.anchor = anchors_for(imp, x.t_in, x.t_out) or x.anchor
    return lost


def placed_in(lines: list, imp) -> list[Optional[tuple[float, float]]]:
    """Where each line's picture is in another cut (fork), without moving
    the line: (t_in, t_out) on that cut's video, or None where it isn't in
    that cut. For an older cut's ADR view, read only."""
    events = _events(imp)
    out: list[Optional[tuple[float, float]]] = []
    for x in lines:
        anchor = getattr(x, "anchor", None) or {}
        a, b = anchor.get("in"), anchor.get("out")
        ra = rec_for(events, a) if a and events else None
        rb = rec_for(events, b) if b and events else None
        length = max(0.0, float(x.t_out) - float(x.t_in))
        if ra is not None:
            t_in = to_t(imp, ra)
            t_out = to_t(imp, rb + 1) if rb is not None and rb >= ra else round(t_in + length, 3)
        elif rb is not None:
            t_out = to_t(imp, rb + 1)
            t_in = round(max(0.0, t_out - length), 3)
        else:
            out.append(None)
            continue
        out.append((t_in, max(t_in, t_out)))
    return out
