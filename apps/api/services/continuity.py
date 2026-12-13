"""Continuity (fork): the editor's scene-by-scene list for a cut.

From the scripts picked for a cut (the first is the original; later ones
reshoots or new scenes, numbered or not) and the cut's transcript:

1. Each script splits into scenes at its headings: number, heading, day /
   night, page, length in eighths of a page, characters, the first line of
   action, and its dialogue.
2. Each transcript line is matched to the dialogue it speaks (the speaker
   matching engine), which says which scene is playing when. A scene's
   longest run of matched lines places it in the cut; it runs until the
   next placed scene starts.
3. Scenes of the original script that never play are omitted; later
   scripts' scenes that play are reshoots (replacing an omitted scene that
   looks like them: same location, same people) or new.
4. Optionally Claude writes the one-line summaries.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher

from .script_match import (
    MIN_CONFIDENCE, _HEADING, _NAME_COLON, _display, _is_cue, _key_words, _similarity, _words,
)

LINES_PER_PAGE = 55
_NUM_FRONT = re.compile(r"^([A-Z]?\d+[A-Z]{0,2})\.?\s+")
_NUM_BACK = re.compile(r"\s+([A-Z]?\d+[A-Z]{0,2})\.?$")
_TIMES = ("DAY", "NIGHT", "MORNING", "EVENING", "DUSK", "DAWN", "CONTINUOUS", "LATER", "SUNSET", "SUNRISE",
          "MOMENTS LATER", "SAME", "NIGHT/DAY")


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip().upper())


def day_night(heading: str) -> str:
    tail = heading.rsplit(" - ", 1)[-1].strip().upper() if " - " in heading else ""
    for t in _TIMES:
        if tail.startswith(t):
            return {"MORNING": "DAY", "SUNRISE": "DAY", "DAWN": "DAY", "EVENING": "NIGHT", "DUSK": "NIGHT",
                    "SUNSET": "NIGHT"}.get(t, t)
    return ""


def breakdown(pages: list[str], script_name: str, script_index: int) -> list[dict]:
    """The scenes of one script, in order."""
    scenes: list[dict] = []
    cur: dict | None = None
    seq = 0
    for page_no, page in enumerate(pages, start=1):
        character = None
        for raw in (page or "").splitlines():
            line = raw.strip()
            bare = line
            num = None
            m = _NUM_FRONT.match(bare)
            if m:
                num, bare = m.group(1), bare[m.end():]
            m2 = _NUM_BACK.search(bare)
            if m2 and _HEADING.match(bare):
                num = num or m2.group(1)
                bare = bare[: m2.start()]
            if _HEADING.match(bare):
                seq += 1
                cur = {
                    "script": script_name, "script_index": script_index, "seq": seq,
                    "number": num or (str(seq) if script_index == 0 else ""),
                    "heading": _norm(bare), "page": page_no, "lines": 0,
                    "characters": [], "action": "", "blocks": [], "text": [],
                }
                scenes.append(cur)
                character = None
                continue
            if cur is None:
                continue
            cur["lines"] += 1
            if not line:
                character = None
                continue
            cur["text"].append(line)
            mc = _NAME_COLON.match(raw)
            if mc:
                name = _display(mc.group(1))
                if name not in cur["characters"]:
                    cur["characters"].append(name)
                cur["blocks"].append({"character": name, "text": mc.group(2).strip()})
                character = None
                continue
            if _is_cue(line):
                character = _display(line)
                if character not in cur["characters"]:
                    cur["characters"].append(character)
                cur["blocks"].append({"character": character, "text": ""})
                continue
            if character is not None:
                if line.startswith("(") and line.endswith(")"):
                    continue
                b = cur["blocks"][-1]
                b["text"] = (b["text"] + " " + line).strip()
            elif not cur["action"]:
                cur["action"] = line
    out = []
    for s in scenes:
        s["blocks"] = [b for b in s["blocks"] if b["text"]]
        s["eighths"] = max(1, round(s["lines"] / LINES_PER_PAGE * 8))
        s["text"] = " ".join(s["text"])[:1500]
        s["key"] = f"{script_index}|{s['number'] or s['seq']}|{s['heading']}"
        out.append(s)
    return out


def match_lines(segments: list[dict], scenes: list[dict]) -> list[tuple[float, float, int]]:
    """(start, end, scene index) for each transcript line that clearly speaks
    a scene's dialogue, in time order."""
    blocks: list[tuple[int, list[str]]] = []
    index: dict[str, set[int]] = {}
    for si, sc in enumerate(scenes):
        for b in sc["blocks"]:
            bi = len(blocks)
            blocks.append((si, _words(b["text"])))
            for w in set(_key_words(b["text"])):
                index.setdefault(w, set()).add(bi)
    out = []
    prev = -1
    for seg in sorted(segments, key=lambda s: s.get("start", 0)):
        text = seg.get("text", "")
        words = _words(text)
        if len(words) < 3:
            continue
        counts: dict[int, int] = {}
        for w in _key_words(text):
            for i in index.get(w, ()):
                counts[i] = counts.get(i, 0) + 1
        cands = sorted(counts, key=lambda i: (-counts[i], abs(i - prev)))[:12]
        best_i, best = -1, 0.0
        for i in cands:
            score = _similarity(words, blocks[i][1])
            if 0 <= prev <= i <= prev + 4:
                score += 0.05
            if score > best:
                best_i, best = i, score
        if best_i >= 0 and best >= MIN_CONFIDENCE + 0.1:
            out.append((float(seg.get("start", 0)), float(seg.get("end", seg.get("start", 0))), blocks[best_i][0]))
            prev = best_i
    return out


