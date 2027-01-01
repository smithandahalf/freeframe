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

When the cut's AAF is imported, its clip names say the scene directly
(Avid clips are named by scene and take: "23A_4", "Sc23A-T4", "A001_S23A_T4"
… it differs by production). Every visible clip whose name gives a scene of
the script places it there, in the cut's own order, silent scenes and scenes
cut into several parts included. Which naming a project uses is worked out
from its clips: the pattern that finds the most of the script's scenes wins.
The transcript then places only what the clip names don't.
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


#: Capitals that start action, not names.
_NOT_NAMES = {"A", "AN", "THE", "IT", "HE", "SHE", "WE", "THEY", "YOU", "I", "THIS", "THAT", "BANG", "BOOM", "SILENCE",
              "BLACK", "LATER", "CONTINUOUS", "MOMENTS LATER", "THE END", "TITLE", "SUPER", "INSERT", "BACK TO SCENE"}


def _likely_name(line: str) -> bool:
    """A character cue, not a line of action in capitals: no full stop or
    exclamation at the end, more than one letter, not "A …"."""
    s = re.sub(r"\s*\(.*?\)\s*$", "", line.strip())  # (V.O.), (CONT'D)
    if not s or s[-1] in ".!?,:;" or len(re.sub(r"[^A-Z]", "", s)) < 2:
        return False
    if s in _NOT_NAMES or (s.split()[0] in ("A", "AN") and len(s.split()) > 1):
        return False
    return True


def breakdown(pages: list[str], script_name: str, script_index: int, *, collect_actions=False) -> list[dict]:
    """The scenes of one script, in order."""
    scenes: list[dict] = []
    cur: dict | None = None
    seq = 0
    for page_no, page in enumerate(pages, start=1):
        character = None
        paragraph = None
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
                if collect_actions:
                    cur["paragraphs"] = []
                    paragraph = None
                scenes.append(cur)
                character = None
                continue
            if cur is None:
                continue
            cur["lines"] += 1
            if not line:
                paragraph = None
                character = None
                continue
            cur["text"].append(line)
            mc = _NAME_COLON.match(raw)
            if mc:
                paragraph = None
                name = _display(mc.group(1))
                if name not in cur["characters"]:
                    cur["characters"].append(name)
                cur["blocks"].append({"character": name, "text": mc.group(2).strip()})
                character = None
                continue
            if _is_cue(line) and _likely_name(line):
                # Listed once it has dialogue (below): a line in capitals
                # in the action ("A CRACK OF THUNDER.") isn't a character.
                paragraph = None
                character = _display(line)
                cur["blocks"].append({"character": character, "text": ""})
                continue
            if character is not None:
                if line.startswith("(") and line.endswith(")"):
                    continue
                b = cur["blocks"][-1]
                b["text"] = (b["text"] + " " + line).strip()
            else:
                if not cur["action"]:
                    cur["action"] = line
                if collect_actions and not re.fullmatch(r"(?:\d+\.?|CUT TO:|FADE (?:IN|OUT)[:.]?)", line):
                    if paragraph is None:
                        paragraph = []
                        cur["paragraphs"].append(paragraph)
                    paragraph.append(line)
    out = []
    for s in scenes:
        s["blocks"] = [b for b in s["blocks"] if b["text"]]
        named = list(s["characters"])  # NAME: lines
        for b in s["blocks"]:
            if b["character"] not in named:
                named.append(b["character"])
        s["characters"] = named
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


