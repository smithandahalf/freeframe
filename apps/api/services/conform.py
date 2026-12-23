"""Conform check (fork): does the online match the locked cut?

`compare_lists` lays the visible picture of each edit (the top clip at every
frame) side by side and reports every stretch where they differ: another
source, the same source slipped some frames, another speed, a hole, or
something extra. `picture_samples` and `compare_frames` do the same by eye
for a render: a small grey frame from the cut and from the render at each
shot, matched by correlation, with a look either side for a slip.
"""
from __future__ import annotations

import math
import re
from typing import Optional

TINY_W, TINY_H = 64, 36


# ── by the list ─────────────────────────────────────────────────────────────


def _layer(track: str) -> int:
    m = re.search(r"(\d+)", track or "")
    return int(m.group(1)) if m else 1


def _identity(p: dict) -> str:
    """The source, as both edits would name it: the tape or camera roll, then
    the file, then the clip."""
    for k in ("tape", "file", "clip"):
        v = (p.get(k) or "").strip()
        if v:
            return re.sub(r"\.(new|sync)\.\d+$|\.\w{2,4}$", "", v, flags=re.I).strip().lower()
    return ""


def visible(picture: list[dict], over: bool = False) -> list[dict]:
    """Stretches of record frames with the clip on top for each: [{"in",
    "out", "clip": {...} | None}], in order, no gaps merged away. Clips laid
    over the tracks below by a key (fork: "over", a title, a crawl) count
    only with `over`: the Cut list shows them, pulls and checks don't."""
    if not over:
        picture = [p for p in picture if not p.get("over")]
    cuts = sorted({int(p["in"]) for p in picture} | {int(p["out"]) for p in picture})
    # One pass along the cut (fork), holding the clips that are on: looking
    # through every clip at every cut took most of a second on a feature.
    spans = [(int(p["in"]), int(p["out"])) for p in picture]
    layers: dict = {}
    coming = sorted(range(len(picture)), key=lambda i: spans[i][0])
    at = 0
    on: list[int] = []
    out: list[dict] = []
    for a, b in zip(cuts, cuts[1:]):
        on = [i for i in on if spans[i][1] > a]
        while at < len(coming) and spans[coming[at]][0] <= a:
            if spans[coming[at]][1] > a:
                on.append(coming[at])
            at += 1
        top = None
        if on:
            for i in on:
                track = picture[i].get("track", "")
                if track not in layers:
                    layers[track] = _layer(track)
            # The highest track, then the one that started last; the first
            # listed when both are the same.
            top = picture[max(on, key=lambda i: (layers[picture[i].get("track", "")], spans[i][0], -i))]
        if out and out[-1]["clip"] is top and out[-1]["out"] == a:
            out[-1]["out"] = b
        else:
            out.append({"in": a, "out": b, "clip": top})
    return out


def _src_at(p: dict, rec: int, fps: float) -> Optional[float]:
    if p.get("src") is None:
        return None
    speed = float(p.get("speed") or 1.0)
    ratio = float(p.get("src_fps") or fps) / float(fps or 24)
    return float(p["src"]) + (rec - int(p["in"])) * speed * ratio


def _describe(p: Optional[dict]) -> str:
    if p is None:
        return "nothing"
    return p.get("clip") or p.get("tape") or p.get("file") or "a clip"


def compare_lists(ref: list[dict], other: list[dict], fps: float, shift: int = 0) -> list[dict]:
    """Every stretch of the cut (record frames, the cut's timecode) where the
    online's top clip differs. `shift` moves the online onto the cut's
    timeline (cut start − online start)."""
    if shift:
        other = [{**p, "in": int(p["in"]) + shift, "out": int(p["out"]) + shift,
                  **({"src": p["src"]} if p.get("src") is not None else {})} for p in other]
    a = visible(ref)
    b = visible(other)
    cuts = sorted({s["in"] for s in a} | {s["out"] for s in a} | {s["in"] for s in b} | {s["out"] for s in b})

    def at(segs: list[dict], f: int) -> Optional[dict]:
        for s in segs:
            if s["in"] <= f < s["out"]:
                return s["clip"]
        return None

    issues: list[dict] = []
    for x, y in zip(cuts, cuts[1:]):
        if y <= x:
            continue
        p, q = at(a, x), at(b, x)
        issue = None
        if p is None and q is None:
            continue
        if p is None:
            issue = {"kind": "extra", "found": _describe(q)}
        elif q is None:
            issue = {"kind": "missing", "expected": _describe(p)}
        elif _identity(p) and _identity(q) and _identity(p) != _identity(q):
            issue = {"kind": "source", "expected": _describe(p), "found": _describe(q)}
        else:
            sp, sq = float(p.get("speed") or 1.0), float(q.get("speed") or 1.0)
            if abs(sp - sq) > 0.005:
                issue = {"kind": "speed", "expected": f"{sp * 100:.0f}%", "found": f"{sq * 100:.0f}%"}
            else:
                u, v = _src_at(p, x, fps), _src_at(q, x, fps)
                if u is not None and v is not None and abs(u - v) >= 0.5:
                    issue = {"kind": "slip", "frames": int(round(v - u))}
        if issue is None:
            continue
        issue.update({"in": x, "out": y, "clip": _describe(p or q)})
        last = issues[-1] if issues else None
        if last and last["out"] == x and {k: v for k, v in last.items() if k not in ("in", "out")} == {
                k: v for k, v in issue.items() if k not in ("in", "out")}:
            last["out"] = y
        else:
            issues.append(issue)
    return issues


# ── by eye ──────────────────────────────────────────────────────────────────


def picture_samples(picture: list[dict], start_frame: int, end_frame: int, every: int = 48,
                    limit: int = 1500) -> list[dict]:
    """Record frames to look at: two frames into each shot and its middle
    (or every `every` frames when there's no edit list)."""
    out: list[dict] = []
    segs = [s for s in visible(picture) if s["clip"] is not None] if picture else []
    if segs:
        for s in segs:
            n = s["out"] - s["in"]
            if n >= 6:
                out.append({"rec": s["in"] + 2, "clip": _describe(s["clip"]), "in": s["in"], "out": s["out"]})
            if n >= 24 or n < 6:
                out.append({"rec": s["in"] + n // 2, "clip": _describe(s["clip"]), "in": s["in"], "out": s["out"]})
    else:
        for f in range(start_frame + every // 2, end_frame, every):
            out.append({"rec": f, "clip": "", "in": f, "out": min(end_frame, f + every)})
    if len(out) > limit:
        step = len(out) / limit
        out = [out[int(i * step)] for i in range(limit)]
    return out


def similarity(a: bytes, b: bytes) -> tuple[float, float]:
    """(correlation −1…1, mean difference 0…255) of two tiny grey frames."""
    n = min(len(a), len(b))
    if n == 0:
        return 0.0, 255.0
    ma = sum(a[:n]) / n
    mb = sum(b[:n]) / n
    cov = va = vb = 0.0
    diff = 0
    for i in range(n):
        x, y = a[i] - ma, b[i] - mb
        cov += x * y
        va += x * x
        vb += y * y
        diff += abs(a[i] - b[i])
    mad = diff / n
    if va < n * 4 or vb < n * 4:  # flat frames (black, a colour): go by brightness
        return (1.0 if mad < 12 else 0.0), mad
    return cov / math.sqrt(va * vb), mad


def matches(a: bytes, b: bytes) -> bool:
    c, mad = similarity(a, b)
    return c >= 0.8 or (c >= 0.6 and mad < 18)
