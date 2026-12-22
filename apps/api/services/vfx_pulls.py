"""VFX pulls (fork): which source frames each VFX shot needs, as a CMX3600
EDL and a pull list.

For each shot (a SubCap on the VFX track), the picture under it is the
topmost clip on the other picture tracks at each frame. A shot over a cut
becomes one event per clip. Each event's source timecode comes from the AAF
(see aaf_import.resolve_source); the shot's handles are added before its
first event and after its last, to source and record alike. Speed changes
and other effects are flagged, not guessed.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Optional

from .aaf_import import fx_label, timecode


@dataclass
class PullEvent:
    shot_id: str
    part: int
    parts: int
    clip: str
    tape: str
    file: str
    src_in: Optional[int]
    src_out: Optional[int]
    src_fps: int
    rec_in: int
    rec_out: int
    handles_head: int
    handles_tail: int
    speed: float
    effects: list = field(default_factory=list)
    vendor: str = ""
    #: Handles asked for, when the media is shorter than that.
    wanted_head: int = 0
    wanted_tail: int = 0
    key: str = ""
    #: Joined from several pieces of the same clip (a recut temp).
    pieces: list = field(default_factory=list)
    plate: str = ""
    track: str = ""

    @property
    def frames(self) -> int:
        return self.rec_out - self.rec_in


def _track_order(tracks: list[dict]) -> dict[str, int]:
    """Picture tracks bottom (V1) to top, as the AAF lists them."""
    return {t["name"]: i for i, t in enumerate(t for t in tracks if t.get("kind") == "picture")}


def under(picture: list[dict], a: int, b: int, skip: set[str], order: dict[str, int]) -> list[tuple[int, int, dict]]:
    """(from, to, clip) for what's seen between record frames a and b: the
    topmost clip at each frame, from tracks other than `skip`."""
    pieces = [p for p in picture if p["track"] not in skip and p["out"] > a and p["in"] < b]
    if not pieces:
        return []
    edges = sorted({a, b, *(max(a, p["in"]) for p in pieces), *(min(b, p["out"]) for p in pieces)})
    out: list[tuple[int, int, dict]] = []
    # One pass along the cut (fork), holding the clips that are on.
    coming = sorted(range(len(pieces)), key=lambda i: pieces[i]["in"])
    at = 0
    live: list[int] = []
    for x, y in zip(edges, edges[1:]):
        live = [i for i in live if pieces[i]["out"] > x]
        while at < len(coming) and pieces[coming[at]]["in"] <= x:
            if pieces[coming[at]]["out"] > x:
                live.append(coming[at])
            at += 1
        if not live:
            continue
        top = pieces[max(live, key=lambda i: (order.get(pieces[i]["track"], -1), -i))]
        if out and out[-1][2] is top and out[-1][1] == x:
            out[-1] = (out[-1][0], y, top)
        else:
            out.append((x, y, top))
    return out


def _see_through(p: dict) -> bool:
    """A clip that lets the tracks under it show: keyed or laid over them
    (a Superimpose, an AniMatte, a PIP) or shrunk."""
    from .turnover import LAYERING

    if p.get("over"):
        return True
    return any(fx_label(e) in LAYERING for e in p.get("effects") or [])


def plates_under(picture: list[dict], a: int, b: int, skip: set[str], order: dict[str, int],
                 shot_ids: list[str]) -> list[tuple[int, int, dict]]:
    """(from, to, clip) for each plate between record frames a and b (fork):
    the topmost clip, looking through a VFX comp (the delivered shot, the
    one thing that can't be pulled) and, under a see-through clip (a key,
    a superimpose), the clips it's laid over too, top first."""
    from .turnover import _is_comp

    pieces = [p for p in picture if p["track"] not in skip and p["out"] > a and p["in"] < b
              and not _is_comp(p, shot_ids)]
    if not pieces:
        return []
    edges = sorted({a, b, *(max(a, p["in"]) for p in pieces), *(min(b, p["out"]) for p in pieces)})
    out: list[tuple[int, int, dict]] = []
    last: dict[int, int] = {}  # id(clip) -> its index in out, to extend
    for x, y in zip(edges, edges[1:]):
        live = sorted((p for p in pieces if p["in"] <= x < p["out"]), key=lambda p: -order.get(p["track"], -1))
        seen = []
        for p in live:
            seen.append(p)
            if not _see_through(p):
                break
        for p in seen:
            i = last.get(id(p))
            if i is not None and out[i][1] == x:
                out[i] = (out[i][0], y, p)
            else:
                last[id(p)] = len(out)
                out.append((x, y, p))
    return out


