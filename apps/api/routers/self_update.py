"""Update FreeFrame from the app (fork).

POST /admin/update   ask the server to update itself to the configured update branch
GET  /admin/update   whether it can, and how the last update went

The API never touches the host: it writes a small request file into a
folder shared with the NAS. A scheduled task on the NAS
(deploy/nas-update-watch.sh) checks for it every minute or few, runs
./nas-update.sh, and writes status.json and update.log back. Superadmins only.
"""
from __future__ import annotations

import json
import math
import os
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..middleware.auth import get_current_user
from ..models.user import User
from ..services import fork_version
from .users import require_admin

router = APIRouter(tags=["self-update"])

LOG_TAIL = 60


def _dir() -> str | None:
    d = (settings.update_request_dir or "").strip()
    return d if d and os.path.isdir(d) else None


def _read_json(path: str) -> dict | None:
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


#: nas-update.sh's steps ("==> ..." in the log), and roughly how much of
#: an update each takes. The rebuild is most of it.
STEPS = [("Fetching", "Getting the new version", 4), ("Checking out", "Switching to it", 2),
         ("Making the source", "Preparing files", 2), ("Rebuilding", "Rebuilding", 72),
         ("Restarting", "Restarting FreeFrame", 15), ("Status", "Checking it's up", 3), ("Done", "Done", 2)]


def progress(lines: list[str], state: str | None, expect_lines: int | None) -> dict | None:
    """How far a running update has got: the step it's on and a fraction.
    Within a step, it moves with the log against the last update's length
    (when known), so the bar keeps moving through a long rebuild."""
    if state is None:
        return None
    if state == "stalled":
        return {"fraction": None, "step": None, "label": "Stopped responding"}
    if state in ("done", "failed"):
        return {"fraction": 1.0 if state == "done" else None, "step": None, "label": "Done" if state == "done" else "Stopped"}
    total = sum(w for _p, _l, w in STEPS)
    at, at_line = -1, 0
    for n, line in enumerate(lines):
        if line.startswith("==> "):
            for i, (prefix, _l, _w) in enumerate(STEPS):
                if line[4:].startswith(prefix) and i > at:
                    at, at_line = i, n
    if at < 0:
        return {"fraction": 0.01, "step": 0, "steps": len(STEPS) - 1, "label": "Starting"}
    before = sum(w for _p, _l, w in STEPS[:at])
    lo, hi = before / total, (before + STEPS[at][2]) / total
    # With nothing to compare against, creep through the step as its log
    # grows (a rebuild writes a few hundred lines), never reaching its end.
    frac = lo + (hi - lo) * 0.9 * (1 - math.exp(-(len(lines) - at_line) / 250))
    if expect_lines:
        # Against the last good update's log: keeps moving through a long
        # rebuild, but never leaves the step it's on.
        frac = min(max(len(lines) / expect_lines, lo), lo + (hi - lo) * 0.95)
    return {"fraction": round(min(0.99, max(0.01, frac)), 3), "step": min(at + 1, len(STEPS) - 1),
            "steps": len(STEPS) - 1, "label": STEPS[at][1]}


#: A running update whose log hasn't moved in this long has stopped (the
#: NAS task was killed or the NAS restarted): say so and allow another.
STALL_S = 30 * 60


def _stalled(d: str, status: dict | None) -> bool:
    if not status or status.get("state") != "running":
        return False
    try:
        quiet = datetime.now(timezone.utc).timestamp() - os.path.getmtime(os.path.join(d, "update.log"))
    except OSError:
        return False
    return quiet > STALL_S


def status_body(d: str | None) -> dict:
    if d is None:
        return {"available": False, "pending": False, "status": None, "log": []}
    pending = _read_json(os.path.join(d, "request.json"))
    status = _read_json(os.path.join(d, "status.json"))
    log: list[str] = []
    try:
        with open(os.path.join(d, "update.log"), errors="replace") as f:
            full = f.read().splitlines()
        log = full[-LOG_TAIL:]
    except OSError:
        full = []
    # The NAS task says when it last looked, so the page can tell whether
    # it is set up and running.
    seen = _read_json(os.path.join(d, "heartbeat.json"))
    at = (seen or {}).get("at")
    recent = False
    if at:
        try:
            recent = (datetime.now(timezone.utc) - datetime.fromisoformat(at.replace("Z", "+00:00"))).total_seconds() < 15 * 60
        except ValueError:
            recent = False
    if _stalled(d, status):
        status = {**status, "state": "stalled"}
    st = status or {}
    expect = st.get("expect_lines")
    return {"available": True, "pending": pending, "status": status, "log": log,
            "progress": progress(full, st.get("state"), int(expect) if isinstance(expect, int) and expect > 0 else None),
            "watcher_seen_at": at, "watcher_recent": recent}


@router.get("/version")
def get_version(current_user: User = Depends(get_current_user)):
    """The version this server runs (fork): the commit nas-update.sh last
    deployed. Null fields when it hasn't said yet."""
    return {"version": fork_version.running()}


@router.get("/admin/update/check")
def check_update(refresh: bool = False, current_user: User = Depends(require_admin)):
    """Whether GitHub's update branch has anything newer than what runs here,
    and what (newest first)."""
    return fork_version.check(refresh=refresh)


@router.get("/admin/update/upstream")
def check_upstream(refresh: bool = False, current_user: User = Depends(require_admin)):
    """How far this fork is behind the project it came from (fork)."""
    from ..services import fork_version
    return fork_version.upstream(refresh)


@router.get("/admin/update")
def get_update(current_user: User = Depends(require_admin)):
    return status_body(_dir())


@router.post("/admin/update", status_code=202)
def request_update(current_user: User = Depends(require_admin)):
    d = _dir()
    if d is None:
        raise HTTPException(status_code=409, detail="Updating from here isn't set up on this server yet.")
    status = _read_json(os.path.join(d, "status.json")) or {}
    if status.get("state") == "running" and not _stalled(d, status):
        raise HTTPException(status_code=409, detail="An update is already running.")
    branch = settings.update_branch or "main"
    if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/-]*", branch)
            or ".." in branch or "//" in branch or branch.endswith(("/", "."))
            or branch == "codex/preview-workspace"):
        raise HTTPException(status_code=409, detail="Check the server's update branch.")
    req = {"branch": branch, "requested_at": datetime.now(timezone.utc).isoformat(),
           "by": current_user.email or current_user.name or str(current_user.id)}
    tmp = os.path.join(d, ".request.json.tmp")
    try:
        with open(tmp, "w") as f:
            json.dump(req, f)
        os.replace(tmp, os.path.join(d, "request.json"))
    except OSError:
        raise HTTPException(status_code=500, detail="Couldn't leave the update request for the NAS (folder not writable).")
    return status_body(d)
