"""Several writers in one screenplay (fork): changes travel as element
operations, and the server applies them to whatever the script is now.

Each element has an id. A writer's changes since the version they last had
become ops: "upsert" (a new or changed element, placed after another one;
`move` when an existing one changed place) and "delete". Applying them to
the current script merges everyone's work line by line: different lines
never conflict, and on the same line the latest save wins. "meta" carries
the title page and script settings.
"""
from __future__ import annotations

from typing import Any

META_KEYS = ("title_page", "revision", "locked")


def apply_ops(doc: dict, ops: list[dict]) -> dict:
    els: list[dict] = [dict(e) for e in (doc.get("elements") or [])]
    out = {k: v for k, v in doc.items() if k != "elements"}

    def index_of(eid: Any) -> int:
        for i, e in enumerate(els):
            if e.get("id") == eid:
                return i
        return -1

    for op in ops:
        kind = op.get("op")
        if kind == "delete":
            i = index_of(op.get("id"))
            if i >= 0:
                els.pop(i)
        elif kind == "upsert":
            el = op.get("el")
            if not isinstance(el, dict) or not el.get("id"):
                continue
            i = index_of(el["id"])
            if i >= 0 and not op.get("move"):
                els[i] = dict(el)
                continue
            if i >= 0:
                els.pop(i)
            after = op.get("after")
            if after is None:
                els.insert(0, dict(el))
            else:
                j = index_of(after)
                # The line it followed is gone: it goes where that line was
                # (the end if nothing better is known).
                els.insert(j + 1 if j >= 0 else len(els), dict(el))
        elif kind == "meta":
            for k in META_KEYS:
                if k in op:
                    out[k] = op[k]
    if not els:
        els = [{"id": "s0", "type": "scene", "text": ""}]
    out["elements"] = els
    return out
