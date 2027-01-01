"""What people did to a transcript, kept for the next one (fork).

A transcript can be made again: re-transcribed in place, or for a new
version of the cut (a new longplay, stacked or not). People's work should
survive that unless they ask to start from scratch:

- speakers set by hand,
- words corrected by hand,
- lines deleted,
- speakers taken off the list (never used again),
- the scripts it was matched against.

`transcripts.memory` holds it: {"carry": [...], "removed": [...],
"excluded": [...], "fresh": bool}. It is refreshed on every save. When a new
transcript finishes, its lines are matched to the remembered ones by their
words (not their times, since a recut moves everything), and the work is
applied to the lines that match.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher

MAX_CARRY = 8000
MAX_REMOVED = 5000
#: How alike two lines' words must be to count as the same line.
SAME_LINE = 0.82


def norm(text: str) -> str:
    return " ".join(re.findall(r"[a-z0-9']+", (text or "").lower()))


def _shingles(n: str) -> set[str]:
    w = n.split()
    if len(w) < 3:
        return {n} if n else set()
    return {" ".join(w[i:i + 3]) for i in range(len(w) - 2)}


def remember(memory: dict | None, segments: list[dict]) -> dict:
    """The memory with the current hand work of `segments`."""
    m = dict(memory or {})
    carry = []
    for s in segments:
        manual, edited = bool(s.get("speaker_manual")), bool(s.get("edited"))
        if not (manual or edited):
            continue
        carry.append({
            # Match a future transcript by what the machine heard.
            "key": norm(s.get("orig_text") or s.get("text") or ""),
            "text": s.get("text") or "",
            "edited": edited,
            "speaker_manual": manual,
            "speaker": s.get("speaker"),
        })
    m["carry"] = carry[:MAX_CARRY]
    m.pop("fresh", None)
    return m


def note_removed(memory: dict | None, removed: list[dict]) -> dict:
    m = dict(memory or {})
    keys = [norm(s.get("orig_text") or s.get("text") or "") for s in removed]
    m["removed"] = (list(m.get("removed") or []) + [k for k in keys if k])[-MAX_REMOVED:]
    return m


def exclude_speaker(memory: dict | None, name: str, on: bool = True) -> dict:
    m = dict(memory or {})
    names = [n for n in (m.get("excluded") or []) if n.lower() != name.lower()]
    if on:
        names.append(name)
    m["excluded"] = names
    return m


class _Index:
    def __init__(self, keys: list[str]):
        self.keys = keys
        self.by: dict[str, list[int]] = {}
        for i, k in enumerate(keys):
            for sh in _shingles(k):
                self.by.setdefault(sh, []).append(i)

    def best(self, key: str, used: set[int] | None = None) -> tuple[int, float]:
        cands: dict[int, int] = {}
        for sh in _shingles(key):
            for i in self.by.get(sh, ()):
                if used is None or i not in used:
                    cands[i] = cands.get(i, 0) + 1
        best_i, best = -1, 0.0
        for i in sorted(cands, key=lambda i: -cands[i])[:12]:
            r = SequenceMatcher(None, key, self.keys[i], autojunk=False).ratio()
            if r > best:
                best_i, best = i, r
        return best_i, best


def carry_over(segments: list[dict], memory: dict | None) -> tuple[list[dict], dict]:
    """New lines with the remembered work applied. Returns (lines, counts)."""
    m = memory or {}
    counts = {"speakers": 0, "words": 0, "removed": 0}
    if not m or m.get("fresh"):
        return segments, counts
    carry = list(m.get("carry") or [])
    removed = _Index(list(m.get("removed") or []))
    index = _Index([c["key"] for c in carry])
    excluded = {n.lower() for n in (m.get("excluded") or [])}
    used: set[int] = set()
    out = []
    for seg in segments:
        seg = dict(seg)
        key = norm(seg.get("text", ""))
        if not key:
            out.append(seg)
            continue
        _ri, rr = removed.best(key)
        if rr >= 0.9:
            counts["removed"] += 1
            continue
        i, r = index.best(key, used)
        if i >= 0 and r >= SAME_LINE:
            used.add(i)
            c = carry[i]
            if c.get("edited") and c.get("text"):
                seg["orig_text"] = seg.get("text", "")
                seg["text"] = c["text"]
                seg["edited"] = True
                counts["words"] += 1
            if c.get("speaker_manual"):
                if c.get("speaker"):
                    seg["speaker"] = c["speaker"]
                    seg["speaker_confidence"] = 1.0
                else:
                    seg.pop("speaker", None)
                    seg.pop("speaker_confidence", None)
                seg["speaker_manual"] = True
                counts["speakers"] += 1
        if seg.get("speaker") and seg["speaker"].lower() in excluded and not seg.get("speaker_manual"):
            seg.pop("speaker", None)
            seg.pop("speaker_confidence", None)
        out.append(seg)
    return out, counts


def speakers_by_use(segments: list[dict]) -> list[str]:
    """Speakers, most lines first."""
    n: dict[str, int] = {}
    for s in segments:
        if s.get("speaker"):
            n[s["speaker"]] = n.get(s["speaker"], 0) + 1
    return sorted(n, key=lambda k: (-n[k], k.lower()))


def line_anchor(segment: dict) -> str:
    """Identify the spoken words even after an editor corrects the text."""
    import hashlib
    words = re.findall(r"\w+", (segment.get("orig_text") or segment.get("text") or "").casefold())
    return hashlib.sha256(" ".join(words).encode()).hexdigest() if words else ""


def remap_positions(positions: dict, lines: list[dict]) -> dict:
    """Only carry a placement to unambiguous words in the same cut."""
    starts = {}
    for line in lines:
        starts.setdefault(line_anchor(line), []).append(line.get("start"))
    result = {}
    for key, position in positions.items():
        anchor = position.get("anchor")
        if not anchor:
            result[key] = position
            continue
        times = starts.get(anchor, [])
        old = position.get("start")
        target = old if old in times else times[0] if len(times) == 1 else None
        result[key] = {**position, "start": target}
    return result
