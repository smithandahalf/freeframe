"""Script map (fork): where each scene of one or more scripts is in a cut.

For a first script plus reshoot, pickup or revision scripts whose scenes aren't
numbered, Claude reads every scene (heading, characters, dialogue) and the
cut's transcript (which follows the cut's order) and says, for each scene:
whether it's in this cut, where (seconds), and how a later script's scene
relates to an earlier one (it replaces it, adds to it, or is new).

A feature's answers don't fit in one reply, so the scenes are asked about some
forty at a time. Every batch is given all the scripts and the whole transcript,
so a pickup is still judged against the scene it replaces; they're sent the same
way each time and cached, so after the first batch they cost a twentieth or so.

What has been answered is kept as it comes (Redis, by what it was answered
from). A batch that's cut off or unreadable keeps the scenes that did arrive and
asks again for the rest, fewer at a time; scenes Claude leaves out are asked for
again; and a job that stopped, for whatever reason, goes on with what's missing.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import secrets
import threading
import time
from collections import deque

from . import ai
from .smart_cleanup import _fmt

logger = logging.getLogger(__name__)

STATE_TTL = 60 * 60 * 24 * 90

#: Scenes asked about at once. An answer is about 100 tokens a scene.
BATCH = 40
MAX_TOKENS = 16000
#: Times scenes that Claude left out are asked for again.
MISSED_ROUNDS = 2
#: Seconds before each new try when Claude is busy, unless it says how long.
BUSY_WAITS = (5, 20, 60)
#: A running job renews its lock; one that stopped loses it this many seconds on.
LOCK_SECONDS = 90
BEAT_SECONDS = 20

#: What a script is. One is the original; the others came after it.
ROLES = ("original", "additional", "pickups", "reshoots", "revision")
_ROLE_SAYS = {
    "original": "THE ORIGINAL SCREENPLAY",
    "additional": "ADDITIONAL SCENES (reshoots or additions made after the original)",
    "pickups": "PICKUPS (short additions and fixes to scenes of the original, shot later)",
    "reshoots": "RESHOOTS (scenes shot again or added after the original)",
    "revision": "A REVISION of the original (a later draft; its scenes supersede the original's)",
}
_PICKUPS = re.compile(r"\bpick ?ups\b|\bpick ?up (?:scenes?|pages?|shots?|\d)", re.I)
_RESHOOTS = re.compile(r"\bre ?shoots?\b|\badditional (?:scenes|photography)\b|\badd'?l\b|\badded scenes\b", re.I)

SYSTEM = """You map screenplay scenes onto a film cut for its editor.
You get one or more scripts as scenes with ids, and the cut's transcript in play
order as `seconds|speaker|text`. Script A is the original screenplay. The others
came later, and each says what it is: pickups, reshoots, additional scenes, or a
revision. Their
scenes are often unnumbered and out of order.

You are asked about some of the scenes at a time. Use all the scripts and the
whole transcript to judge them, and answer for the ids asked for, every one of
them, once, in that order, and no others.

For each scene decide:
- "status": "in_cut" (clearly plays), "partial" (some of it plays), or
  "not_in_cut" (no sign of it).
