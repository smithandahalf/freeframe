"""What changed in the picture between two cuts (fork): a change list.

Each cut is flattened to what's actually seen: at every frame, the topmost
enabled clip on the picture tracks chosen for pulls (the same rule the VFX
pulls use, `vfx_pulls.under`). A clip that's covered by one on a track above
doesn't count; where the upper clip ends and the lower one shows again, that
part does. Pieces of the same clip whose source runs on without a jump join
back into one event, so a clip split only by something above it reads as one.

The two lists of events are then matched by source: the same clip (by its
tape or file and clip name) whose source frames overlap. A matched event is
unchanged, trimmed (frames added or taken off its head or tail), or moved
(out of order with its neighbours). What's left over is added, removed, or,
where an added and a removed event sit in the same gap, replaced.

A layer with a key, a PIP, a title or less than full opacity lets the one
below show through: those are compared on their own, as overlays, so a title
laid over a shot doesn't read as the shot being replaced. A SubCap (a VFX ID
or a note) is never picture: the AAF reader keeps it as a label, and an
effect with nothing under it (a submaster, a colour correction on an empty
track) has no clip, so what's below is what's seen.
"""
from __future__ import annotations

import re

from .vfx_pulls import under

#: Effects that let a lower track show through the top clip: a title or a
#: graphic (they come in as keys), a PIP, less than full opacity. Not a
#: resize (fork): Avid's Resize (PaintResize) is a blow-up or reframe that
#: still fills the frame, so the clip is the picture.
SEE_THROUGH = ("key", "pip", "picture-in-picture", "opacity", "matte", "superimpose", "blend", "3d warp",
               "title", "graphic")


def see_through(p: dict) -> bool:
    return any(any(w in str(e).lower() for w in SEE_THROUGH) for e in p.get("effects") or [])


def _name(v: str) -> str:
    """A clip's name as both cuts would give it (fork): Avid marks some clips
    with a * ("28_02*", "23_01* SER"), and since cuts are read by the name they
    have in the bin, a newer import says "28_02*" where an older one said
    "28_02". Same clip."""
    return " ".join((v or "").replace("*", " ").split()).lower()


def _key(p: dict) -> str:
    """Which source a clip is (fork): its tape or camera roll, or its file,
    when it has one; the clip's name only without. The name a cut gives a
    clip depends on when it was imported: since titles became their own
    rows (#331) the clip's own bin name is read ("56_03* SER"), where an
    older import read its master clip's ("56_03"). The source frames must
    overlap to match anyway, so the name doesn't decide it."""
    src = (p.get("tape") or p.get("file") or "").strip().lower()
    return f"{src}|" if src else f"|{_name(p.get('clip') or '')}"


def visible(picture: list[dict], tracks: list[dict]) -> list[dict]:
    """The events seen, in record order: [{rec_in, rec_out, clip, tape, file,
    src_in, src_out, track, speed, effects, layered, key}]. Only clips that
    cover what's below count; see-through layers (titles, keyed graphics,
    PIPs) are `overlays`, so a title laid over a shot leaves the shot as it is."""
    # Clips laid over the tracks below by a key or a warp (fork: "over",
    # titles, crawls, comps found in an effect's other input) aren't what the
    # change list compares; cuts imported before they were read lack them.
    picture = [p for p in picture if not see_through(p) and not p.get("over")]
    if not picture:
        return []
    order = {t["name"]: i for i, t in enumerate(t for t in tracks if t.get("kind") == "picture")}
    a = min(int(p["in"]) for p in picture)
    b = max(int(p["out"]) for p in picture)
    out: list[dict] = []
    for x, y, p in under(picture, a, b, set(), order):
        speed = 1.0 if p.get("speed") in (None, 0) else float(p["speed"])
        src = p.get("src")
        s_in = None if src is None else int(src) + int(round((x - int(p["in"])) * speed))
        s_out = None if s_in is None else s_in + int(round((y - x) * speed))
        effects = list(p.get("effects") or [])
        layered = False  # see-through layers are overlays, not here
        ev = {"rec_in": x, "rec_out": y, "clip": p.get("clip") or "", "tape": p.get("tape") or "",
              "file": p.get("file") or "", "src_in": s_in, "src_out": s_out, "track": p["track"],
              "speed": speed, "effects": effects[:6], "layered": layered, "key": _key(p),
              "src_fps": int(p.get("src_fps") or 24)}
        prev = out[-1] if out else None
        if (prev and prev["key"] == ev["key"] and prev["rec_out"] == x and prev["speed"] == speed
                and prev["src_out"] is not None and prev["src_out"] == s_in):
            prev["rec_out"], prev["src_out"] = y, s_out
        else:
            out.append(ev)
    return out