def build(scripts: list[dict], segments: list[dict], duration: float, clips: list[dict] | None = None,
          info: dict | None = None) -> list[dict]:
    """scripts: [{"name", "pages"}] (first = original); clips: the cut's
    visible picture clips [{a, b (seconds), clip}] when its AAF is in. Rows
    in script order with placement; the page orders them by the cut. A
    scene that plays in several places gets a row for each later part."""
    scenes: list[dict] = []
    for si, sc in enumerate(scripts):
        scenes.extend(breakdown(sc["pages"], sc["name"], si))
    by_clip: dict[int, list[dict]] = {}
    pattern, share = clip_naming(clips or [], scenes) if clips else (None, 0.0)
    if pattern and share >= 0.3:
        by_clip = place_by_clips(clips or [], scenes, pattern)
    if info is not None:
        info.update({"clip_naming": pattern if by_clip else None, "clip_share": round(share, 2)})
    # Clip names first; the transcript for scenes they don't place, where
    # the clips haven't already said what's playing.
    placed_t = place(match_lines(segments, scenes), len(scenes), duration)
    covered = sorted((p["start"], p["end"]) for ps in by_clip.values() for p in ps)

    def free(p: dict) -> bool:
        mid = (p["start"] + p["end"]) / 2
        return not any(a <= mid < b for a, b in covered)

    sure = bool(by_clip) and share >= 0.6
    rows = []
    extra = []
    for i, s in enumerate(scenes):
        parts = by_clip.get(i)
        if parts:
            p = {"start": parts[0]["start"], "end": parts[0]["end"], "lines": 0}
        else:
            t = placed_t.get(i)
            p = t if t and (not by_clip or free(t)) else None
            parts = [p] if p else []
        has_dialogue = bool(s["blocks"])
        if s["script_index"] == 0:
            status = "in_cut" if p else ("omitted" if has_dialogue or sure else "unplaced")
        else:
            status = "new" if p else "not_in_cut"
        rows.append({
            "key": s["key"], "script": s["script"], "script_index": s["script_index"], "seq": s["seq"],
            "number": s["number"], "heading": s["heading"], "dn": day_night(s["heading"]),
            "page": s["page"], "eighths": s["eighths"], "characters": s["characters"],
            "action": s["action"], "text": s["text"], "status": status, "replaces": None,
            "start": round(p["start"], 2) if p else None, "end": round(p["end"], 2) if p else None,
            "matched_lines": p["lines"] if p else 0,
            "parts": len(parts),
        })
        for n, q in enumerate(parts[1:], 2):
            extra.append({**rows[-1], "key": f"{s['key']}~{n}", "part": n, "start": round(q["start"], 2),
                          "end": round(q["end"], 2), "of": s["key"]})
    # A later script's scene in the cut that looks like an omitted original
    # scene replaces it.
    omitted = [r for r, s in zip(rows, scenes) if r["status"] == "omitted"]
    for r, s in zip(rows, scenes):
        if r["status"] != "new" or not omitted:
            continue
        best = max(omitted, key=lambda o: _alike(s, scenes[rows.index(o)]))
        if _alike(s, scenes[rows.index(best)]) >= 0.55:
            r["status"], r["replaces"] = "reshoot", best["number"] or best["heading"]
    for x in extra:
        x["status"] = next(r["status"] for r in rows if r["key"] == x["of"])
    return rows + extra


SUMMARY_SYSTEM = """You write an editor's continuity: one line per scene.
Each scene comes numbered, with its heading, characters and script text, and
when there's footage, what is said in the cut during it (the transcript, which
wins over the script where they differ: lines get changed and cut), its clip
names and the editor's notes. For each, a single plain sentence, present
tense, at most 18 words, saying what happens in it (who does what), not how
it's shot. Use character names as written. No quotes unless essential. Write
only from this scene's own material; never carry events over from another.
Answer JSON only: {"summaries": {"<number>": "<line>", ...}}"""


def summary_prompt(rows: list[dict], context: dict | None = None) -> str:
    """Numbered (1…n): a scene's key has its heading in it, and a key copied
    back by the model doesn't always match character for character."""
    parts = []
    for n, r in enumerate(rows, 1):
        head = f"#{n} {r.get('number') or ''} {r['heading']}".strip()
        who = ", ".join(r.get("characters") or [])
        block = [head + (f" | {who}" if who else ""), "Script: " + (r.get("text") or "")[:2500]]
        extra = (context or {}).get(r["key"]) or {}
        if extra.get("said"):
            block.append("In the cut: " + extra["said"][:1500])
        if extra.get("clips"):
            block.append("Clips: " + ", ".join(extra["clips"][:12]))
        if extra.get("notes"):
            block.append("Editor's notes: " + extra["notes"][:400])
        parts.append("\n".join(block))
    return "\n\n".join(parts)