- "start"/"end": seconds where it plays in the cut (null if not in the cut).
- "relation" (later scripts only; "original" for script A):
  "replaces" an earlier scene (a revision's version of a scene does),
  "adds_to" an earlier scene, or "new".
- "other": the id of the earlier script's scene it replaces or adds to, else null.
- "confidence": 0 to 1; "note": the reason in under 20 words (lines that match,
  what changed), e.g. "matches 'Where were you last night?'; reshoot replaces
  the diner version".
Judge by dialogue and characters, not headings alone: locations change in
reshoots. Say so when unsure rather than guess.

Answer with JSON only: {"scenes": [{"id", "status", "start", "end",
"relation", "other", "confidence", "note"}]}."""


# ── what's kept ──────────────────────────────────────────────────────────────
#
# The latest map is one flat state under state_key(version), as it always was, so
# an older server or page can still read it. The same is kept under its
# fingerprint, so choosing other scripts and coming back costs nothing.

INTERRUPTED = "Mapping was interrupted. Retry to continue."


def state_key(version_id, fingerprint: str | None = None) -> str:
    return f"ai:scriptmap:{version_id}" + (f":{fingerprint}" if fingerprint else "")


def lock_key(version_id) -> str:
    return f"ai:scriptmap:lock:{version_id}"


def _redis():
    from .redis_service import get_redis
    return get_redis()


def read_state(version_id, fingerprint: str | None = None) -> dict | None:
    """The version's latest map, or the one made from `fingerprint`'s inputs. One
    that was running and isn't any more (the server restarted, say) has failed,
    with what it had."""
    try:
        raw = _redis().get(state_key(version_id, fingerprint))
        state = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return None
    if state and state.get("status") == "running" and not running(version_id):
        state.update(status="failed", error=INTERRUPTED, step=None)
    return state


def write_state(version_id, state: dict) -> None:
    state["updated"] = time.time()
    raw = json.dumps(state)
    _redis().set(state_key(version_id), raw, ex=STATE_TTL)
    if state.get("fingerprint"):
        _redis().set(state_key(version_id, state["fingerprint"]), raw, ex=STATE_TTL)


def running(version_id) -> bool:
    """Whether a job is at work on this version. If that can't be told, yes:
    better to wait than to pay twice."""
    try:
        return bool(_redis().get(lock_key(version_id)))
    except Exception:  # noqa: BLE001
        return True


def claim(version_id) -> str | None:
    """The right to run this version's job, or None if one is running."""
    token = secrets.token_hex(8)
    return token if _redis().set(lock_key(version_id), token, nx=True, ex=LOCK_SECONDS) else None


def release(version_id, token: str) -> None:
    try:
        if _redis().get(lock_key(version_id)) == token:
            _redis().delete(lock_key(version_id))
    except Exception:  # noqa: BLE001 - it runs out by itself
        pass


class _Heart:
    """Renews the lock while a job works, which can be minutes in one call.
    `lost` once another job has it."""

    def __init__(self, version_id, token: str):
        self.version_id, self.token, self.lost = version_id, token, False
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._beat, name="script-map", daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_exc):
        self._stop.set()
        self._thread.join(timeout=5)

    def _beat(self):
        while not self._stop.wait(BEAT_SECONDS):
            try:
                holder = _redis().get(lock_key(self.version_id))
                if holder not in (None, self.token):
                    self.lost = True
                    return
                _redis().set(lock_key(self.version_id), self.token, ex=LOCK_SECONDS)
            except Exception:  # noqa: BLE001 - the next beat tries again
                pass


# ── which script is which ────────────────────────────────────────────────────

def suggest_roles(scripts: list[dict]) -> list[str]:
    """What each script probably is, for a page that doesn't say: by its name,
    else its length. The original is the longest of those whose names don't make
    them something else."""
    says = []
    for sc in scripts:
        name = re.sub(r"[_\-.]+", " ", sc["name"])
        says.append("pickups" if _PICKUPS.search(name) else "reshoots" if _RESHOOTS.search(name) else None)
    among = [i for i, r in enumerate(says) if r is None] or list(range(len(scripts)))
    first = max(among, key=lambda i: len(scripts[i]["scenes"]), default=None)
    return ["original" if i == first else r or "additional" for i, r in enumerate(says)]


def arrange(scripts: list[dict]) -> list[dict]:
    """The original first, so its scenes are always A1, A2, …; the others as
    they were picked."""
    return sorted(scripts, key=lambda sc: sc.get("role", "original") != "original")


# ── what's asked ─────────────────────────────────────────────────────────────

def scene_id(script_index: int, n: int) -> str:
    return f"{chr(ord('A') + script_index)}{n}"