def overlays(picture: list[dict]) -> list[dict]:
    """The see-through layers, each as its own event, in record order."""
    out = []
    for p in sorted((p for p in picture if see_through(p) and not p.get("over")), key=lambda p: (int(p["in"]), p["track"])):
        speed = 1.0 if p.get("speed") in (None, 0) else float(p["speed"])
        src = p.get("src")
        s_out = None if src is None else int(src) + int(round((int(p["out"]) - int(p["in"])) * speed))
        out.append({"rec_in": int(p["in"]), "rec_out": int(p["out"]), "clip": p.get("clip") or "", "tape": p.get("tape") or "",
                    "file": p.get("file") or "", "src_in": src, "src_out": s_out, "track": p["track"], "speed": speed,
                    "effects": list(p.get("effects") or [])[:6], "layered": True, "key": _key(p),
                    "src_fps": int(p.get("src_fps") or 24)})
    return out


def compare_cuts(old_pic: list[dict], old_tracks: list[dict], new_pic: list[dict], new_tracks: list[dict]) -> dict:
    """The change list for two cuts: what's seen, then the overlays on it."""
    base = compare(visible(old_pic, old_tracks), visible(new_pic, new_tracks))
    over = compare(overlays(old_pic), overlays(new_pic))
    # An overlay that moved with the picture under it (fork): everything
    # before it got longer or shorter, and it rode along. That's no change.
    rides = base.pop("_pairs", [])
    over.pop("_pairs", None)
    kept = []
    for ch in over["changes"]:
        if ch["kind"] == "moved" and ch["new"] and ch["old"]:
            x = ch["new"]["rec_in"]
            under_it = next((n["rec_in"] - o["rec_in"] for o, n in rides if n["rec_in"] <= x < n["rec_out"]), None)
            if under_it is not None and under_it == ch["shift"]:
                over["counts"]["moved"] = over["counts"].get("moved", 1) - 1
                over["counts"]["unchanged"] = over["counts"].get("unchanged", 0) + 1
                continue
        kept.append(ch)
    over["changes"] = kept
    over["counts"] = {k: v for k, v in over["counts"].items() if v or k == "unchanged"}
    for ch in over["changes"]:
        ch["overlay"] = True
    changes = sorted(base["changes"] + over["changes"], key=lambda c: (c["at"], bool(c.get("overlay"))))
    counts = dict(base["counts"])
    if over["changes"]:
        counts["overlay"] = len(over["changes"])
    # Where the same picture is in each cut (fork), to gang the two players:
    # [new record in, new record out, the old cut's frame showing what the
    # new cut shows at its record in], one per matched event, in record order.
    def old_at(o: dict, n: dict) -> int:
        if o["src_in"] is not None and n["src_in"] is not None and o["speed"] == n["speed"] == 1.0:
            return o["rec_in"] + (n["src_in"] - o["src_in"])
        return o["rec_in"]
    sync = sorted([n["rec_in"], n["rec_out"], old_at(o, n)] for o, n in rides)
    return {"changes": changes, "counts": counts, "sync": sync, "links": base.pop("_links", []),
            "events": {"old": base["events"]["old"], "new": base["events"]["new"],
                       "overlays_old": over["events"]["old"], "overlays_new": over["events"]["new"]}}


