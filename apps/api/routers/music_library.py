"""My music library (fork): music details you keep once and reuse in every
project's cue sheet: title, composer, publisher, PRO, licence status, notes.

The library is the music in your workspace (`music_sources` of your workspace
project), so it has the same fields as a cue sheet's music. A cue sheet can
fill its empty details from the library, matched by the AAF's source name or
the title, and save what it knows into the library.
"""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.editorial import MusicSource
from ..models.user import User
from ..services.workspace import get_workspace

router = APIRouter(tags=["music-library"])

FIELDS = ("title", "composer", "publisher", "pro", "license_status", "notes")
FILLABLE = ("title", "composer", "publisher", "pro", "license_status")


def _row(m: MusicSource) -> dict:
    return {"id": str(m.id), "source_name": m.source_name, **{f: getattr(m, f) or "" for f in FIELDS},
            "updated_at": m.updated_at.isoformat() if m.updated_at else None}


def _library(db: Session, user: User, create: bool = True):
    ws = get_workspace(db, user, create=create)
    if ws is None and create:
        raise HTTPException(status_code=500, detail="Couldn't open your workspace")
    return ws


@router.get("/me/music-library")
def list_library(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ws = _library(db, current_user, create=False)
    if ws is None:
        return []
    rows = db.query(MusicSource).filter(MusicSource.project_id == ws.id).order_by(func.lower(MusicSource.title)).all()
    return [_row(m) for m in rows]


class Entry(BaseModel):
    source_name: Optional[str] = Field(default=None, max_length=500)
    title: Optional[str] = Field(default=None, max_length=500)
    composer: Optional[str] = Field(default=None, max_length=500)
    publisher: Optional[str] = Field(default=None, max_length=500)
    pro: Optional[str] = Field(default=None, max_length=200)
    license_status: Optional[str] = Field(default=None, max_length=100)
    notes: Optional[str] = Field(default=None, max_length=5000)


@router.post("/me/music-library", status_code=201)
def add_entry(body: Entry, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ws = _library(db, current_user)
    key = (body.source_name or body.title or "").strip()
    if not key:
        raise HTTPException(status_code=422, detail="Give the music a title")
    if db.query(MusicSource).filter(MusicSource.project_id == ws.id, MusicSource.source_name == key).first():
        raise HTTPException(status_code=409, detail="That music is already in your library")
    m = MusicSource(project_id=ws.id, source_name=key[:500])
    for f in FIELDS:
        v = getattr(body, f)
        setattr(m, f, (v or "").strip())
    if not m.title:
        m.title = key
    db.add(m)
    db.commit()
    return _row(m)


def _mine(db: Session, user: User, entry_id: uuid.UUID) -> MusicSource:
    ws = _library(db, user, create=False)
    m = db.query(MusicSource).filter(MusicSource.id == entry_id).first() if ws else None
    if m is None or m.project_id != ws.id:
        raise HTTPException(status_code=404, detail="Not in your library")
    return m


@router.patch("/me/music-library/{entry_id}")
def edit_entry(entry_id: uuid.UUID, body: Entry, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m = _mine(db, current_user, entry_id)
    for f in FIELDS:
        v = getattr(body, f)
        if v is not None:
            setattr(m, f, v.strip())
    db.commit()
    return _row(m)


@router.delete("/me/music-library/{entry_id}", status_code=204)
def delete_entry(entry_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    db.delete(_mine(db, current_user, entry_id))
    db.commit()


def match(library: list[MusicSource], src: MusicSource) -> Optional[MusicSource]:
    """The library's entry for a project's music: the same source name, else
    the same title (case and spacing aside)."""
    def norm(s: str) -> str:
        return " ".join((s or "").lower().split())

    by_source = {norm(m.source_name): m for m in library}
    by_title = {norm(m.title): m for m in library if m.title}
    return by_source.get(norm(src.source_name)) or (by_title.get(norm(src.title)) if src.title else None) \
        or by_title.get(norm(src.source_name))


@router.post("/assets/{asset_id}/cue-sheet/fill-from-library")
def fill_from_library(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Fill this project's empty music details from your library. Nothing
    already typed is changed."""
    from .editorial import _asset

    asset = _asset(db, asset_id, current_user, editor=True)
    ws = _library(db, current_user, create=False)
    if ws is None:
        return {"filled": 0, "music": 0}
    library = db.query(MusicSource).filter(MusicSource.project_id == ws.id).all()
    filled = music = 0
    for src in db.query(MusicSource).filter(MusicSource.project_id == asset.project_id).all():
        lib = match(library, src)
        if lib is None:
            continue
        changed = False
        for f in FILLABLE:
            if not (getattr(src, f) or "").strip() and (getattr(lib, f) or "").strip():
                setattr(src, f, getattr(lib, f))
                filled += 1
                changed = True
        music += int(changed)
    db.commit()
    return {"filled": filled, "music": music}


@router.post("/assets/{asset_id}/cue-sheet/save-to-library")
def save_to_library(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Keep this project's music details in your library: new music is added,
    and empty details of music already there are filled."""
    from .editorial import _asset

    asset = _asset(db, asset_id, current_user)
    ws = _library(db, current_user)
    library = db.query(MusicSource).filter(MusicSource.project_id == ws.id).all()
    added = updated = 0
    for src in db.query(MusicSource).filter(MusicSource.project_id == asset.project_id, MusicSource.hidden.is_(False)).all():
        if not any((getattr(src, f) or "").strip() for f in ("composer", "publisher", "pro", "license_status")):
            continue  # nothing known about it yet
        lib = match(library, src)
        if lib is None:
            lib = MusicSource(project_id=ws.id, source_name=src.source_name, **{f: getattr(src, f) or "" for f in FIELDS})
            db.add(lib)
            library.append(lib)
            added += 1
            continue
        changed = False
        for f in FILLABLE:
            if not (getattr(lib, f) or "").strip() and (getattr(src, f) or "").strip():
                setattr(lib, f, getattr(src, f))
                changed = True
        updated += int(changed)
    db.commit()
    return {"added": added, "updated": updated}
