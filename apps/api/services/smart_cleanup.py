"""Smart cleanup of a transcript with Claude (fork).

Claude reads the transcript in chunks, with the script's dialogue and the cut's
music cues alongside, and suggests:
- a speaker for lines it can place (by the script, by context), and
- lines to remove: lyrics or music picked up as words, slates and "action"/
  "cut", crew and director talk, a TV or radio in the background, the
  phrases speech-to-text invents in silence, repeated takes.
Nothing is changed by this: the editor reviews the suggestions and applies
the ones they want. The job runs in the background and keeps its progress and
result in Redis for a day.
"""
from __future__ import annotations

import json
import uuid

from . import ai

CHUNK = 220
#: The fewest lines a chunk is split down to when an answer can't be read (fork).
MIN_CHUNK = 25
STATE_TTL = 60 * 60 * 24

SYSTEM = """You help a film editor clean up a machine transcript of a cut.
You get the script's dialogue (if any), the music playing in the cut, and a
chunk of transcript lines as `index|start-end seconds|current speaker|text`.

For each line that needs it, suggest:
- "speaker": the character speaking, using a name exactly as written in the
  script's cast when there is a script; only when reasonably sure. Use null
  to say "leave as is".
- "remove": true when the line is not dialogue worth keeping: song lyrics or
  music heard as words (especially inside a music cue), slates, "action",
  "cut", "rolling", crew or director talk, a TV/radio/PA in the background,
  phrases speech-to-text invents in silence (e.g. "Thank you for watching",
  "Subtitles by…"), or an exact repeat of the line just before from another
  take. Never remove real dialogue, even if it differs from the script.
- "reason": a few words, e.g. "lyrics of the song playing", "slate",
  "director", "repeat", "invented by speech-to-text", "matches HARRY's line on p. 12".
- "confidence": 0 to 1.

Answer with JSON only: {"lines": [{"i": <index>, "speaker": <name or null>,
"confidence": <0-1>, "remove": <bool>, "reason": <text>}]}. Leave out lines
that need nothing (correct speaker or unknown, and keep)."""


def state_key(version_id) -> str:
    return f"ai:cleanup:{version_id}"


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


def _fmt(sec: float) -> str:
    sec = max(0.0, float(sec))
    return f"{int(sec // 3600):d}:{int(sec // 60 % 60):02d}:{sec % 60:05.2f}"


def build_context(script_blocks: list[dict], music: list[dict]) -> str:
    parts = []
    if script_blocks:
        cast = sorted({b["character"] for b in script_blocks})
        parts.append("CAST: " + ", ".join(cast))
        parts.append("SCRIPT DIALOGUE (p. = page):")
        several = len({b.get("script") for b in script_blocks}) > 1
        parts.extend(
            (f"[{b.get('script')}] " if several else "") + f"p.{b['page']} {b['character']}: {b['text']}"
            for b in script_blocks
        )
    else:
        parts.append("No script was given: suggest speakers only from what the lines say (names used, replies).")
    if music:
        parts.append("MUSIC CUES IN THIS CUT (seconds from the start):")
        parts.extend(f"{_fmt(m['start'])}–{_fmt(m['end'])} {m['title']}" for m in music)
    return "\n".join(parts)


def chunk_prompt(segments: list[dict], lo: int, hi: int) -> str:
    rows = []
    for i in range(lo, hi):
        s = segments[i]
        rows.append(f"{i}|{s.get('start', 0):.1f}-{s.get('end', 0):.1f}|{s.get('speaker') or '-'}|{(s.get('text') or '').strip()}")
    return "TRANSCRIPT LINES:\n" + "\n".join(rows)


def clean_suggestions(raw: list, segments: list[dict], cast: set[str]) -> list[dict]:
    """Keep only well-formed suggestions about real lines that change something."""
    out: dict[int, dict] = {}
    for item in raw or []:
        try:
            i = int(item.get("i"))
        except (TypeError, ValueError, AttributeError):
            continue
        if not 0 <= i < len(segments):
            continue
        seg = segments[i]
        speaker = item.get("speaker")
        speaker = str(speaker).strip()[:80] if speaker else None
        if speaker and cast and speaker not in cast:
            # Match a differently-cased cast name; otherwise drop the guess.
            speaker = next((c for c in cast if c.lower() == speaker.lower()), None)
        if speaker and speaker == seg.get("speaker"):
            speaker = None
        if speaker and seg.get("speaker_manual"):
            speaker = None  # never second-guess a speaker set by hand
        remove = bool(item.get("remove"))
        if not speaker and not remove:
            continue
        try:
            conf = max(0.0, min(1.0, float(item.get("confidence", 0.5))))
        except (TypeError, ValueError):
            conf = 0.5
        out[i] = {
            "i": i,
            "speaker": speaker,
            "remove": remove,
            "reason": str(item.get("reason") or "")[:200],
            "confidence": round(conf, 2),
            "text": (seg.get("text") or "")[:300],
            "start": seg.get("start", 0),
        }
    return [out[k] for k in sorted(out)]


def run(version_id, segments: list[dict], script_blocks: list[dict], music: list[dict]) -> None:
    """The background job. Writes progress and, at the end, the suggestions."""
    total = len(segments)
    cast = {b["character"] for b in script_blocks}
    context = build_context(script_blocks, music)
    suggestions: list[dict] = []
    state = {"status": "running", "progress": 0, "segment_count": total, "suggestions": [], "error": None,
             "job": str(uuid.uuid4())}
    write_state(version_id, state)
    try:
        skipped = 0

        def ask(lo: int, hi: int) -> list[dict]:
            # A busy stretch (many fixes, many speakers) can outrun one
            # answer (fork): ask about half as much at a time, down to a few
            # lines; only then is that stretch left out.
            nonlocal skipped
            try:
                answer = ai.ask_json(SYSTEM, context, chunk_prompt(segments, lo, hi), max_tokens=16000, timeout=420)
                return clean_suggestions(answer.get("lines") or [], segments, cast)
            except ai.AiUnreadable:
                if hi - lo <= MIN_CHUNK:
                    skipped += hi - lo
                    return []
                mid = (lo + hi) // 2
                return ask(lo, mid) + ask(mid, hi)

        for lo in range(0, total, CHUNK):
            hi = min(total, lo + CHUNK)
            suggestions.extend(ask(lo, hi))
            state["progress"] = round(hi / total * 100) if total else 100
            write_state(version_id, state)
        state.update(status="ready", progress=100, suggestions=suggestions,
                     note=f"{skipped} lines couldn't be read and were left as they are." if skipped else None)
    except ai.AiError as err:
        state.update(status="failed", error=str(err))
    except Exception:  # noqa: BLE001
        state.update(status="failed", error="Smart cleanup stopped unexpectedly.")
    write_state(version_id, state)
