"""Private workspace preview endpoint, run with the installed API image."""
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.project import ProjectRole
from apps.api.models.transcript import Transcript
from apps.api.models.user import User
from apps.api.routers.transcripts import _apply_speaker, _asset_and_version, _save
from apps.api.services.permissions import require_project_role

if __package__:
    from . import workspace_cast, workspace_music, workspace_playback
else:
    import workspace_cast, workspace_music, workspace_playback

@asynccontextmanager
async def lifespan(_app):
    workspace_cast.verify_existing()
    yield


app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)
app.include_router(workspace_playback.router)


app.post("/music")(workspace_music.music)
app.post("/cast-frame")(workspace_cast.frame)
app.post("/cast-sources")(workspace_cast.sources)
app.post("/characters")(workspace_cast.update)


class Assignment(BaseModel):
    index: int = Field(ge=0, strict=True)
    speaker: str = Field(min_length=1, max_length=80)


class Review(BaseModel):
    asset: UUID
    version: UUID
    revision: str = Field(min_length=1, max_length=64)
    count: int = Field(gt=0, strict=True)
    assignments: list[Assignment] = Field(min_length=1, max_length=20000)


@app.get("/health")
def health(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    workspace_cast.health()
    return {"ok": True}


@app.post("/approve")
def approve(body: Review, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    asset, version = _asset_and_version(db, body.asset, body.version)
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    # Re-read under the lock. A competing approval must see the winning revision.
    transcript = (db.query(Transcript).filter(Transcript.version_id == version.id)
                  .populate_existing().with_for_update().first())
    if (not transcript or transcript.status.value != "ready" or not transcript.updated_at
            or transcript.updated_at.isoformat() != body.revision
            or len(transcript.segments or []) != body.count):
        raise HTTPException(409, "Review the updated transcript first.")
    rows = list(transcript.segments)
    excluded = {s.strip().casefold() for s in (transcript.memory or {}).get("excluded", [])}
    seen = set()
    for change in body.assignments:
        i, name = change.index, change.speaker.strip()
        if not name or i in seen or i >= len(rows):
            raise HTTPException(422, "Invalid speaker assignment.")
        seen.add(i)
        row = rows[i]
        if (row.get("speaker") or row.get("speaker_manual") or row.get("speaker_confidence") == 1
                or name.casefold() in excluded):
            raise HTTPException(409, "A line or speaker is protected.")
        rows[i] = dict(row)
        _apply_speaker(rows[i], name)
    return _save(db, transcript, rows)