def _overlap(o: dict, n: dict) -> int:
    if o["key"] != n["key"]:
        return 0
    if o["src_in"] is None or n["src_in"] is None:
        # No source timecode: the same clip, by how close in length.
        lo, ln = o["rec_out"] - o["rec_in"], n["rec_out"] - n["rec_in"]
        return max(1, min(lo, ln) - abs(lo - ln))
    (lo_o, hi_o), (lo_n, hi_n) = _src_span(o), _src_span(n)
    over = min(hi_o, hi_n) - max(lo_o, lo_n)
    if over > 0:
        return over
    # A freeze frame covers no source span: the same frame held is a match.
    if (lo_o == hi_o or lo_n == hi_n) and max(lo_o, lo_n) <= min(hi_o, hi_n):
        return 1
    return 0


def _src_span(e: dict) -> tuple[int, int]:
    """The source frames an event covers, low to high (fork): a clip played
    backwards runs from its in down to its out, so in > out."""
    return min(e["src_in"], e["src_out"]), max(e["src_in"], e["src_out"])


def _lcs(seq: list[int]) -> set[int]:
    """Indexes of `seq` in its longest increasing run (the matches still in
    order); the rest have moved."""
    import bisect
    tails: list[int] = []
    tail_idx: list[int] = []
    prev = [-1] * len(seq)
    for i, v in enumerate(seq):
        j = bisect.bisect_left(tails, v)
        if j == len(tails):
            tails.append(v)
            tail_idx.append(i)
        else:
            tails[j] = v
            tail_idx[j] = i
        prev[i] = tail_idx[j - 1] if j else -1
    keep: set[int] = set()
    i = tail_idx[-1] if tail_idx else -1
    while i >= 0:
        keep.add(i)
        i = prev[i]
    return keep


def _public(ev: dict) -> dict:
    return {k: ev[k] for k in ("rec_in", "rec_out", "clip", "tape", "file", "src_in", "src_out", "src_fps", "track", "speed", "effects", "layered")}