def role_of(script: dict, index: int) -> str:
    return script.get("role") or ("original" if index == 0 else "additional")


def build_context(scripts: list[dict]) -> str:
    """scripts: [{"name", "role", "scenes": [parse_scenes rows]}], the original first."""
    parts = []
    for si, sc in enumerate(scripts):
        parts.append(f"=== SCRIPT {chr(ord('A') + si)}, {_ROLE_SAYS[role_of(sc, si)]}: {sc['name']} ===")
        for s in sc["scenes"]:
            chars = ", ".join(s["characters"])
            parts.append(f"[{scene_id(si, s['n'])}] p.{s['page']} {s['heading']} | {chars}\n{s['text']}")
    return "\n".join(parts)


def transcript_prompt(segments: list[dict]) -> str:
    rows = [f"{s.get('start', 0):.0f}|{s.get('speaker') or '-'}|{(s.get('text') or '').strip()}" for s in segments]
    return "CUT TRANSCRIPT:\n" + "\n".join(rows)


def context_of(scripts: list[dict], segments: list[dict]) -> str:
    """Sent the same with every batch, and cached."""
    return build_context(scripts) + "\n\n" + transcript_prompt(segments)


def batch_prompt(ids: list[str]) -> str:
    return "Map only these scene ids in order:\n" + json.dumps(ids)


def fingerprint_of(scripts: list[dict], segments: list[dict]) -> str:
    """The same for the same scripts, roles, transcript, model and question, so
    answers are only ever carried on with when they still hold."""
    h = hashlib.sha256()
    for part in (SYSTEM, ai.settings.ai_model, *(str(sc.get("id") or "") for sc in scripts),
                 context_of(scripts, segments)):
        h.update(part.encode("utf-8", "replace") + b"\0")
    return h.hexdigest()