def build_pulls(shots: list[dict], picture: list[dict], tracks: list[dict], vfx_tracks: list[str],
                default_handles: int) -> list[PullEvent]:
    order = _track_order(tracks)
    skip = set(vfx_tracks)
    ids = [str(s.get("shot_id") or "").upper() for s in shots if s.get("shot_id")]
    events: list[PullEvent] = []
    for s in shots:
        a, b = int(s["record_in"]), int(s["record_out"])
        h = default_handles if s.get("handles") is None else int(s["handles"])
        parts = plates_under(picture, a, b, skip, order, ids)
        first = min((x for x, _, _ in parts), default=a)
        end = max((y for _, y, _ in parts), default=b)
        for n, (x, y, p) in enumerate(parts):
            # Handles at the head and tail of what's used (every plate there).
            head = h if x == first else 0
            tail = h if y == end else 0
            # 0.0: an effect changes the speed by an amount the AAF didn't say.
            speed = 1.0 if p.get("speed") is None else float(p["speed"])
            src = p.get("src")
            want_head, want_tail = head, tail
            if src is not None:
                k = speed or 1.0
                s_in = int(src) + int(round((x - p["in"]) * k))
                s_out = s_in + int(round((y - x) * k))
                # Handles beyond the end of the media can't be pulled: give
                # what there is, and say so.
                avail = p.get("avail")
                if avail:
                    head = max(0, min(head, int((s_in - int(avail[0])) / k)))
                    tail = max(0, min(tail, int((int(avail[1]) - s_out) / k)))
                s_in -= int(round(head * k))
                s_out += int(round(tail * k))
            else:
                s_in = s_out = None
            events.append(PullEvent(
                shot_id=s.get("shot_id") or "", part=n + 1, parts=len(parts),
                clip=p.get("clip") or "", tape=p.get("tape") or "", file=p.get("file") or "",
                src_in=s_in, src_out=s_out, src_fps=int(p.get("src_fps") or 24),
                rec_in=x - head, rec_out=y + tail, handles_head=head, handles_tail=tail,
                speed=speed, effects=list(p.get("effects") or []), vendor=s.get("vendor") or "", track=p["track"],
                wanted_head=want_head, wanted_tail=want_tail, key=str(s.get("key") or ""),
            ))
    return events


def join_plates(events: list[PullEvent], fps_default: int = 24) -> list[PullEvent]:
    """One pull per plate: a shot's pieces from the same clip (a temp recut
    inside the shot: frames taken out, reversed, timewarped) become one event
    covering every source frame any of them uses, with the shot's handles
    around that. Pieces from different clips stay separate plates (A, B…).
    The pieces are kept for the comments."""
    shots_parts: list[list[PullEvent]] = []
    for e in events:
        if e.part == 1 or not shots_parts:
            shots_parts.append([])
        shots_parts[-1].append(e)
    out: list[PullEvent] = []
    for parts in shots_parts:
        plates: dict[str, list[PullEvent]] = {}
        for e in parts:
            plates.setdefault(f"{e.tape}\u0000{e.clip}", []).append(e)
        letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        for n, group in enumerate(plates.values()):
            first = group[0]
            if len(group) == 1 and len(plates) == 1:
                out.append(first)
                continue
            known = [e for e in group if e.src_in is not None]
            # The shot's handles, as asked for, around everything used.
            head = max(e.wanted_head for e in parts)
            tail = max(e.wanted_tail for e in parts)
            core_in = min((e.src_in + int(round(e.handles_head * (e.speed or 1.0))) for e in known), default=None)
            core_out = max((e.src_out - int(round(e.handles_tail * (e.speed or 1.0))) for e in known), default=None)
            joined = PullEvent(
                shot_id=first.shot_id, part=n + 1, parts=len(plates), clip=first.clip, tape=first.tape, file=first.file,
                src_in=None if core_in is None else core_in - head, src_out=None if core_out is None else core_out + tail,
                src_fps=first.src_fps, rec_in=min(e.rec_in + e.handles_head for e in group) - head,
                rec_out=max(e.rec_out - e.handles_tail for e in group) + tail,
                handles_head=head, handles_tail=tail, wanted_head=head, wanted_tail=tail,
                speed=1.0, effects=sorted({x for e in group for x in e.effects}), vendor=first.vendor, track=first.track,
                key=first.key, pieces=group if len(group) > 1 else [], plate=letters[n] if len(plates) > 1 else "",
            )
            if any(e.speed != 1.0 for e in group):
                joined.effects = joined.effects + ["speed change inside"]
            out.append(joined)
    return out


def summary(events: list[PullEvent], fps: int) -> dict[str, dict]:
    """Per tracker row (key): what its pull is, in a few words."""
    out: dict[str, dict] = {}
    for e in events:
        s = out.setdefault(e.key, {"plates": 0, "pieces": 0, "clip": e.clip, "src_in": None, "src_out": None,
                                   "src_fps": e.src_fps, "missing": False, "speed": False, "short": False, "recut": False})
        s["plates"] += 1
        s["pieces"] += max(1, len(e.pieces))
        s["recut"] = s["recut"] or len(e.pieces) > 1
        s["speed"] = s["speed"] or e.speed != 1.0 or any("speed" in x.lower() for x in e.effects)
        s["short"] = s["short"] or (e.handles_head, e.handles_tail) != (e.wanted_head, e.wanted_tail)
        if e.src_in is None:
            s["missing"] = True
        elif s["src_in"] is None:
            s["src_in"], s["src_out"] = e.src_in, e.src_out
    for s in out.values():
        if s["src_in"] is not None:
            s["src_in_tc"] = timecode(s["src_in"], s["src_fps"] or fps)
            s["src_out_tc"] = timecode(s["src_out"], s["src_fps"] or fps)
    return out


