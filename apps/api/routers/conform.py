"""Conform check (fork): does the online match the locked cut?

GET    /assets/{id}/conform            checks run against this cut, newest first
POST   /assets/{id}/conform/list       the online's AAF, compared clip by clip
POST   /assets/{id}/conform/picture    a render, compared frame by frame (queued)
DELETE /conform/{cid}
"""
from __future__ import annotations

import os
import tempfile
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion, ProcessingStatus
from ..models.conform import ConformCheck
from ..models.editorial import EditImport
from ..models.project import ProjectRole
from ..models.user import User
from ..services import aaf_import, conform
from ..services.permissions import require_asset_access, require_project_role
from ..services.versions import current_version

router = APIRouter(tags=["conform"])

MAX_AAF_BYTES = 200 * 1024 * 1024


def _asset(db: Session, asset_id: uuid.UUID, user: User, editor: bool = False) -> Asset:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    if editor:
        require_project_role(db, asset.project_id, user, ProjectRole.editor)
    else:
        require_asset_access(db, asset, user)
    return asset


def _row(c: ConformCheck) -> dict:
    return {
        "id": str(c.id), "kind": c.kind, "label": c.label, "status": c.status, "progress": c.progress,
        "error": c.error, "result": c.result or {},
        "version_id": str(c.version_id) if c.version_id else None,
        "other_asset_id": str(c.other_asset_id) if c.other_asset_id else None,
        "other_version_id": str(c.other_version_id) if c.other_version_id else None,
        "created_at": c.created_at.isoformat() if c.created_at else None,
    }


@router.get("/assets/{asset_id}/conform")
def list_checks(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user)
    rows = (db.query(ConformCheck).filter(ConformCheck.asset_id == asset.id)
            .order_by(ConformCheck.created_at.desc()).limit(30).all())
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    return {
        "checks": [_row(c) for c in rows],
        "import": None if imp is None else {
            "file_name": imp.file_name, "fps": imp.fps, "start_frame": imp.start_frame,
            "picture": len(imp.picture or []), "frame_offset": imp.frame_offset,
        },
    }


@router.post("/assets/{asset_id}/conform/list", status_code=201)
async def check_list(
    asset_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The online's AAF against this cut's own import."""
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None or not imp.picture:
        raise HTTPException(status_code=409, detail="Import the cut's AAF with its picture tracks first")
    fd, path = tempfile.mkstemp(suffix=".aaf")
    try:
        size = 0
        with os.fdopen(fd, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_AAF_BYTES:
                    raise HTTPException(status_code=413, detail="That AAF is too large (200 MB at most). Export it without media.")
                out.write(chunk)
        try:
            data = aaf_import.read_aaf(path)
        except aaf_import.AafError as err:
            raise HTTPException(status_code=422, detail=str(err))
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    if not data.picture:
        raise HTTPException(status_code=422, detail="That AAF has no picture tracks. Export it with video tracks included.")
    notes = []
    shift = int(imp.start_frame or 0) - int(data.start_frame or 0)
    if shift:
        notes.append(f"The online starts at {aaf_import.timecode(int(data.start_frame or 0), int(data.fps or imp.fps or 24))}; "
                     f"lined up with the cut's {aaf_import.timecode(int(imp.start_frame or 0), int(imp.fps or 24))}.")
    if int(data.fps or 0) and int(data.fps) != int(imp.fps or 0):
        notes.append(f"The online is {data.fps} fps and the cut {imp.fps} fps.")
    issues = conform.compare_lists(imp.picture, data.picture, float(imp.fps or 24), shift=shift)
    ver = current_version(db, asset.id)
    c = ConformCheck(project_id=asset.project_id, asset_id=asset.id, version_id=ver.id if ver else None, kind="list",
                     label=(file.filename or "online.aaf")[:500], status="done", progress=1.0, created_by=current_user.id,
                     result={"issues": issues, "checked": len(conform.visible(imp.picture)), "notes": notes,
                             "fps": imp.fps, "start_frame": imp.start_frame, "frame_offset": imp.frame_offset or 0,
                             "sequence": data.sequence_name})
    db.add(c)
    db.commit()
    db.refresh(c)
    return _row(c)


class PictureCheck(BaseModel):
    #: The cut's version to check against (default: its current one).
    version_id: Optional[uuid.UUID] = None
    other_asset_id: uuid.UUID
    other_version_id: Optional[uuid.UUID] = None
    #: Frames the render runs late (+) or early (−) against the cut.
    offset_frames: int = Field(default=0, ge=-100_000, le=100_000)


@router.post("/assets/{asset_id}/conform/picture", status_code=201)
def check_picture(asset_id: uuid.UUID, body: PictureCheck, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user, editor=True)
    other = _asset(db, body.other_asset_id, current_user)
    if other.project_id != asset.project_id:
        raise HTTPException(status_code=422, detail="Pick a render in this project")
    ready = (AssetVersion.processing_status == ProcessingStatus.ready,)
    if body.version_id:
        ver = db.query(AssetVersion).filter(AssetVersion.id == body.version_id, AssetVersion.asset_id == asset.id,
                                            AssetVersion.deleted_at.is_(None)).first()
    else:
        ver = current_version(db, asset.id, *ready)
    if body.other_version_id:
        over = db.query(AssetVersion).filter(AssetVersion.id == body.other_version_id, AssetVersion.asset_id == other.id,
                                             AssetVersion.deleted_at.is_(None)).first()
    else:
        over = current_version(db, other.id, *ready)
    if ver is None or over is None:
        raise HTTPException(status_code=409, detail="Both videos need to have finished processing")
    if ver.id == over.id:
        raise HTTPException(status_code=422, detail="Pick a different video to check against the cut")
    label = f"{other.name} v{over.version_number}"
    c = ConformCheck(project_id=asset.project_id, asset_id=asset.id, version_id=ver.id, kind="picture", label=label[:500],
                     other_asset_id=other.id, other_version_id=over.id, status="queued", created_by=current_user.id,
                     result={"offset_frames": body.offset_frames})
    db.add(c)
    db.commit()
    db.refresh(c)
    from ..tasks.conform_tasks import picture_check
    picture_check.delay(str(c.id), body.offset_frames)
    return _row(c)


@router.delete("/conform/{cid}", status_code=204)
def delete_check(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    c = db.query(ConformCheck).filter(ConformCheck.id == cid).first()
    if c is None:
        raise HTTPException(status_code=404, detail="Not found")
    _asset(db, c.asset_id, current_user, editor=True)
    db.delete(c)
    db.commit()
