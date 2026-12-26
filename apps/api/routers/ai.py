"""AI helpers (fork): status, and Smart cleanup of a transcript.

GET  /ai/status
POST /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   start
GET  /assets/{asset_id}/versions/{version_id}/transcript/smart-cleanup   progress / result
POST /assets/{asset_id}/versions/{version_id}/transcript/script-map   start, or go on with one that stopped
GET  /assets/{asset_id}/versions/{version_id}/transcript/script-map   progress / result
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


#: More than anyone needs; every one is read in full.
MAX_MAP_SCRIPTS = 6


class ScriptMapRequest(BaseModel):
    script_asset_ids: list[uuid.UUID] = []
    #: What each of them is, in the same order; one is the original. Left out
    #: (an older page), it's worked out.
    roles: list[Literal["original", "additional", "pickups", "reshoots", "revision"]] = []
    #: Ask about every scene again, not only those without an answer.
    fresh: bool = False


def _map_scripts(db: Session, asset: Asset, ids: list[uuid.UUID]) -> list[dict]:
    """The scripts with every scene in full: dialogue late in a long scene is
    as good a sign as any."""
    from ..services.project_scripts import load_script
    scripts = []
    for sid in ids:
        name, pages = load_script(db, asset.project_id, sid, _script_pages)
        scenes = parse_scenes(pages, max_chars=100_000)
        if not scenes:
            raise HTTPException(status_code=422, detail=f"No scene headings (INT./EXT.) found in {name}")
        scripts.append({"id": str(sid), "name": name, "scenes": scenes})
    return scripts


def _transcript_scripts(transcript) -> list[uuid.UUID]:
    return [uuid.UUID(str(x)) for x in (transcript.script_asset_ids or [])] or (
        [transcript.script_asset_id] if transcript.script_asset_id else [])


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/script-map", status_code=202)
def start_script_map(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: ScriptMapRequest,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Where each scene of the chosen scripts is in this cut (fork). Goes on
    with a map that stopped; a finished one is given as it is, unless `fresh`."""
    if not ai.enabled():
        raise HTTPException(status_code=503, detail="AI isn't set up on this server yet.")
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, current_user, ProjectRole.editor)
    transcript = _ready_transcript(db, version)
    current = script_map.read_state(version.id)
    if current and current.get("status") == "running":
        return current
    ids = list(body.script_asset_ids) or _transcript_scripts(transcript)
    if not ids:
        raise HTTPException(status_code=422, detail="Pick the scripts to map")
    if len(ids) > MAX_MAP_SCRIPTS or len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail=f"Choose up to {MAX_MAP_SCRIPTS} distinct scripts.")
    if body.roles and (len(body.roles) != len(ids) or body.roles.count("original") != 1):
        raise HTTPException(status_code=422, detail="Choose one original screenplay.")
    segments = [dict(s) for s in (transcript.segments or [])]
    if not segments:
        raise HTTPException(status_code=409, detail="This transcript has no lines")
    scripts = _map_scripts(db, asset, ids)
    roles = body.roles or script_map.suggest_roles(scripts)
    scripts = script_map.arrange([{**sc, "role": role} for sc, role in zip(scripts, roles)])

    # One job at a time on a version, whichever server process was asked.
    token = script_map.claim(version.id)
    if token is None:
        return script_map.read_state(version.id) or {"status": "running", "scenes": []}
    try:
        earlier = script_map.read_state(version.id, script_map.fingerprint_of(scripts, segments))
        done = script_map.complete(earlier) and not body.fresh
        if done:
            state = {**earlier, "status": "ready", "error": None, "step": None}
        else:
            state = script_map.start_state(scripts, segments, earlier, fresh=body.fresh)
        script_map.write_state(version.id, state)
    except Exception:
        script_map.release(version.id, token)
        raise
    if done:
        script_map.release(version.id, token)
    else:
        background.add_task(script_map.run, version.id, scripts, segments, state, token)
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
