"""Uploads and processing seen from every open window (fork).

An upload's progress is only known to the browser sending it. That browser
reports it here every few seconds; every other window (web or the Mac app,
anyone in the project) asks for the project's uploads and shows the percent,
who's sending it, and the processing percent once it's up.

POST /upload/{version_id}/progress            the sending window's progress
GET  /projects/{project_id}/uploads/active    what's uploading or processing now
"""
from __future__ import annotations

import json
import time
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion, ProcessingStatus
from ..models.user import User
from ..services.permissions import accessible_asset_clause, require_asset_access, require_project_visible

router = APIRouter(tags=["upload-activity"])

#: How long a progress report is kept (fork: six hours, so a sender that went
#: quiet still shows when it was last heard from, and how far it had got).
KEEP = 6 * 3600
#: No report for this long: the sending window has stopped (closed, asleep).
STALLED_AFTER = 45


def _redis():
    from ..services.redis_service import get_redis

    return get_redis()


def upload_key(version_id) -> str:
    return f"upprog:{version_id}"


def processing_key(version_id) -> str:
    return f"tcprog:{version_id}"


def record_processing(version_id, percent: int, stage: Optional[str] = None) -> None:
    """The transcode's percent, for windows that open after its events went out."""
    try:
        _redis().set(processing_key(version_id), json.dumps({"percent": int(percent), "stage": stage, "at": time.time()}),
                     ex=3600)
    except Exception:  # noqa: BLE001 - progress is a nicety
        pass


#: Reports keep arriving but no byte has moved for this long: the sender is
#: there and the transfer isn't moving (fork).
NOT_MOVING_AFTER = 60

#: What the sending window says it is doing (fork).
SENDER_STATES = {"sending", "waiting", "finalizing", "retrying"}


class Progress(BaseModel):
    percent: float = Field(ge=0, le=100)
    #: Bytes a second, as the sending window measures it.
    speed: Optional[float] = Field(default=None, ge=0)
    bytes_total: Optional[int] = Field(default=None, ge=0)
    # Fork, all optional (older windows send none of them):
    #: Bytes the storage has taken so far.
    bytes_sent: Optional[int] = Field(default=None, ge=0)
    #: sending | waiting (for its turn) | finalizing | retrying (stopped by the network, trying again).
    state: Optional[str] = Field(default=None, max_length=16)
    #: Seconds since the last byte moved, by the sender's own clock (so no clock skew).
    quiet_s: Optional[float] = Field(default=None, ge=0)
    #: The sender's computer is going to sleep now (the Mac app said so).
    asleep: Optional[bool] = None


@router.post("/upload/{version_id}/progress", status_code=204)
def report_progress(version_id: uuid.UUID, body: Progress, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    v = db.query(AssetVersion).filter(AssetVersion.id == version_id, AssetVersion.deleted_at.is_(None)).first()
    if v is None:
        raise HTTPException(status_code=404, detail="Version not found")
    asset = db.query(Asset).filter(Asset.id == v.asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    require_asset_access(db, asset, current_user)
    now = time.time()
    try:
        _redis().set(upload_key(version_id), json.dumps({
            "percent": round(float(body.percent), 1), "speed": body.speed, "bytes_total": body.bytes_total,
            "by": str(current_user.id), "by_name": current_user.name or current_user.email, "at": now,
            "bytes_sent": body.bytes_sent,
            "state": body.state if body.state in SENDER_STATES else None,
            "progress_at": now - float(body.quiet_s) if body.quiet_s is not None else None,
            "asleep": bool(body.asleep),
        }), ex=KEEP)
    except Exception:  # noqa: BLE001
        pass
    return None


def sender_status(u: dict, now: float) -> dict:
    """What the sender's last report says, and what can be concluded from
    when it was made (fork). Only what the evidence shows:

    - ``sender_asleep``: its last report said its computer was going to sleep,
      and nothing has been heard since;
    - ``no_reports``: nothing heard for a while, cause unknown (closed,
      asleep without saying, or unreachable);
    - ``not_moving``: reports keep coming but no byte has moved for a minute;
    - otherwise the sender's own state (sending, waiting, finalizing,
      retrying).

    Also bytes sent, the last time a byte moved, and an estimate of the time
    left from the sender's speed.
    """
    at = float(u.get("at") or 0)
    quiet = now - at > STALLED_AFTER
    state = u.get("state")
    progress_at = u.get("progress_at")
    if quiet:
        condition = "sender_asleep" if u.get("asleep") else "no_reports"
    elif state in ("sending", "waiting") and progress_at is not None and now - float(progress_at) > NOT_MOVING_AFTER:
        condition = "not_moving"
    else:
        condition = state or "sending"
    sent, total, speed = u.get("bytes_sent"), u.get("bytes_total"), u.get("speed")
    eta = None
    if condition == "sending" and sent is not None and total and speed and speed > 0:
        eta = max(0, round((total - sent) / speed))
    return {
        "state": state, "condition": condition, "bytes_sent": sent, "eta_s": eta,
        "last_progress_at": progress_at, "asleep": bool(u.get("asleep")),
    }


@router.get("/projects/{project_id}/uploads/active")
def active_uploads(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_visible(db, project_id, current_user)
    rows = (
        db.query(AssetVersion, Asset)
        .join(Asset, Asset.id == AssetVersion.asset_id)
        .filter(
            Asset.project_id == project_id, Asset.deleted_at.is_(None), AssetVersion.deleted_at.is_(None),
            AssetVersion.processing_status.in_([ProcessingStatus.uploading, ProcessingStatus.processing]),
            accessible_asset_clause(current_user),
        )
        .order_by(AssetVersion.created_at.desc())
        .limit(200)
        .all()
    )
    if not rows:
        return []
    try:
        r = _redis()
        up = r.mget([upload_key(v.id) for v, _ in rows])
        tc = r.mget([processing_key(v.id) for v, _ in rows])
    except Exception:  # noqa: BLE001
        up = tc = [None] * len(rows)
    users = {u.id: (u.name or u.email) for u in db.query(User).filter(
        User.id.in_({v.created_by for v, _ in rows if v.created_by})).all()}
    now = time.time()
    out = []
    for (v, a), u_raw, t_raw in zip(rows, up, tc):
        phase = getattr(v.processing_status, "value", v.processing_status)
        u = json.loads(u_raw) if u_raw else None
        t = json.loads(t_raw) if t_raw else None
        item = {
            "asset_id": str(a.id), "version_id": str(v.id), "name": a.name, "folder_id": str(a.folder_id) if a.folder_id else None,
            "version_number": v.version_number, "phase": phase,
            "by": str(v.created_by) if v.created_by else None, "by_name": users.get(v.created_by),
            "percent": None, "speed": None, "bytes_total": None, "stalled": False, "updated_at": None,
        }
        if phase == "uploading":
            if u:
                item.update(percent=u.get("percent"), speed=u.get("speed"), bytes_total=u.get("bytes_total"),
                            updated_at=u.get("at"), stalled=now - float(u.get("at") or 0) > STALLED_AFTER)
                item.update(sender_status(u, now))
            else:
                item["stalled"] = True  # nobody has said it's moving
                item["condition"] = "no_reports"
                item["state"] = None
        elif t:
            item.update(percent=t.get("percent"), stage=t.get("stage"), updated_at=t.get("at"))
        out.append(item)
    return out
