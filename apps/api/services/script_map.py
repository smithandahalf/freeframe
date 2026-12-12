"""Script map (fork): where each scene of one or more scripts is in a cut.

For a first script plus a reshoot or pickup script whose scenes aren't
numbered, Claude reads every scene (heading, characters, dialogue) and the
cut's transcript (which follows the cut's order) and says, for each scene:
whether it's in this cut, where (seconds), and how a later script's scene
relates to the earlier one (it replaces it, adds to it, or is new).
One call per map; the scripts are sent once with prompt caching.
"""
from __future__ import annotations

import json

from . import ai
from .smart_cleanup import _fmt

STATE_TTL = 60 * 60 * 24 * 14

SYSTEM = """You map screenplay scenes onto a film cut for its editor.
You get one or more scripts (the first is the original; later ones are
reshoot / additional scenes, often unnumbered and out of order) as scenes
with ids, and the cut's transcript in play order as `seconds|speaker|text`.

For EVERY scene of every script, decide:
- "status": "in_cut" (clearly plays), "partial" (some of it plays), or
  "not_in_cut" (no sign of it).
- "start"/"end": seconds where it plays in the cut (null if not in the cut).
- "relation" (later scripts only; "original" for the first script):
  "replaces" an earlier scene, "adds_to" an earlier scene, or "new".
- "other": the id of the earlier scene it replaces or adds to, else null.
- "confidence": 0 to 1; "note": a short reason (lines that match, what
  changed), e.g. "matches 'Where were you last night?'; reshoot replaces the
  diner version".
Judge by dialogue and characters, not headings alone: locations change in
reshoots. Say so when unsure rather than guess.

Answer with JSON only: {"scenes": [{"id", "status", "start", "end",
"relation", "other", "confidence", "note"}]}."""


def state_key(version_id) -> str:
    return f"ai:scriptmap:{version_id}"


def read_state(version_id) -> dict | None:
    try:
        from .redis_service import get_redis
        raw = get_redis().get(state_key(version_id))
        return json.loads(raw) if raw else None
    except Exception:
        return None


def write_state(version_id, state: dict) -> None:
    from .redis_service import get_redis
    get_redis().set(state_key(version_id), json.dumps(state), ex=STATE_TTL)


def scene_id(script_index: int, n: int) -> str:
    return f"{chr(ord('A') + script_index)}{n}"


def build_context(scripts: list[dict]) -> str:
    """scripts: [{"name", "scenes": [parse_scenes rows]}] in order."""
    parts = []
    for si, sc in enumerate(scripts):
        role = "ORIGINAL SCRIPT" if si == 0 else "LATER SCRIPT (reshoots / additional scenes)"
        parts.append(f"=== {role} {chr(ord('A') + si)}: {sc['name']} ===")
        for s in sc["scenes"]:
            chars = ", ".join(s["characters"])
            parts.append(f"[{scene_id(si, s['n'])}] p.{s['page']} {s['heading']} | {chars}\n{s['text']}")
    return "\n".join(parts)


def transcript_prompt(segments: list[dict]) -> str:
    rows = [f"{s.get('start', 0):.0f}|{s.get('speaker') or '-'}|{(s.get('text') or '').strip()}" for s in segments]
    return "CUT TRANSCRIPT:\n" + "\n".join(rows)


def tidy(raw: list, scripts: list[dict], duration: float) -> list[dict]:
    """Every scene once, in script order, with the model's answer where it
    gave a readable one."""
    given = {}
    for r in raw or []:
        if isinstance(r, dict) and r.get("id"):
            given[str(r["id"]).strip()] = r
    out = []
    for si, sc in enumerate(scripts):
        for s in sc["scenes"]:
            sid = scene_id(si, s["n"])
            r = given.get(sid, {})
            status = r.get("status") if r.get("status") in ("in_cut", "partial", "not_in_cut") else "unknown"

            def secs(v):
                try:
                    f = float(v)
                    return max(0.0, min(duration or f, f))
                except (TypeError, ValueError):
                    return None
            start, end = secs(r.get("start")), secs(r.get("end"))
            if status == "not_in_cut":
                start = end = None
            relation = r.get("relation") if r.get("relation") in ("replaces", "adds_to", "new", "original") else (
                "original" if si == 0 else None)
            try:
                conf = max(0.0, min(1.0, float(r.get("confidence", 0.5))))
            except (TypeError, ValueError):
                conf = 0.5
            out.append({
                "id": sid, "script": sc["name"], "script_index": si, "n": s["n"], "page": s["page"],
                "heading": s["heading"], "characters": s["characters"],
                "status": status, "start": start, "end": end,
                "relation": relation, "other": (str(r["other"]) if r.get("other") else None),
                "confidence": round(conf, 2), "note": str(r.get("note") or "")[:300],
            })
    return out


def run(version_id, scripts: list[dict], segments: list[dict]) -> None:
    duration = max((float(s.get("end") or 0) for s in segments), default=0.0)
    state = {"status": "running", "scenes": [], "error": None,
             "scripts": [s["name"] for s in scripts], "segment_count": len(segments)}
    write_state(version_id, state)
    try:
        answer = ai.ask_json(SYSTEM, build_context(scripts), transcript_prompt(segments),
                             max_tokens=16000, timeout=420)
        state.update(status="ready", scenes=tidy(answer.get("scenes") or [], scripts, duration))
    except ai.AiError as err:
        state.update(status="failed", error=str(err))
    except Exception:  # noqa: BLE001
        state.update(status="failed", error="The script map stopped unexpectedly.")
    write_state(version_id, state)


__all__ = ["run", "read_state", "write_state", "tidy", "build_context", "_fmt"]