def write_summaries(rows: list[dict], context: dict | None = None, chunk: int = 40) -> dict[str, str]:
    """{key: one line} for these scenes, from Claude, chunk by chunk."""
    from . import ai

    out: dict[str, str] = {}
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]
        answer = ai.ask_json(SUMMARY_SYSTEM, "", summary_prompt(part, context), max_tokens=8000, timeout=240)
        got = answer.get("summaries") or {}
        if isinstance(got, list):  # [{"n": 1, "summary": "..."}] now and then
            got = {str(x.get("n") or x.get("number")): x.get("summary") or x.get("line") for x in got if isinstance(x, dict)}
        for n, r in enumerate(part, 1):
            line = got.get(str(n)) if isinstance(got, dict) else None
            if line is None and isinstance(got, dict):
                line = got.get(r["key"])  # an answer keyed the old way
            if isinstance(line, str) and line.strip():
                out[r["key"]] = line.strip()[:300]
    return out


def cut_context(rows: list[dict], segments: list[dict], clips: list[dict], notes: dict | None = None) -> dict:
    """What the cut itself says about each placed scene: the transcript said
    during it, its clip names, and the editor's notes."""
    out: dict[str, dict] = {}
    for r in rows:
        a, b = r.get("start"), r.get("end")
        c: dict = {}
        if a is not None and b is not None:
            said = [str(s.get("text") or "").strip() for s in segments
                    if s.get("start") is not None and a - 0.5 <= float(s["start"]) < b]
            c["said"] = " ".join(x for x in said if x)
            names: list[str] = []
            for k in clips or []:
                mid = (k["a"] + k["b"]) / 2
                if a <= mid < b and k.get("clip") and k["clip"] not in names:
                    names.append(k["clip"])
            c["clips"] = names
        n = (notes or {}).get(r["key"]) or {}
        if n.get("notes"):
            c["notes"] = n["notes"]
        if c:
            out[r["key"]] = c
    return out


# ── Scenes from clip names (fork) ──────────────────────────────────────────

#: Ways productions name clips, each finding the scene (most specific first).
CLIP_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("S23A_T4", re.compile(r"(?:^|[ _\-])S(?:C|CN|CENE)?[ ._\-]?(?P<scene>[A-Z]?\d{1,4}[A-Z]{0,3})[ ._\-]?T(?:K|AKE)?[ ._\-]?\d{1,3}", re.I)),
    ("23A_4", re.compile(r"^(?:SC(?:ENE)?[ ._\-]?)?(?P<scene>[A-Z]?\d{1,4}[A-Z]{0,3})[ _\-/.](?:T(?:K|AKE)?[ ._\-]?)?\d{1,3}(?:\b|_|[A-Z])", re.I)),
    ("23A4", re.compile(r"^(?P<scene>\d{1,4}[A-Z]{1,3})\d{1,3}$", re.I)),
    ("Scene 23A", re.compile(r"\bSC(?:ENE)?[ ._\-]?(?P<scene>[A-Z]?\d{1,4}[A-Z]{0,3})\b", re.I)),
]


def _scene_index(scenes: list[dict]) -> dict[str, int]:
    """Scene number → index of the scene it is (the original script's first)."""
    out: dict[str, int] = {}
    for i, sc in sorted(enumerate(scenes), key=lambda x: (x[1]["script_index"], x[0])):
        n = (sc.get("number") or "").upper().lstrip("0") or (sc.get("number") or "")
        if n and n not in out:
            out[n] = i
    return out


def scene_for(label: str, numbers: dict[str, int]) -> int | None:
    """"23A" is scene 23A if the script has one, else scene 23 (setup A)."""
    x = label.upper().lstrip("0") or label.upper()
    if x in numbers:
        return numbers[x]
    base = re.sub(r"[A-Z]+$", "", x)
    if base in numbers:
        return numbers[base]
    head = re.sub(r"^[A-Z]", "", base)
    return numbers.get(head)


