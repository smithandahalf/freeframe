"""Script map (fork): where each scene of one or more scripts is in a cut.

For a first script plus a reshoot or pickup script whose scenes aren't
numbered, Claude reads every scene (heading, characters, dialogue) and the
cut's transcript (which follows the cut's order) and says, for each scene:
whether it's in this cut, where (seconds), and how a later script's scene
relates to the earlier one (it replaces it, adds to it, or is new).
Each batch shares the same cacheable scripts and transcript.
"""
from __future__ import annotations

import hashlib
import json
import time

from . import ai
from .smart_cleanup import _fmt

BATCH_SIZE = 40
MIN_BATCH = 5
STALE_AFTER = 900  # Longer than a single Claude request.
STATE_TTL = 60 * 60 * 24 * 14

SYSTEM = """You map screenplay scenes onto a film cut for its editor.
You get one or more scripts (the first is the original; later ones are
reshoot / additional scenes, often unnumbered and out of order) as scenes
with ids, and the cut's transcript in play order as `seconds|speaker|text`.

Use all scripts for context. Return one row for each requested id only.
For each requested scene, decide:
- "status": "in_cut" (clearly plays), "partial" (some of it plays), or
  "not_in_cut" (no sign of it).
- "start"/"end": seconds where it plays in the cut (null if not in the cut).
- "relation" (later scripts only; "original" for the first script):
  "replaces" an earlier scene, "adds_to" an earlier scene, or "new".
- "other": the id of the earlier scene it replaces or adds to, else null.
- "confidence": 0 to 1; "note": a reason under 25 words (lines that match, what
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
        state = json.loads(raw) if raw else None
        if state and state["status"] == "running" and time.time() - state.get("updated", 0) > STALE_AFTER:
            state.update(status="failed", error="Mapping was interrupted. Retry to continue.")
        return state
    except Exception:
        return None


def write_state(version_id, state: dict) -> None:
    from .redis_service import get_redis
    state["updated"] = time.time()
    get_redis().set(state_key(version_id), json.dumps(state), ex=STATE_TTL)


def scene_id(script_index: int, n: int) -> str:
    return f"{chr(ord('A') + script_index)}{n}"


def build_context(scripts: list[dict]) -> str:
    """scripts: [{"name", "scenes": [parse_scenes rows]}] in order."""
    parts = []
    for si, sc in enumerate(scripts):
        role = "ORIGINAL SCRIPT" if si == 0 else f"LATER SCRIPT ({sc.get('role', 'additional')})"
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


def run(version_id, scripts: list[dict], segments: list[dict], previous: dict | None = None) -> None:
    duration = max((float(s.get("end") or 0) for s in segments), default=0.0)
    state = {"status": "running", "scenes": [], "error": None,
             "scripts": [s["name"] for s in scripts], "segment_count": len(segments)}
    state["roles"] = [sc.get("role", "original" if i == 0 else "additional") for i, sc in enumerate(scripts)]
    state["script_ids"] = [sc.get("id") for sc in scripts]
    try:
        context = build_context(scripts) + "\n\n" + transcript_prompt(segments)
        ids = [scene_id(si, s["n"]) for si, sc in enumerate(scripts) for s in sc["scenes"]]
        # A link to another cut, changed script order, or edited dialogue invalidates prior work.
        fingerprint = hashlib.sha256(json.dumps([SYSTEM, scripts, segments], sort_keys=True).encode()).hexdigest()
        found = {}
        if previous and previous.get("fingerprint") == fingerprint and previous.get("completed", 0) < len(ids):
            found = {r["id"]: r for r in previous["scenes"] if r["status"] != "unknown"}
        state.update(fingerprint=fingerprint, total=len(ids))

        def checkpoint() -> None:
            rows = tidy(list(found.values()), scripts, duration)
            state.update(completed=len(found), scenes=[r for r in rows if r["id"] in found])
            write_state(version_id, state)

        checkpoint()
        last_error = None

        def collect(batch: list[str], retry_missing: bool = True) -> None:
            nonlocal last_error
            prompt = "Map only these scene ids in order:\n" + json.dumps(batch)
            try:
                answer = ai.ask_json(SYSTEM, context, prompt, max_tokens=16000, timeout=420)
                rows = answer.get("scenes")
                if not isinstance(rows, list):
                    raise ai.AiUnreadable("Claude did not return a scene list.")
            except ai.AiUnreadable as err:
                last_error = err
                # Bound the cost of repeated malformed replies on a long cut.
                if len(batch) > MIN_BATCH:
                    mid = len(batch) // 2
                    collect(batch[:mid], retry_missing)
                    collect(batch[mid:], retry_missing)
                return
            for row in rows:
                if isinstance(row, dict):
                    sid = str(row.get("id", "")).strip()
                    if sid in batch and row.get("status") in ("in_cut", "partial", "not_in_cut"):
                        found[sid] = row
            checkpoint()
            missing = [sid for sid in batch if sid not in found]
            if missing and retry_missing:
                collect(missing, False)

        pending = [sid for sid in ids if sid not in found]
        for offset in range(0, len(pending), BATCH_SIZE):
            collect(pending[offset:offset + BATCH_SIZE])
        if not found:
            raise last_error or ai.AiUnreadable("Claude returned no matching scenes.")
        scenes = tidy(list(found.values()), scripts, duration)
        if len(found) < len(ids):
            state["error"] = f"{len(ids) - len(found)} scenes could not be mapped and are marked Unsure."
        state.update(status="ready", scenes=scenes)
    except ai.AiError as err:
        state.update(status="failed", error=str(err))
    except Exception:  # noqa: BLE001
        state.update(status="failed", error="The script map stopped unexpectedly.")
    write_state(version_id, state)


__all__ = ["run", "read_state", "write_state", "tidy", "build_context", "_fmt"]
