"""The continuity sheet (fork): a cut's scenes as an editable spreadsheet.

Each row is a run of the cut's shots (from its AAF, or found in the picture),
with its scene number, INT/EXT, location, day/night, characters, a
description and notes. Claude proposes the rows (from clip names, the
scripts and the dialogue) and describes each from a few frames, the script
and what is said; people change anything, split, merge and reorder. Cells
people typed are marked "you" and never overwritten.

Kept in ContinuityDoc.edits["@sheet"]: {"rows": [...], "proposed_at": ...}.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Optional

from . import continuity

SHEET_KEY = "@sheet"
FIELDS = ("number", "int_ext", "location", "dn", "characters", "description", "notes")
INT_EXT = ("INT", "EXT", "INT/EXT")
#: A boundary this close to a cut in the picture moves onto it (seconds).
SNAP = 3.0
#: A gap no longer than this between proposed scenes joins the scene before.
JOIN_GAP = 20.0

_IE = re.compile(r"^\s*(INT\.?\s*/\s*EXT\.?|EXT\.?\s*/\s*INT\.?|I\s*/\s*E\.?|INT\.?|EXT\.?)\s*", re.I)
_CLIP_SCENE = re.compile(r"^(?:S(?:C|CN|CENE)?[ ._\-]?)?(\d{1,4}[A-Z]{0,3})(?=[ _\-/.]|$)", re.I)


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def split_heading(heading: str) -> dict:
    """"INT. KITCHEN - NIGHT" -> INT, KITCHEN, NIGHT."""
    h = (heading or "").strip()
    ie = ""
    m = _IE.match(h)
    if m:
        raw = re.sub(r"[.\s]", "", m.group(1).upper())
        ie = "INT/EXT" if "/" in raw else raw
        h = h[m.end():]
    dn = continuity.day_night(heading or "")
    loc = h.rsplit(" - ", 1)[0] if " - " in h else h
    return {"int_ext": ie if ie in INT_EXT else "", "location": loc.strip(" -.").title()[:120], "dn": dn}


def cuts_of(shots: list[dict], duration: float) -> list[float]:
    pts = {0.0, round(duration, 3)} | {round(float(s["a"]), 3) for s in shots} | {round(float(s["b"]), 3) for s in shots}
    return sorted(p for p in pts if 0 <= p <= duration + 0.01)


def snap(t: float, cuts: list[float], within: float = SNAP) -> float:
    if not cuts:
        return t
    best = min(cuts, key=lambda c: abs(c - t))
    return best if abs(best - t) <= within else t


def blank_row(a: float, b: float, **kw) -> dict:
    row = {"id": new_id(), "start": round(a, 3), "end": round(b, 3), "number": "", "int_ext": "", "location": "",
           "dn": "", "characters": [], "description": "", "notes": "", "script_key": None, "by": {}}
    row.update(kw)
    return row


def _speakers(segments: list[dict], a: float, b: float) -> list[str]:
    out: list[str] = []
    for s in segments:
        st = s.get("start")
        if st is None or not (a - 0.3 <= float(st) < b):
            continue
        sp = str(s.get("speaker") or "").strip()
        if sp and not re.match(r"^(speaker|spk)[ _]?\d+$", sp, re.I) and sp not in out:
            out.append(sp)
    return out


def propose(placed: list[dict], shots: list[dict], segments: list[dict], duration: float) -> list[dict]:
    """Rows in cut order from the continuity's placed scenes (clip names,
    then the transcript), with edges moved onto the picture's cuts. Stretches
    no scene was placed in join the scene before when short, or get a row of
    their own (named from clip names when they say a scene)."""
    cuts = cuts_of(shots, duration)
    items = sorted((r for r in placed if r.get("start") is not None and r.get("end") is not None
                    and r.get("status") not in ("omitted", "not_in_cut", "unplaced")), key=lambda r: r["start"])
    rows: list[dict] = []
    for r in items:
        a, b = snap(float(r["start"]), cuts), snap(float(r["end"]), cuts)
        if rows and a < rows[-1]["end"]:
            a = rows[-1]["end"]
        if b - a < 1.0:
            continue
        key = r.get("of") or r["key"]
        if rows and rows[-1]["script_key"] == key and a - rows[-1]["end"] <= JOIN_GAP:
            rows[-1]["end"] = round(b, 3)  # the same scene again straight after
            continue
        parts = split_heading(r.get("heading") or "")
        cast = list(r.get("characters") or [])
        for sp in _speakers(segments, a, b):
            if sp.upper() not in (c.upper() for c in cast):
                cast.append(sp)
        rows.append(blank_row(a, b, number=str(r.get("number") or ""), script_key=key, characters=cast[:20],
                              by={"number": "script", "int_ext": "script", "location": "script", "dn": "script",
                                  "characters": "script"}, **parts))
    # Fill what no scene covers.
    out: list[dict] = []
    t = 0.0
    for r in rows + [None]:
        nxt = r["start"] if r else duration
        if nxt - t > 0.5:
            if out and nxt - t <= JOIN_GAP:
                out[-1]["end"] = round(nxt, 3)
            elif r and not out and nxt - t <= JOIN_GAP:
                r["start"] = round(t, 3)
            else:
                out.extend(_from_clips(shots, t, nxt, segments))
        if r:
            out.append(r)
            t = r["end"]
    return out or ([blank_row(0, duration)] if duration > 0 else [])


def _clip_scene(name: str) -> str:
    m = _CLIP_SCENE.match((name or "").strip())
    return m.group(1).upper() if m else ""


def _from_clips(shots: list[dict], a: float, b: float, segments: list[dict]) -> list[dict]:
    """Rows for a stretch with no placed scene: runs of shots whose clip
    names give the same scene, else one row."""
    inside = [s for s in shots if a - 0.01 <= (s["a"] + s["b"]) / 2 < b + 0.01]
    runs: list[list] = []
    for s in inside:
        sc = _clip_scene(s.get("clip") or "")
        if runs and (runs[-1][0] == sc or not sc):
            runs[-1][2] = s["b"]
        else:
            runs.append([sc, s["a"], s["b"]])
    if not runs or all(not r[0] for r in runs):
        return [blank_row(a, b, characters=_speakers(segments, a, b))]
    runs[0][1], runs[-1][2] = a, b
    for i in range(1, len(runs)):
        runs[i][1] = runs[i - 1][2]
    return [blank_row(x, y, number=sc, characters=_speakers(segments, x, y), by={"number": "clips"} if sc else {})
            for sc, x, y in runs]


def script_scenes(placed: list[dict]) -> list[dict]:
    """Every scene of the scripts with where it stands in the cut (fork):
    in it, omitted, a reshoot (of which), new, or not in it. What the old
    script-order list showed, kept beside the sheet."""
    out = []
    for r in placed:
        if r.get("of"):
            continue  # a later part of a scene already listed
        out.append({
            "key": r["key"], "script": r.get("script") or "", "script_index": r.get("script_index", 0),
            "number": str(r.get("number") or ""), "heading": r.get("heading") or "", "page": r.get("page"),
            "status": r.get("status") or "", "replaces": r.get("replaces"),
        })
    return out


# ── Saving what people send ────────────────────────────────────────────────

def clean_rows(incoming: list, current: list[dict], duration: float | None = None) -> list[dict]:
    """The rows as sent from the page, checked. A cell Claude filled that
    the page sends back empty (it hadn't seen it yet) keeps Claude's text."""
    have = {r["id"]: r for r in current or []}
    out: list[dict] = []
    seen: set[str] = set()
    for raw in incoming[:3000]:
        if not isinstance(raw, dict):
            continue
        rid = str(raw.get("id") or "")[:20] or new_id()
        if rid in seen:
            rid = new_id()
        seen.add(rid)
        try:
            a, b = float(raw.get("start") or 0), float(raw.get("end") or 0)
        except (TypeError, ValueError):
            continue
        if duration:
            a, b = max(0.0, min(a, duration)), max(0.0, min(b, duration))
        if b < a:
            a, b = b, a
        by = {k: str(v)[:10] for k, v in (raw.get("by") or {}).items() if k in FIELDS} if isinstance(raw.get("by"), dict) else {}
        row = blank_row(a, b, id=rid, script_key=(str(raw["script_key"])[:600] if raw.get("script_key") else None), by=by)
        for f in ("number", "location", "description", "notes", "dn"):
            row[f] = str(raw.get(f) or "")[: 4000 if f in ("description", "notes") else 120]
        ie = str(raw.get("int_ext") or "").upper()
        row["int_ext"] = ie if ie in INT_EXT else ""
        chars = raw.get("characters") or []
        row["characters"] = [str(c).strip()[:80] for c in chars if str(c).strip()][:40] if isinstance(chars, list) else []
        old = have.get(rid)
        if old:
            # Remember explicit boundary corrections across subsequent sheet saves.
            if old.get("by", {}).get("start") == "you" or abs(old["start"] - a) > 0.001:
                row["by"]["start"] = "you"
            for f in FIELDS:
                if not row[f] and old.get(f) and old.get("by", {}).get(f) == "claude" and by.get(f) != "you":
                    row[f] = old[f]
                    row["by"][f] = "claude"
        out.append(row)
    return out


# ── Claude describes a scene from its frames ───────────────────────────────

DESCRIBE_SYSTEM = """You help a film editor keep a continuity: one row per scene of a cut.
For a scene you get a few frames from it in order, what is said in it (the
transcript, with speakers when known), the script's scene when it was matched
(heading, characters, text), its clip names and the cast list.
Write:
- "description": what happens in the scene, 1 to 2 plain sentences, present
  tense, at most 40 words: who does what, and anything a viewer must not miss.
  Go by the frames and the dialogue; the script is a guide, the cut wins.
- "location": the place, short ("Kitchen", "Hospital corridor", "Car, moving").
- "int_ext": INT, EXT or INT/EXT, from what the frames show.
- "dn": DAY, NIGHT, DAWN, DUSK or "" if you can't tell.
- "characters": who is in it (seen or heard), using names from the cast list
  as written where they fit; people not in it by a short description.
Answer JSON only: {"description": "...", "location": "...", "int_ext": "...", "dn": "...", "characters": ["..."]}"""


def describe_prompt(row: dict, scene: Optional[dict], said: list[str], clips: list[str], cast: list[str]) -> str:
    parts = [f"Cast: {', '.join(cast[:80]) or '(none known)'}"]
    if scene:
        parts.append(f"Script scene {scene.get('number') or ''}: {scene.get('heading') or ''}\n"
                     f"Script characters: {', '.join(scene.get('characters') or [])}\n"
                     f"Script text: {(scene.get('text') or '')[:1500]}")
    else:
        parts.append("No script scene was matched to this part of the cut.")
    if row.get("number"):
        parts.append(f"The editor's scene number: {row['number']}")
    if clips:
        parts.append(f"Clip names: {', '.join(clips[:30])}")
    parts.append("Said in the cut:\n" + ("\n".join(said[:60]) if said else "(nothing)"))
    if row.get("notes"):
        parts.append(f"Editor's notes: {row['notes'][:500]}")
    return "\n\n".join(parts)


def apply_description(row: dict, answer: dict, *, force: bool = False) -> dict:
    """Claude's answer into the cells nobody typed (all but typed ones when
    `force`)."""
    by = dict(row.get("by") or {})
    for f in ("description", "location", "dn", "int_ext", "characters"):
        val = answer.get(f)
        if f == "characters":
            val = [str(c).strip()[:80] for c in (val or []) if str(c).strip()][:30] if isinstance(val, list) else None
        else:
            val = str(val or "").strip()
            if f == "int_ext":
                val = val.upper() if val.upper() in INT_EXT else ""
            elif f == "dn":
                val = val.upper()[:20]
            val = val[: 1000 if f == "description" else 120]
        if not val or by.get(f) == "you":
            continue
        if row.get(f) and by.get(f) not in ("claude", None, "") and not force and f != "description":
            continue  # the script's or clip names' value stays unless asked again
        row[f] = val
        by[f] = "claude"
    row["by"] = by
    return row


def frame_times(a: float, b: float, n: int = 3) -> list[float]:
    span = max(0.1, b - a)
    return [round(a + span * (i + 1) / (n + 1), 2) for i in range(n)]


def to_json(rows: list[dict]) -> str:
    return json.dumps(rows)
