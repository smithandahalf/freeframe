"""AI helpers (fork): status, and Smart cleanup of a transcript.

GET  /ai/status
POST /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   start
GET  /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   progress / result
"""
import uuid
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.editorial import EditImport, MusicCue, MusicSource
from ..models.project import ProjectRole
from ..models.user import User
from ..services import ai, script_map, smart_cleanup
from ..services.permissions import require_asset_access, require_project_role
from .transcripts import _asset_and_version, _ready_transcript, _script_pages, script_blocks
from ..services.script_match import parse_scenes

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
    #: Several scripts (fork): the first script and a reshoot script, say.
    script_asset_ids: list[uuid.UUID] = []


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

    ids = list(body.script_asset_ids) or ([body.script_asset_id] if body.script_asset_id else [])
    if not ids:
        ids = [uuid.UUID(str(x)) for x in (transcript.script_asset_ids or [])] or (
            [transcript.script_asset_id] if transcript.script_asset_id else []
        )
    blocks = script_blocks(db, asset, ids) if ids else []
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


class ScriptMapRequest(BaseModel):
    script_asset_ids: list[uuid.UUID] = []
    roles: list[Literal["original", "additional", "pickups", "reshoots", "revision"]] = []


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/script-map", status_code=202)
def start_script_map(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: ScriptMapRequest,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Where each scene of the chosen scripts is in this cut (fork)."""
    if not ai.enabled():
        raise HTTPException(status_code=503, detail="AI isn't set up on this server yet.")
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, current_user, ProjectRole.editor)
    transcript = _ready_transcript(db, version)
    current = script_map.read_state(version.id)
    if current and current.get("status") == "running":
        return current
    ids = list(body.script_asset_ids) or [uuid.UUID(str(x)) for x in (transcript.script_asset_ids or [])] or (
        [transcript.script_asset_id] if transcript.script_asset_id else [])
    if not ids:
        raise HTTPException(status_code=422, detail="Pick the scripts to map")
    if len(ids) > 6 or len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="Choose up to six distinct scripts.")
    roles = body.roles or ["original"] + ["additional"] * (len(ids) - 1)
    if len(roles) != len(ids) or roles[0] != "original" or "original" in roles[1:]:
        raise HTTPException(status_code=422, detail="Choose one original screenplay first.")
    scripts = []
    for sid, role in zip(ids, roles):
        from ..services.project_scripts import load_script
        name, pages = load_script(db, asset.project_id, sid, _script_pages)
        scenes = parse_scenes(pages)
        if not scenes:
            raise HTTPException(status_code=422, detail=f"No scene headings (INT./EXT.) found in {name}")
        scripts.append({"name": name, "scenes": scenes, "id": str(sid), "role": role})
    segments = [dict(s) for s in (transcript.segments or [])]
    state = {"status": "running", "scenes": [], "error": None, "scripts": [s["name"] for s in scripts]}
    state.update(script_ids=list(map(str, ids)), roles=roles, total=sum(len(sc["scenes"]) for sc in scripts))
    script_map.write_state(version.id, state)
    background.add_task(script_map.run, version.id, scripts, segments, current)
    return state


@router.get("/assets/{asset_id}/versions/{version_id}/transcript/script-map")
def get_script_map(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_asset_access(db, asset, current_user)
    return script_map.read_state(version.id) or {"status": "none", "scenes": []}
