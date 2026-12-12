"""Update FreeFrame from the app (fork).

POST /admin/update   ask the server to update itself to the newest main
GET  /admin/update   whether it can, and how the last update went

The API never touches the host: it writes a small request file into a
folder shared with the NAS. A scheduled task on the NAS
(deploy/nas-update-watch.sh) checks for it every minute or few, runs
./nas-update.sh, and writes status.json and update.log back. Superadmins only.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..models.user import User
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


def status_body(d: str | None) -> dict:
    if d is None:
        return {"available": False, "pending": False, "status": None, "log": []}
    pending = _read_json(os.path.join(d, "request.json"))
    status = _read_json(os.path.join(d, "status.json"))
    log: list[str] = []
    try:
        with open(os.path.join(d, "update.log"), errors="replace") as f:
            log = f.read().splitlines()[-LOG_TAIL:]
    except OSError:
        pass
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
    return {"available": True, "pending": pending, "status": status, "log": log,
            "watcher_seen_at": at, "watcher_recent": recent}


@router.get("/admin/update")
def get_update(current_user: User = Depends(require_admin)):
    return status_body(_dir())


@router.post("/admin/update", status_code=202)
def request_update(current_user: User = Depends(require_admin)):
    d = _dir()
    if d is None:
        raise HTTPException(status_code=409, detail="Updating from here isn't set up on this server yet.")
    status = _read_json(os.path.join(d, "status.json")) or {}
    if status.get("state") == "running":
        raise HTTPException(status_code=409, detail="An update is already running.")
    req = {"branch": "main", "requested_at": datetime.now(timezone.utc).isoformat(),
           "by": current_user.email or current_user.name or str(current_user.id)}
    tmp = os.path.join(d, ".request.json.tmp")
    try:
        with open(tmp, "w") as f:
            json.dump(req, f)
        os.replace(tmp, os.path.join(d, "request.json"))
    except OSError:
        raise HTTPException(status_code=500, detail="Couldn't leave the update request for the NAS (folder not writable).")
    return status_body(d)