def place(matches: list[tuple[float, float, int]], n_scenes: int, duration: float) -> dict[int, dict]:
    """Where each scene plays: its longest run of matched lines. Each runs
    until the next placed scene starts."""
    runs: dict[int, list[tuple[float, float, int]]] = {}
    i = 0
    while i < len(matches):
        si = matches[i][2]
        j = i
        while j + 1 < len(matches) and matches[j + 1][2] == si:
            j += 1
        start, end, count = matches[i][0], matches[j][1], j - i + 1
        best = runs.get(si)
        if best is None or count > best[0][2]:
            runs[si] = [(start, end, count)]
        i = j + 1
    placed = {si: {"start": r[0][0], "end": r[0][1], "lines": r[0][2]} for si, r in runs.items() if r[0][2] >= 2}
    order = sorted(placed, key=lambda si: placed[si]["start"])
    for k, si in enumerate(order):
        nxt = placed[order[k + 1]]["start"] if k + 1 < len(order) else max(duration, placed[si]["end"])
        placed[si]["end"] = max(placed[si]["end"], nxt)
    return placed


def _alike(a: dict, b: dict) -> float:
    loc = SequenceMatcher(None, a["heading"].split(" - ")[0], b["heading"].split(" - ")[0]).ratio()
    ca, cb = set(a["characters"]), set(b["characters"])
    people = len(ca & cb) / max(1, len(ca | cb))
    return 0.6 * loc + 0.4 * people


def build(scripts: list[dict], segments: list[dict], duration: float) -> list[dict]:
    """scripts: [{"name", "pages"}] (first = original). Rows in script
    order with placement; the page orders them by the cut."""
    scenes: list[dict] = []
    for si, sc in enumerate(scripts):
        scenes.extend(breakdown(sc["pages"], sc["name"], si))
    placed = place(match_lines(segments, scenes), len(scenes), duration)
    rows = []
    for i, s in enumerate(scenes):
        p = placed.get(i)
        has_dialogue = bool(s["blocks"])
        if s["script_index"] == 0:
            status = "in_cut" if p else ("omitted" if has_dialogue else "unplaced")
        else:
            status = "new" if p else "not_in_cut"
        rows.append({
            "key": s["key"], "script": s["script"], "script_index": s["script_index"], "seq": s["seq"],
            "number": s["number"], "heading": s["heading"], "dn": day_night(s["heading"]),
            "page": s["page"], "eighths": s["eighths"], "characters": s["characters"],
            "action": s["action"], "text": s["text"], "status": status, "replaces": None,
            "start": round(p["start"], 2) if p else None, "end": round(p["end"], 2) if p else None,
            "matched_lines": p["lines"] if p else 0,
        })
    # A later script's scene in the cut that looks like an omitted original
    # scene replaces it.
    omitted = [r for r, s in zip(rows, scenes) if r["status"] == "omitted"]
    for r, s in zip(rows, scenes):
        if r["status"] != "new" or not omitted:
            continue
        best = max(omitted, key=lambda o: _alike(s, scenes[rows.index(o)]))
        if _alike(s, scenes[rows.index(best)]) >= 0.55:
            r["status"], r["replaces"] = "reshoot", best["number"] or best["heading"]
    return rows


SUMMARY_SYSTEM = """You write an editor's continuity: one line per scene.
For each scene, a single plain sentence, present tense, at most 18 words,
saying what happens (who does what), not how it's shot. Use character names
as written. No quotes from the dialogue unless essential.
Answer JSON only: {"summaries": {"<key>": "<line>", ...}}"""


def summary_prompt(rows: list[dict]) -> str:
    parts = []
    for r in rows:
        parts.append(f"[{r['key']}] {r['heading']} | {', '.join(r['characters'])}\n{r['text'][:700]}")
    return "\n\n".join(parts)