def compare(old: list[dict], new: list[dict]) -> dict:
    """{"changes": [...], "counts": {...}, "events": {"old": n, "new": n}}.

    Each change: {"kind": "added"|"removed"|"replaced"|"trimmed"|"moved",
    "new": event|None, "old": event|None, "head": frames, "tail": frames,
    "length": frames, "shift": frames}. `head`/`tail`: frames added (+) or
    taken off (-) at that end of the shot; `shift`: how far it now sits from
    where it was in the cut (new record in minus old)."""
    same: dict[str, list[int]] = {}
    for j, n in enumerate(new):
        same.setdefault(n["key"], []).append(j)
    pairs = sorted(((_overlap(o, new[j]), i, j) for i, o in enumerate(old) for j in same.get(o["key"], ())),
                   key=lambda t: (-t[0], abs(old[t[1]]["rec_in"] - new[t[2]]["rec_in"])))
    old_to_new: dict[int, int] = {}
    new_to_old: dict[int, int] = {}
    for score, i, j in pairs:
        if score <= 0 or i in old_to_new or j in new_to_old:
            continue
        old_to_new[i], new_to_old[j] = j, i
    # A clip now broken up (a cutaway laid over it, or cut into it) shows as
    # several pieces of the same source: the rest are pieces of the match.
    pieces: dict[int, list[int]] = {i: [j] for i, j in old_to_new.items()}
    piece_of: dict[int, int] = {}
    for j, n in enumerate(new):
        if j in new_to_old:
            continue
        best = max(((_overlap(old[i], n), i) for i in old_to_new if old[i]["key"] == n["key"]
                    and old[i]["src_in"] is not None and n["src_in"] is not None), default=(0, -1))
        if best[0] > 0:
            pieces[best[1]].append(j)
            piece_of[j] = best[1]
    matched_new = sorted(new_to_old)
    in_order = _lcs([new_to_old[j] for j in matched_new])
    still = {matched_new[k] for k in in_order}

    changes: list[dict] = []
    for j, n in enumerate(new):
        if j not in new_to_old:
            continue
        i = new_to_old[j]
        o = old[i]
        parts = [new[k] for k in sorted(pieces[i])]
        seen = sum(p["rec_out"] - p["rec_in"] for p in parts)
        if o["src_in"] is not None and n["src_in"] is not None:
            head = _src_span(o)[0] - min(_src_span(p)[0] for p in parts)
            tail = max(_src_span(p)[1] for p in parts) - _src_span(o)[1]
        else:
            head, tail = 0, seen - (o["rec_out"] - o["rec_in"])
        length = seen - (o["rec_out"] - o["rec_in"])
        kind = "moved" if j not in still else "trimmed" if (head or tail) else None
        if kind:
            changes.append({"kind": kind, "new": _public(n), "old": _public(o), "head": head, "tail": tail,
                            "length": length, "shift": n["rec_in"] - o["rec_in"], "pieces": len(parts)})

    # Unmatched: added in the new cut, removed from the old. An added and a
    # removed event between the same kept neighbours were swapped: replaced.
    def gap_of(idx: int, matched: list[int], side: dict[int, int]) -> int:
        """Which kept match each unmatched event follows (-1: before all)."""
        before = [m for m in matched if m < idx and (m in still if side is new_to_old else side[m] in still)]
        return before[-1] if before else -1

    added = [j for j in range(len(new)) if j not in new_to_old and j not in piece_of]
    removed = [i for i in range(len(old)) if i not in old_to_new]
    removed_by_gap: dict[int, list[int]] = {}
    for i in removed:
        g = gap_of(i, sorted(old_to_new), old_to_new)
        removed_by_gap.setdefault(old_to_new[g] if g >= 0 else -1, []).append(i)
    for j in added:
        n = new[j]
        g = gap_of(j, matched_new, new_to_old)
        waiting = removed_by_gap.get(g) or []
        if waiting:
            o = old[waiting.pop(0)]
            changes.append({"kind": "replaced", "new": _public(n), "old": _public(o), "head": 0, "tail": 0,
                            "length": (n["rec_out"] - n["rec_in"]) - (o["rec_out"] - o["rec_in"]),
                            "shift": n["rec_in"] - o["rec_in"]})
        else:
            # Between two pieces of one clip: laid over it, or cut into it.
            over = None
            if 0 < j < len(new) - 1 and new[j - 1]["key"] == new[j + 1]["key"]:
                ib = piece_of.get(j - 1, new_to_old.get(j - 1))
                ia = piece_of.get(j + 1, new_to_old.get(j + 1))
                if ib is not None and ib == ia:
                    over = new[j - 1]["clip"]
            changes.append({"kind": "added", "new": _public(n), "old": None, "head": 0, "tail": 0,
                            "length": n["rec_out"] - n["rec_in"], "shift": 0, "over": over})
    for left in removed_by_gap.values():
        for i in left:
            o = old[i]
            changes.append({"kind": "removed", "new": None, "old": _public(o), "head": 0, "tail": 0,
                            "length": -(o["rec_out"] - o["rec_in"]), "shift": 0})

    def where(c: dict) -> tuple:
        # In the new cut's order; a removed event where its old neighbour now sits.
        if c["new"]:
            return (c["new"]["rec_in"], 0)
        o = c["old"]
        prev_new = [new[old_to_new[i]]["rec_out"] for i in old_to_new if old[i]["rec_out"] <= o["rec_in"]]
        return (max(prev_new) if prev_new else 0, 1)

    changes.sort(key=where)
    for c in changes:
        c["at"] = where(c)[0]
    counts: dict[str, int] = {}
    for c in changes:
        counts[c["kind"]] = counts.get(c["kind"], 0) + 1
    unchanged = len(new_to_old) - sum(1 for c in changes if c["kind"] in ("trimmed", "moved"))
    return {"changes": changes, "counts": {**counts, "unchanged": unchanged},
            "events": {"old": len(old), "new": len(new)},
            # Each matched pair (old event, new event): compare_cuts checks
            # overlays against the picture under them.
            "_pairs": [(old[i], new[j]) for j, i in new_to_old.items()],
            "_links": _links(old, new, old_to_new, pieces, changes)}


#: What a link says of its two stretches (`_links`).
REPLACED, SAME, RETIMED = 0, 1, 2