def clip_naming(events: list[dict], scenes: list[dict]) -> tuple[str | None, float]:
    """Which naming this cut's clips use: (pattern name, share of the cut's
    picture it finds a scene for)."""
    numbers = _scene_index(scenes)
    total = sum(e["b"] - e["a"] for e in events) or 1
    best, best_share = None, 0.0
    for name, rx in CLIP_PATTERNS:
        hit = 0
        for e in events:
            m = rx.search(e["clip"] or "")
            if m and scene_for(m.group("scene"), numbers) is not None:
                hit += e["b"] - e["a"]
        share = hit / total
        if share > best_share + 0.02:
            best, best_share = name, share
    return best, best_share


def place_by_clips(events: list[dict], scenes: list[dict], pattern: str) -> dict[int, list[dict]]:
    """{scene index: [{start, end}, …]} from the clips (seconds, in cut
    order). Unnamed clips between two of the same scene belong to it; short
    gaps between a scene's clips don't split it."""
    rx = dict(CLIP_PATTERNS)[pattern]
    numbers = _scene_index(scenes)
    labelled: list[tuple[float, float, int | None]] = []
    for e in sorted(events, key=lambda e: e["a"]):
        m = rx.search(e["clip"] or "")
        si = scene_for(m.group("scene"), numbers) if m else None
        labelled.append((e["a"], e["b"], si))
    # Unnamed clips (titles, stock, fills) take the scene either side of them
    # when it's the same; otherwise the one before.
    for i, (a, b, si) in enumerate(labelled):
        if si is None:
            prev = next((x[2] for x in reversed(labelled[:i]) if x[2] is not None), None)
            nxt = next((x[2] for x in labelled[i + 1:] if x[2] is not None), None)
            if prev is not None and (prev == nxt or b - a < 2.0):
                labelled[i] = (a, b, prev)
    parts: dict[int, list[dict]] = {}
    cur: dict | None = None
    cur_si: int | None = None
    for a, b, si in labelled:
        if si is None:
            cur, cur_si = None, None
            continue
        if cur is not None and si == cur_si and a - cur["end"] < 0.5:
            cur["end"] = b
            continue
        cur, cur_si = {"start": a, "end": b}, si
        parts.setdefault(si, []).append(cur)
    # A scene's "part" of under a second between others (a flash cut) stays
    # with the part it's nearest rather than making its own row.
    for si in list(parts):
        keep = [p for p in parts[si] if p["end"] - p["start"] >= 1.0] or parts[si][:1]
        parts[si] = keep
    return parts


# ── Scenes of the cut's own (fork) ─────────────────────────────────────────

#: Where a continuity keeps rows combined into scenes, in its edits.
GROUPS_KEY = "@groups"


def combine(ordered_rows: list[dict], groups: list[dict]) -> list[dict]:
    """Rows in cut order, each group of rows combined into one scene where
    they still play one after another (a rebuild can split them up: then
    they show as they are)."""
    out = list(ordered_rows)
    for g in groups or []:
        keys = list(g.get("keys") or [])
        at = [i for i, r in enumerate(out) if r.get("key") in keys]
        if len(at) < 2 or len(at) != len(keys) or at != list(range(at[0], at[0] + len(at))):
            continue
        members = out[at[0]:at[-1] + 1]
        starts = [m["start"] for m in members if m.get("start") is not None]
        ends = [m["end"] for m in members if m.get("end") is not None]
        dns = list(dict.fromkeys(m.get("dn") or "" for m in members if m.get("dn")))
        chars = list(dict.fromkeys(c for m in members for c in (m.get("characters") or [])))
        row = {
            "key": f"grp:{g['id']}", "group": g["id"], "script": members[0].get("script"), "script_index": 0,
            "seq": members[0].get("seq"), "number": g.get("number") or "",
            "heading": g.get("heading") or " / ".join(dict.fromkeys(m.get("heading") or "" for m in members)),
            "dn": "/".join(dns), "page": members[0].get("page"),
            "eighths": sum(int(m.get("eighths") or 0) for m in members), "characters": chars, "action": "",
            "summary": "", "status": "in_cut", "replaces": None,
            "start": min(starts) if starts else None, "end": max(ends) if ends else None,
            "edit": {k: g[k] for k in ("summary", "story_day", "notes") if g.get(k)},
            "members": [{"key": m["key"], "number": m.get("number") or "", "heading": m.get("heading") or ""} for m in members],
        }
        out[at[0]:at[-1] + 1] = [row]
    return out