def reel_name(tape: str, used: dict[str, str]) -> str:
    """A CMX3600 reel: eight characters, letters and digits. The full name
    goes in the event's comments; different tapes never share a short name."""
    if tape in used:
        return used[tape]
    base = re.sub(r"\.[A-Za-z0-9]{2,4}$", "", tape)
    short = re.sub(r"[^A-Za-z0-9]", "", base).upper()[:8] or "AX"
    taken = set(used.values())
    cand, n = short, 1
    while cand in taken:
        n += 1
        cand = f"{short[:8 - len(str(n))]}{n}"
    used[tape] = cand
    return cand


def to_edl(title: str, events: list[PullEvent], fps: int, sort: str = "record") -> str:
    """CMX3600, one event per clip of each shot, with the VFX ID as the
    locator and in the comments, and the full clip and source names."""
    if sort == "source":
        events = sorted(events, key=lambda e: (e.tape, e.src_in if e.src_in is not None else 0))
    reels: dict[str, str] = {}
    lines = [f"TITLE: {re.sub(r'[^ -~]', '', title)[:70]}", "FCM: NON-DROP FRAME", ""]
    n = 0
    for e in events:
        if e.src_in is None:
            continue
        n += 1
        reel = reel_name(e.tape, reels)
        sfps = e.src_fps or fps
        lines.append(f"{n:03d}  {reel:<8} V     C        {timecode(e.src_in, sfps)} {timecode(e.src_out, sfps)} "
                     f"{timecode(e.rec_in, fps)} {timecode(e.rec_out, fps)}")
        if e.speed and abs(e.speed - 1.0) > 1e-6:
            lines.append(f"M2   {reel:<8}       {e.speed * fps:05.1f}                {timecode(e.src_in, sfps)}")
        lines.append(f"* FROM CLIP NAME: {e.clip}")
        if e.tape and e.tape != reel:
            lines.append(f"* SOURCE FILE: {e.tape}")
        loc_name = e.shot_id + (f" PLATE {e.plate}" if e.plate else f" ({e.part} of {e.parts})" if e.parts > 1 else "")
        lines.append(f"* LOC: {timecode(e.rec_in + e.handles_head, fps)} YELLOW  {loc_name}")
        lines.append(f"* VFX: {loc_name}  HANDLES {e.handles_head}/{e.handles_tail}  FRAMES {e.frames}")
        if (e.handles_head, e.handles_tail) != (e.wanted_head, e.wanted_tail):
            lines.append(f"* SHORT HANDLES: MEDIA ENDS (WANTED {e.wanted_head}/{e.wanted_tail})")
        for k, p in enumerate(e.pieces, start=1):
            if p.src_in is not None:
                lines.append(f"* PIECE {k}: SRC {timecode(p.src_in + p.handles_head, sfps)}-{timecode(p.src_out - p.handles_tail, sfps)} "
                             f"REC {timecode(p.rec_in + p.handles_head, fps)}" + (f" SPEED {p.speed * 100:.0f}%" if p.speed not in (1.0, 0.0) else " SPEED ?" if p.speed == 0.0 else ""))
        if e.effects:
            lines.append(f"* EFFECTS: {', '.join(e.effects)}" + ("  (SPEED CHANGE: CHECK)" if e.speed == 0.0 or (e.speed and abs(e.speed - 1) > 1e-6) else ""))
        lines.append("")
    return "\r\n".join(lines) + "\r\n"


def pull_rows(events: list[PullEvent], fps: int) -> tuple[list[str], list[list]]:
    cols = ["VFX ID", "Part", "Vendor", "Clip", "Tape / source", "Source in (with handles)", "Source out",
            "Record in", "Record out", "Handles", "Frames", "Speed", "Effects", "Track"]
    rows = []
    for e in events:
        sf = e.src_fps or fps
        rows.append([
            e.shot_id, (f"plate {e.plate}" if e.plate else f"{e.part} of {e.parts}" if e.parts > 1 else "")
            + (f" · {len(e.pieces)} pieces joined" if e.pieces else ""), e.vendor, e.clip, e.tape,
            timecode(e.src_in, sf) if e.src_in is not None else "not in AAF",
            timecode(e.src_out, sf) if e.src_out is not None else "",
            timecode(e.rec_in, fps), timecode(e.rec_out, fps),
            f"{e.handles_head}/{e.handles_tail}" + ("" if (e.handles_head, e.handles_tail) == (e.wanted_head, e.wanted_tail)
                                                     else f" (short: wanted {e.wanted_head}/{e.wanted_tail})"),
            e.frames,
            "check" if e.speed == 0.0 else ("" if abs(e.speed - 1.0) < 1e-6 else f"{e.speed * 100:.0f}%"),
            ", ".join(e.effects), e.track,
        ])
    return cols, rows
