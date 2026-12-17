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

#: How long a progress report is kept (a window that stops reporting has
#: gone: its upload reads as stalled well before this).
KEEP = 600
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


class Progress(BaseModel):
    percent: float = Field(ge=0, le=100)
    #: Bytes a second, as the sending window measures it.
    speed: Optional[float] = Field(default=None, ge=0)
    bytes_total: Optional[int] = Field(default=None, ge=0)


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
    try:
        _redis().set(upload_key(version_id), json.dumps({
            "percent": round(float(body.percent), 1), "speed": body.speed, "bytes_total": body.bytes_total,
            "by": str(current_user.id), "by_name": current_user.name or current_user.email, "at": time.time(),
        }), ex=KEEP)
    except Exception:  # noqa: BLE001
        pass
    return None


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
            else:
                item["stalled"] = True  # nobody has said it's moving
        elif t:
            item.update(percent=t.get("percent"), stage=t.get("stage"), updated_at=t.get("at"))
        out.append(item)
    return out
