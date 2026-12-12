"""A screenplay written in FreeFrame as script text, page by page (fork).

The same plain layout a script PDF's text has (scene headings, character
names in capitals above their lines), so the script tools read it the same
way. Pages are about 55 lines, as screenplay pages are.
"""
from __future__ import annotations

import textwrap

LINES_PER_PAGE = 55
#: Characters per line, by element, in 12 pt Courier on a US Letter page.
WIDTH = {"scene": 61, "action": 61, "shot": 61, "transition": 61, "character": 38,
         "parenthetical": 25, "dialogue": 35}


def element_lines(el: dict) -> list[str]:
    kind = el.get("type") or "action"
    text = (el.get("text") or "").strip()
    if kind in ("scene", "character", "transition", "shot"):
        text = text.upper()
    if kind == "parenthetical" and text and not text.startswith("("):
        text = f"({text})"
    out: list[str] = []
    for para in text.split("\n") or [""]:
        out.extend(textwrap.wrap(para, WIDTH.get(kind, 61)) or [""])
    return out


def _space_before(prev: str | None, kind: str) -> int:
    if prev is None:
        return 0
    if kind in ("parenthetical", "dialogue") and prev in ("character", "parenthetical", "dialogue"):
        return 0
    if kind == "scene":
        return 2 if prev else 0
    return 1


def pages(doc: dict) -> list[str]:
    """Plain text, one string per page."""
    out: list[list[str]] = [[]]
    prev = None
    for el in (doc or {}).get("elements") or []:
        kind = el.get("type") or "action"
        lines = [""] * _space_before(prev, kind) + element_lines(el)
        if len(out[-1]) + len(lines) > LINES_PER_PAGE and out[-1]:
            out.append([])
            lines = element_lines(el)
        out[-1].extend(lines)
        prev = kind
    return ["\n".join(p) for p in out if p] or [""]
