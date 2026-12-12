"""What changed between two cuts (fork), for the VFX and music trackers.

Shots are compared by shot ID and music by its source name, adding up every
place each is cut in: a shot recut in two places counts both.
"""
from __future__ import annotations


def _totals(rows: list[dict], key: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in rows:
        out[r[key]] = out.get(r[key], 0) + max(0, int(r["record_out"]) - int(r["record_in"]))
    return out


def compare(previous: list[dict], current: list[dict], key: str) -> dict:
    """{"items": {name: {"kind": "new"|"longer"|"shorter", "delta": frames}},
        "removed": [{"name", "frames"}], "unchanged": n}"""
    before, now = _totals(previous, key), _totals(current, key)
    items: dict[str, dict] = {}
    unchanged = 0
    for name, frames in now.items():
        if name not in before:
            items[name] = {"kind": "new", "delta": frames}
        elif frames != before[name]:
            d = frames - before[name]
            items[name] = {"kind": "longer" if d > 0 else "shorter", "delta": d}
        else:
            unchanged += 1
    removed = [{"name": n, "frames": f} for n, f in before.items() if n not in now]
    removed.sort(key=lambda r: r["name"])
    return {"items": items, "removed": removed, "unchanged": unchanged}