def batches(ids: list[str], size: int = BATCH) -> list[list[str]]:
    """In order, about `size` each and much the same length: 41 isn't 40 and 1."""
    if not ids:
        return []
    count = max(1, math.ceil((len(ids) - size // 4) / size))
    step, extra = divmod(len(ids), count)
    out, at = [], 0
    for i in range(count):
        end = at + step + (i < extra)
        out.append(ids[at:end])
        at = end
    return out


# ── what's answered ──────────────────────────────────────────────────────────

STATUSES = ("in_cut", "partial", "not_in_cut")


def read_scenes(text: str) -> list[dict]:
    """The scenes that did arrive whole in an answer that was cut off or is
    broken somewhere."""
    out, at, decoder = [], 0, json.JSONDecoder()
    while (at := text.find("{", at)) >= 0:
        try:
            found, end = decoder.raw_decode(text, at)
        except ValueError:
            at += 1
            continue
        if isinstance(found, dict) and "id" in found:
            out.append(found)
        elif isinstance(found, dict) and isinstance(found.get("scenes"), list):
            out.extend(s for s in found["scenes"] if isinstance(s, dict))
        at = end
    return out


def usable(raw, ids: list[str]) -> dict[str, dict]:
    """Of an answer, the scenes that were asked for and say something."""
    asked, out = set(ids), {}
    for r in raw if isinstance(raw, list) else []:
        if isinstance(r, dict) and r.get("status") in STATUSES:
            sid = str(r.get("id") or "").strip()
            if sid in asked:
                out[sid] = r
    return out


def tidy(raw: list, scripts: list[dict], duration: float) -> list[dict]:
    """Every scene once, in script order, with the model's answer where it
    gave a readable one."""
    given = {}
    for r in raw or []:
        if isinstance(r, dict) and r.get("id"):
            given[str(r["id"]).strip()] = r
    order = {scene_id(si, s["n"]): si for si, sc in enumerate(scripts) for s in sc["scenes"]}
    out = []
    for si, sc in enumerate(scripts):
        for s in sc["scenes"]:
            sid = scene_id(si, s["n"])
            r = given.get(sid, {})
            status = r.get("status") if r.get("status") in STATUSES else "unknown"

            def secs(v):
                try:
                    f = float(v)
                except (TypeError, ValueError):
                    return None
                return max(0.0, min(duration or f, f)) if math.isfinite(f) else None
            start, end = secs(r.get("start")), secs(r.get("end"))
            if status == "not_in_cut":
                start = end = None
            other = str(r["other"]).strip() if r.get("other") else None
            if si == 0:
                relation, other = "original", None
            else:
                relation = r.get("relation") if r.get("relation") in ("replaces", "adds_to", "new") else None
                # Only a scene there is, in a script before this one.
                if relation == "new" or order.get(other, si) >= si:
                    other = None
            try:
                conf = max(0.0, min(1.0, float(r.get("confidence", 0.5))))
            except (TypeError, ValueError):
                conf = 0.5
            out.append({
                "id": sid, "script": sc["name"], "script_index": si, "n": s["n"], "page": s["page"],
                "heading": s["heading"], "characters": s["characters"],
                "status": status, "start": start, "end": end,
                "relation": relation, "other": other,
                "confidence": round(conf, 2) if conf == conf else 0.5, "note": str(r.get("note") or "")[:300],
            })
    return out


# ── the job ──────────────────────────────────────────────────────────────────

def start_state(scripts: list[dict], segments: list[dict], previous: dict | None = None, fresh: bool = False) -> dict:
    """What a job begins with: the answers it has already, if `previous` was made
    from the same inputs. `fresh`: all are asked for again, and the ones there
    are (marked `old`) stay until their new answers come."""
    state = {
        "status": "running", "error": None, "scenes": [],
        "fingerprint": fingerprint_of(scripts, segments),
        "scripts": [sc["name"] for sc in scripts],
        "script_ids": [sc.get("id") for sc in scripts],
        "roles": [role_of(sc, i) for i, sc in enumerate(scripts)],
        "total": sum(len(sc["scenes"]) for sc in scripts), "completed": 0,
        "segment_count": len(segments), "step": None,
    }
    if previous and previous.get("fingerprint") == state["fingerprint"]:
        rows = [r for r in previous.get("scenes") or [] if r.get("status") in STATUSES]
        state["scenes"] = [{**r, "old": True} for r in rows] if fresh else rows
    state["completed"] = _completed(state["scenes"])
    return state


def _completed(rows: list[dict]) -> int:
    return sum(1 for r in rows if r["status"] in STATUSES and not r.get("old"))


def complete(state: dict | None) -> bool:
    return bool(state) and 0 < state.get("total", 0) <= state.get("completed", 0)


class _Stopped(Exception):
    """The server is stopping, or another job took over."""


def _stopping() -> bool:
    from . import event_service
    return bool(getattr(event_service, "_stopping", False))


def _wait(seconds: float, heart: _Heart) -> None:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if heart.lost or _stopping():
            raise _Stopped
        time.sleep(min(1.0, max(0.0, end - time.monotonic())))


def run(version_id, scripts: list[dict], segments: list[dict], previous: dict | None = None, token: str | None = None) -> None:
    """Map the scenes `previous` hasn't got. `token`: the turn already taken
    (`claim`); without it, it's taken here, or nothing is done."""
    token = token or claim(version_id)
    if token is None:
        return
    try:
        with _Heart(version_id, token) as heart:
            state = start_state(scripts, segments, previous)
            job = _Job(version_id, scripts, segments, state, heart)
            try:
                job.work()
                left = state["total"] - _completed(list(job.rows.values()))
                state.update(status="ready", error=f"{left} scene{'' if left == 1 else 's'} could not be mapped and "
                                                   f"{'is' if left == 1 else 'are'} marked Unsure." if left else None)
            except _Stopped:
                if heart.lost:
                    return
                state.update(status="failed", error=INTERRUPTED)
            except ai.AiError as err:
                state.update(status="failed", error=str(err))
            except Exception:  # noqa: BLE001
                logger.exception("Script map stopped")
                state.update(status="failed", error="The script map stopped unexpectedly.")
            state["step"] = None
            job.save()
    finally:
        release(version_id, token)


class _Job:
    def __init__(self, version_id, scripts, segments, state, heart):
        self.version_id, self.scripts, self.state, self.heart = version_id, scripts, state, heart
        self.duration = max((float(s.get("end") or 0) for s in segments), default=0.0)
        self.context = context_of(scripts, segments)
        self.ids = [scene_id(si, s["n"]) for si, sc in enumerate(scripts) for s in sc["scenes"]]
        self.rows = {r["id"]: r for r in state["scenes"]}

    def save(self) -> None:
        """Kept, in spite of a hiccup: what's in it was paid for. Scenes without
        an answer are only in it once there's no more to come."""
        rows = [self.rows[i] for i in self.ids if i in self.rows]
        self.state["completed"] = _completed(rows)
        if self.state["status"] == "ready":
            rows = [self.rows.get(r["id"], r) for r in tidy([], self.scripts, 0)]
        self.state["scenes"] = rows
        for last in (False, False, True):
            try:
                return write_state(self.version_id, self.state)
            except Exception:  # noqa: BLE001
                if last:
                    raise
                time.sleep(2)

    def keep(self, got: dict[str, dict]) -> None:
        for row in tidy(list(got.values()), self.scripts, self.duration) if got else []:
            if row["id"] in got:
                self.rows[row["id"]] = row

    def show(self, ids: list[str], again: bool, waiting: bool = False) -> None:
        self.state["step"] = {"first": ids[0], "last": ids[-1], "count": len(ids), "again": again, "waiting": waiting}
        self.save()

    def work(self) -> None:
        todo = deque(batches([i for i in self.ids if i not in self.rows or self.rows[i].get("old")]))
        # Far more than a job needs; a stop if Claude never answers usefully.
        calls_left = 2 * len(todo) + 20
        missed: list[str] = []
        rounds = busy = 0
        unreadable: ai.AiError | None = None
        while todo or (missed and rounds < MISSED_ROUNDS):
            if not todo:
                rounds += 1
                todo.extend(batches(missed))
                missed = []
            if self.heart.lost or _stopping():
                raise _Stopped
            if calls_left <= 0:
                raise unreadable or ai.AiUnreadable("Claude's answers kept leaving scenes out.")
            ids = todo.popleft()
            self.show(ids, again=rounds > 0)
            calls_left -= 1
            try:
                answer = ai.ask_json(SYSTEM, self.context, batch_prompt(ids), max_tokens=MAX_TOKENS, timeout=420)
                got, whole = usable(answer.get("scenes"), ids), True
            except ai.AiUnreadable as err:
                unreadable = err
                got, whole = usable(read_scenes(err.text), ids), False
            except ai.AiBusy as err:
                if isinstance(err, ai.AiTimeout) and len(ids) > 1:
                    got, whole = {}, False
                elif busy >= len(BUSY_WAITS):
                    raise
                else:
                    todo.appendleft(ids)
                    self.show(ids, again=rounds > 0, waiting=True)
                    _wait(min(120.0, err.retry_after or BUSY_WAITS[busy]), self.heart)
                    busy += 1
                    continue
            busy = 0
            self.keep(got)
            left = [i for i in ids if i not in got]
            if whole or len(ids) == 1:
                missed.extend(left)
            elif left:
                # As many at a time as did fit, or half.
                size = len(got) or math.ceil(len(ids) / 2)
                todo.extendleft(reversed([left[i:i + size] for i in range(0, len(left), size)]))
        if not self.rows:
            raise unreadable or ai.AiUnreadable("Claude returned no matching scenes.")


__all__ = ["run", "read_state", "write_state", "tidy", "build_context", "_fmt"]
