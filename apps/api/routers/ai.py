"""AI helpers (fork): status, and Smart cleanup of a transcript.

GET  /ai/status
POST /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   start
GET  /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   progress / result
"""
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.editorial import EditImport, MusicCue, MusicSource
from ..models.project import ProjectRole
from ..models.user import User
from ..services import ai, smart_cleanup
from ..services.permissions import require_asset_access, require_project_role
from ..services.script_match import parse_script
from .transcripts import _asset_and_version, _ready_transcript, _script_pages

router = APIRouter(tags=["ai"])


@router.get("/ai/status")
def ai_status(current_user: User = Depends(get_current_user)):
    return {"enabled": ai.enabled(), "model": ai.settings.ai_model, "month": ai.month_usage()}


def _music_windows(db: Session, asset: Asset) -> list[dict]:
    """The cut's music cues in seconds from the start of the video."""
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        return []
    fps = imp.fps or 24
    cues = db.query(MusicCue).filter(MusicCue.asset_id == asset.id, MusicCue.hidden.is_(False)).all()
    titles = {
        r.source_name: (r.title or r.source_name)
        for r in db.query(MusicSource).filter(
            MusicSource.project_id == asset.project_id,
            MusicSource.source_name.in_([c.source_name for c in cues] or [""]),
        ).all()
    }
    return [
        {"start": (c.record_in - imp.start_frame) / fps, "end": (c.record_out - imp.start_frame) / fps,
         "title": titles.get(c.source_name, c.source_name)}
        for c in cues
    ]


class CleanupRequest(BaseModel):
    script_asset_id: uuid.UUID | None = None


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup", status_code=202)
def start_cleanup(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: CleanupRequest,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not ai.enabled():
        raise HTTPException(status_code=503, detail="AI isn't set up on this server yet.")
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, current_user, ProjectRole.editor)
    transcript = _ready_transcript(db, version)
    current = smart_cleanup.read_state(version.id)
    if current and current.get("status") == "running":
        return current

    script_id = body.script_asset_id or transcript.script_asset_id
    blocks: list[dict] = []
    if script_id:
        script = db.query(Asset).filter(Asset.id == script_id, Asset.deleted_at.is_(None)).first()
        if script is None or script.project_id != asset.project_id:
            raise HTTPException(status_code=404, detail="Script not found in this project")
        blocks = parse_script(_script_pages(db, script))
    segments = [dict(s) for s in (transcript.segments or [])]
    if not segments:
        raise HTTPException(status_code=409, detail="This transcript has no lines")
    music = _music_windows(db, asset)

    state = {"status": "running", "progress": 0, "segment_count": len(segments), "suggestions": [], "error": None}
    smart_cleanup.write_state(version.id, state)
    background.add_task(smart_cleanup.run, version.id, segments, blocks, music)
    return state


@router.get("/assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup")
def cleanup_state(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_asset_access(db, asset, current_user)
    return smart_cleanup.read_state(version.id) or {"status": "none", "progress": 0, "suggestions": []}