def _links(old: list[dict], new: list[dict], old_to_new: dict[int, int], pieces: dict[int, list[int]],
           changes: list[dict]) -> list[list[int]]:
    """Which stretch of each cut goes with which of the other (fork), for two
    players kept on the same picture: [new in, new out, old in, old out, what],
    record frames, outs exclusive, in the new cut's order.

    SAME: the same picture, frame for frame (both stretches are as long).
    RETIMED: the same shot at another speed: no frame pairs with one frame.
    REPLACED: another shot in its place: not the same picture at all.
    What's in none of them has nothing to go with it in the other cut.

    `sync` says where a matched shot starts, not how far the other cut's shot
    goes: a tail added to a shot ran on into the next one there. This also has
    the other pieces of a shot broken up by one laid over it, in either cut."""
    out: list[list[int]] = []

    def same(o: dict, n: dict) -> None:
        # The old shot's frame, counted from its head, on the new one's first.
        at = int(round((n["src_in"] - o["src_in"]) / o["speed"]))
        lo = max(0, -at)
        hi = min(n["rec_out"] - n["rec_in"], o["rec_out"] - o["rec_in"] - at)
        if hi > lo:
            out.append([n["rec_in"] + lo, n["rec_in"] + hi, o["rec_in"] + at + lo, o["rec_in"] + at + hi, SAME])

    def whole(o: dict, n: dict, what: int) -> None:
        out.append([n["rec_in"], n["rec_out"], o["rec_in"], o["rec_out"], what])

    used: set[int] = set(old_to_new)
    for i, j in old_to_new.items():
        o = old[i]
        for n in (new[k] for k in pieces[i]):
            if o["speed"] != n["speed"]:
                whole(o, n, RETIMED)
            elif not o["speed"]:
                # Held on one frame in both, for as long as both hold it.
                hold = min(n["rec_out"] - n["rec_in"], o["rec_out"] - o["rec_in"])
                out.append([n["rec_in"], n["rec_in"] + hold, o["rec_in"], o["rec_in"] + hold, SAME])
            elif o["src_in"] is None or n["src_in"] is None:
                # Known by its name only: the same frames if it's as long.
                whole(o, n, SAME if n["rec_out"] - n["rec_in"] == o["rec_out"] - o["rec_in"] else RETIMED)
            else:
                same(o, n)
        if o["src_in"] is None or not o["speed"]:
            continue
        # The old shot's own other pieces: it ran on under something laid over
        # it, so they sit where it would have been.
        for k, p in enumerate(old):
            if (k in old_to_new or p["key"] != o["key"] or p["speed"] != o["speed"] or p["src_in"] is None
                    or p["src_in"] - o["src_in"] != int(round((p["rec_in"] - o["rec_in"]) * o["speed"]))):
                continue
            before = len(out)
            for n in (new[m] for m in pieces[i]):
                if n["src_in"] is not None and n["speed"] == p["speed"]:
                    same(p, n)
            if len(out) > before:
                used.add(k)
    taken = {(old[k]["rec_in"], old[k]["rec_out"]) for k in used}
    for c in changes:
        if c["kind"] == "replaced" and (c["old"]["rec_in"], c["old"]["rec_out"]) not in taken:
            whole(c["old"], c["new"], REPLACED)
    out.sort()
    return out


def affected(changes: list[dict], shots_new: list[dict], shots_old: list[dict], cues_new: list[dict]) -> None:
    """Add the VFX shots and music cues each change touches, in place."""
    def hits(rows: list[dict], a: int, b: int, key: str) -> list[str]:
        return sorted({str(r[key]) for r in rows if r.get(key) and int(r["record_in"]) < b and int(r["record_out"]) > a})

    for c in changes:
        shots: set[str] = set()
        cues: list[str] = []
        if c["new"]:
            a, b = c["new"]["rec_in"], c["new"]["rec_out"]
            shots |= set(hits(shots_new, a, b, "shot_id"))
            cues = hits(cues_new, a, b, "cue_number")
        if c["old"] and c["kind"] in ("removed", "replaced"):
            shots |= set(hits(shots_old, c["old"]["rec_in"], c["old"]["rec_out"], "shot_id"))
        c["vfx"] = sorted(shots)
        c["music"] = cues
