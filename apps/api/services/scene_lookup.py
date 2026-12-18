"""Finding a scene in the scripts from a few words (fork): "Trophy case
scene" finds the scene whose heading, summary or script text has those
words, best first, with a short summary to fill in a scene description."""
from __future__ import annotations

import re

STOP = {"the", "a", "an", "of", "in", "on", "at", "and", "to", "scene", "sc", "int", "ext", "day", "night",
        "with", "where", "when", "is", "it", "by", "for"}


def words(q: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9']+", (q or "").lower()) if len(w) > 1 and w not in STOP]


def number_in(q: str) -> str | None:
    m = re.search(r"(?:^|\bsc(?:ene)?\.?\s*)(\d+[a-z]?)\b", (q or "").strip().lower())
    return m.group(1).upper() if m else None


def excerpt(scene: dict, limit: int = 18) -> str:
    """A short line from the script when nobody has written a summary: its
    first line of action, cut to `limit` words."""
    text = (scene.get("action") or scene.get("text") or "").strip()
    first = re.split(r"(?<=[.!?])\s", text, maxsplit=1)[0]
    ws = first.split()
    return " ".join(ws[:limit]) + ("…" if len(ws) > limit else "")


def score(q: str, scene: dict, summary: str = "") -> float:
    num = number_in(q)
    s = 0.0
    if num and str(scene.get("number") or "").upper() == num:
        s += 10
    heading = (scene.get("heading") or "").lower()
    summ = (summary or "").lower()
    body = ((scene.get("action") or "") + " " + (scene.get("text") or "")).lower()
    for w in words(q):
        pat = re.compile(rf"\b{re.escape(w)}")
        if pat.search(heading):
            s += 3
        if pat.search(summ):
            s += 2
        if pat.search(body):
            s += 1
    return s


def search(q: str, scripts: list[tuple[str, str, list[dict], dict]], limit: int = 6) -> list[dict]:
    """scripts: [(script id, name, scenes, edits by scene key)]. Best first."""
    found = []
    for sid, name, scenes, edits in scripts:
        for sc in scenes:
            summary = ((edits or {}).get(sc["key"]) or {}).get("summary") or ""
            sv = score(q, sc, summary)
            if sv > 0:
                found.append((sv, {
                    "script_id": sid, "script": name, "key": sc["key"], "number": sc.get("number") or "",
                    "heading": sc.get("heading") or "", "page": sc.get("page"),
                    "summary": summary or excerpt(sc), "written": bool(summary),
                }))
    found.sort(key=lambda x: -x[0])
    return [f for _s, f in found[:limit]]
