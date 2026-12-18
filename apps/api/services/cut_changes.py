"""What changed between two cuts (fork), for the VFX and music trackers.

Shots are compared by shot ID and music by its source name, adding up every
place each is cut in: a shot recut in two places counts both.
"""
from __future__ import annotations


def _totals(rows: list[dict], key: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in rows:
        out[r[key]] = out.get(r[key], 0) + max(0, int(r["record_out"]) - int(r["record_in"]))
    return out


def compare(previous: list[dict], current: list[dict], key: str) -> dict:
    """{"items": {name: {"kind": "new"|"longer"|"shorter", "delta": frames}},
        "removed": [{"name", "frames"}], "unchanged": n}"""
    before, now = _totals(previous, key), _totals(current, key)
    items: dict[str, dict] = {}
    unchanged = 0
    for name, frames in now.items():
        if name not in before:
            items[name] = {"kind": "new", "delta": frames}
        elif frames != before[name]:
            d = frames - before[name]
            items[name] = {"kind": "longer" if d > 0 else "shorter", "delta": d}
        else:
            unchanged += 1
    removed = [{"name": n, "frames": f} for n, f in before.items() if n not in now]
    removed.sort(key=lambda r: r["name"])
    return {"items": items, "removed": removed, "unchanged": unchanged}



# ── matching each use with itself (fork) ────────────────────────────────────
#
# A piece of music (or a VFX shot ID) used more than once: each use is paired
# with the use it came from in the cut before, on two counts:
#   - where it sits: traced back through the picture edit (`sync`, from
#     cut_diff: [[new in, new out, old frame at new in]]), so a cue in a scene
#     that moved, or after something cut out, still finds its old self;
#   - which part of the music it plays (`segs`, when the import knew).
# Pairs are taken best first, one-to-one. A use left over is new, an old one
# left over removed. A pairing that scored about as well as another is
# flagged `unsure`; one picked by hand (`pairs`) always stands.

def use_key(row: dict, key: str) -> str:
    return f"{row[key]}@{int(row['record_in'])}"


def _len(r: dict) -> int:
    return max(0, int(r["record_out"]) - int(r["record_in"]))


def _overlap(a: int, b: int, c: int, d: int) -> int:
    return max(0, min(b, d) - max(a, c))


class _Back:
    """New-cut frames to old-cut frames, through the picture edit."""

    def __init__(self, sync: list | None):
        self.sync = sorted((int(a), int(b), int(o)) for a, b, o in (sync or []) if int(b) > int(a))

    def spans(self, a: int, b: int) -> list[tuple[int, int]]:
        if not self.sync:
            return [(a, b)]
        out = []
        for sa, sb, so in self.sync:
            lo, hi = max(a, sa), min(b, sb)
            if hi > lo:
                out.append((so + lo - sa, so + hi - sa))
        return out

    def frame(self, f: int) -> int:
        """Where a frame was: through the stretch it's in, else the
        nearest one's shift (or where it is, with no picture to go by)."""
        best = None
        for sa, sb, so in self.sync:
            d = 0 if sa <= f < sb else min(abs(f - sa), abs(f - (sb - 1)))
            if best is None or d < best[0]:
                best = (d, so - sa)
            if d == 0:
                break
        return f + (best[1] if best else 0)


def _music(r: dict) -> list[tuple[int, int]]:
    return [(int(s[2]), int(s[2]) + int(s[1]) - int(s[0])) for s in (r.get("segs") or [])]


def _shape(r: dict) -> list[tuple[int, int, int]]:
    """How a cue is cut, from its own start: changes when it's re-edited
    inside, not when it just moves. Pieces that run on (the next carries on
    where the last left off, in the film and in the music) count as one."""
    a = int(r["record_in"])
    out: list[list[int]] = []
    for s in sorted(r.get("segs") or [], key=lambda s: (int(s[0]), int(s[2]))):
        ra, rb, sa = int(s[0]) - a, int(s[1]) - a, int(s[2])
        if out and ra <= out[-1][1] and sa - ra == out[-1][2] - out[-1][0]:
            out[-1][1] = max(out[-1][1], rb)
        else:
            out.append([ra, rb, sa])
    return [tuple(x) for x in out]


def _score(n: dict, o: dict, back: _Back, fps: int) -> tuple[float, bool]:
    """(how well a new use fits an old one, whether where it sits says so
    too). Music alone, far from where it was, only counts when most of it
    is the same stretch of the song."""
    na, nb, oa, ob = int(n["record_in"]), int(n["record_out"]), int(o["record_in"]), int(o["record_out"])
    # Shared frames over the shorter of the two: a cue cut down to a
    # tenth still sits wholly inside its old self.
    size = max(min(nb - na, ob - oa), 1)
    place = sum(_overlap(x, y, oa, ob) for x, y in back.spans(na, nb)) / size
    # Near where it was, for one that moved off the picture's trail.
    centre = back.frame((na + nb) // 2)
    near = max(0.0, 1 - abs(centre - (oa + ob) / 2) / (60 * max(fps, 1))) * 0.25
    music = 0.0
    nm, om = _music(n), _music(o)
    if nm and om:
        shared = sum(_overlap(a, b, c, d) for a, b in nm for c, d in om)
        ln, lo = sum(b - a for a, b in nm), sum(b - a for a, b in om)
        if place == 0 and near == 0 and shared / max(ln, lo, 1) < 0.5:
            return 0.0, False
        music = shared / max(min(ln, lo), 1)
    return place + music + near, place > 0 or near > 0


def match(previous: list[dict], current: list[dict], key: str, sync: list | None = None,
          fps: int = 24, pairs: dict | None = None, everything: bool = False) -> dict:
    """{"items": {"name@record_in": {"kind", "delta", "from"?, "unsure"?}},
        "removed": [{"name", "frames", "record_in"}], "unchanged": n,
        "per_use": True, "matched": {"name@record_in": old "name@record_in" | None}}

    "matched" covers the music used more than once (in either cut), for
    re-pairing by hand, with "olds" its uses in the cut before and "hand"
    the pairings made by hand; "from" is the old use's record in, and its
    cue number when it has one."""
    back = _Back(sync)
    pairs = pairs or {}
    old_by: dict[str, list[dict]] = {}
    new_by: dict[str, list[dict]] = {}
    for r in previous:
        old_by.setdefault(r[key], []).append(r)
    for r in current:
        new_by.setdefault(r[key], []).append(r)

    items: dict[str, dict] = {}
    removed: list[dict] = []
    matched: dict[str, str | None] = {}
    olds_out: dict[str, list[dict]] = {}
    hand: list[str] = []
    unchanged = 0
    for name in sorted(set(old_by) | set(new_by)):
        olds = sorted(old_by.get(name, []), key=lambda r: int(r["record_in"]))
        news = sorted(new_by.get(name, []), key=lambda r: int(r["record_in"]))
        okeys = {use_key(o, key): o for o in olds}
        chosen: dict[int, int | None] = {}  # new index -> old index
        unsure: set[int] = set()
        taken: set[int] = set()
        # By hand first.
        for ni, n in enumerate(news):
            pick = pairs.get(use_key(n, key))
            if pick == "new":
                chosen[ni] = None
            elif isinstance(pick, str) and pick in okeys:
                oi = olds.index(okeys[pick])
                if oi not in taken:
                    chosen[ni] = oi
                    taken.add(oi)
        if len(olds) == 1 and len(news) == 1 and not chosen:
            chosen[0] = 0
            taken.add(0)
        else:
            scored = {(ni, oi): _score(n, o, back, fps)
                      for ni, n in enumerate(news) if ni not in chosen
                      for oi, o in enumerate(olds) if oi not in taken}
            scores = {k: v[0] for k, v in scored.items()}
            for (ni, oi), sc in sorted(scores.items(), key=lambda kv: -kv[1]):
                if ni in chosen or oi in taken or sc < 0.05:
                    continue
                chosen[ni] = oi
                taken.add(oi)
                # Unsure: another pairing scored about as well and would
                # tell a different story.
                if not scored[(ni, oi)][1] and len(olds) + len(news) > 2:
                    unsure.add(ni)  # on the music alone, far from where it was
                said = _len(news[ni]) - _len(olds[oi])
                for (nj, oj), s in scores.items():
                    if s < sc - 0.15 or (nj, oj) == (ni, oi):
                        continue
                    if nj == ni and _len(news[ni]) - _len(olds[oj]) != said:
                        unsure.add(ni)
                    elif oj == oi and nj != ni and _len(news[nj]) != _len(news[ni]):
                        unsure.add(ni)
        repeated = len(olds) > 1 or len(news) > 1 or everything
        if repeated and olds:
            olds_out[name] = [{"key": use_key(o, key), "record_in": int(o["record_in"]), "frames": _len(o),
                               **({"cue": o["cue_number"]} if o.get("cue_number") else {})} for o in olds]
        for ni, n in enumerate(news):
            oi = chosen.get(ni)
            k = use_key(n, key)
            if k in pairs:
                hand.append(k)
            if repeated:
                matched[k] = use_key(olds[oi], key) if oi is not None else None
            if oi is None:
                items[k] = {"kind": "new", "delta": _len(n)}
                continue
            o = olds[oi]
            d = _len(n) - _len(o)
            row: dict = {"from": int(o["record_in"])}
            if o.get("cue_number"):
                row["from_cue"] = o["cue_number"]
            if ni in unsure:
                row["unsure"] = True
            if d:
                items[k] = {"kind": "longer" if d > 0 else "shorter", "delta": d, **row}
            elif _shape(n) and _shape(o) and _shape(n) != _shape(o):
                items[k] = {"kind": "re-edited", "delta": 0, **row}
            elif row.get("unsure"):
                items[k] = {"kind": "same", "delta": 0, **row}
            else:
                unchanged += 1
        for oi, o in enumerate(olds):
            if oi not in taken:
                removed.append({"name": name, "frames": _len(o), "record_in": int(o["record_in"]),
                                **({"cue": o["cue_number"]} if o.get("cue_number") else {})})
    return {"items": items, "removed": removed, "unchanged": unchanged, "per_use": True,
            "matched": matched, "olds": olds_out, "hand": hand}


def pair_uses(previous: list[dict], current: list[dict], key: str, sync: list | None = None,
              fps: int = 24) -> dict[str, str | None]:
    """Each use in the new cut ("name@record in") and the old use it came
    from, or None when it's new (fork): for carrying what was typed on a
    cue, or a hidden mark, over to a new cut."""
    return match(previous, current, key, sync=sync, fps=fps, everything=True)["matched"]
