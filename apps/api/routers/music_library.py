"""My music library (fork): music details you keep once and reuse in every
project's cue sheet: title, composer, publisher, PRO, licence status, notes.

The library is the music in your workspace (`music_sources` of your workspace
project), so it has the same fields as a cue sheet's music. A cue sheet can
fill its empty details from the library, matched by the AAF's source name or
the title, and save what it knows into the library.
"""
from __future__ import annotations

import re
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
    from .editorial import music_files_out

    return {"id": str(m.id), "source_name": m.source_name, **{f: getattr(m, f) or "" for f in FIELDS},
            "files": music_files_out(getattr(m, "files", None)),
            "updated_at": m.updated_at.isoformat() if m.updated_at else None}


SLOTS = ("temp", "master")


def _copy_files(into: MusicSource, frm: MusicSource, replace: bool = False) -> int:
    """A piece of music's temp and master from one place to another (fork):
    the same stored file, not a new upload. Empty slots only, unless
    `replace` (an upload just made). Returns how many were copied."""
    have = dict(getattr(into, "files", None) or {})
    got = getattr(frm, "files", None) or {}
    n = 0
    for slot in SLOTS:
        f = got.get(slot)
        if not isinstance(f, dict) or not (f.get("key") or f.get("url")):
            continue
        cur = have.get(slot)
        if isinstance(cur, dict) and (cur.get("key"), cur.get("url")) == (f.get("key"), f.get("url")):
            continue
        if isinstance(cur, dict) and (cur.get("key") or cur.get("url")) and not replace:
            continue
        if isinstance(cur, dict):
            have["history"] = (list(have.get("history") or []) + [{**cur, "slot": slot}])[-50:]
        have[slot] = dict(f)
        n += 1
    if n:
        into.files = have
    return n


def keep_in_library(db: Session, user: User, src: MusicSource) -> None:
    """A temp or master uploaded to a project's music, kept with that music
    in your library too (fork), so it comes along to the next project."""
    ws = _library(db, user)
    if ws is None or src.project_id == ws.id:
        return
    library = db.query(MusicSource).filter(MusicSource.project_id == ws.id).all()
    lib = match(library, src)
    if lib is None:
        lib = MusicSource(project_id=ws.id, source_name=src.source_name, **{f: getattr(src, f) or "" for f in FIELDS})
        db.add(lib)
    _copy_files(lib, src, replace=True)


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


def music_key(s: str) -> str:
    """A name as it matches another (fork): case, spacing and punctuation
    aside, no file extension, no timecode Avid adds to a subclip, so the
    file "Love is in the air.wav" is the AAF's "Love is in the air 05_04_49_04.wav"."""
    s = re.sub(r",\s*audio mixdown.*$", "", (s or "").strip(), flags=re.I)
    s = re.sub(r"(\.(copy|sub)\.\d+)+$", "", s, flags=re.I)
    s = re.sub(r"\.[A-Za-z0-9]{2,5}$", "", s)
    s = re.sub(r"\s\d{2}_\d{2}_\d{2}_\d{2}$", "", s)
    s = re.sub(r"[\s_\-\u2013\u2014.,()\[\]'\u2019\"!?&:;/|]+", " ", s.lower())
    return " ".join(s.split())


def match(library: list[MusicSource], src: MusicSource) -> Optional[MusicSource]:
    """The library's entry for a project's music: the same source name, else
    the same title (case, spacing, punctuation and file extension aside)."""
    norm = music_key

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
        # Its temp and master too (fork), where this project has none.
        got = _copy_files(src, lib)
        filled += got
        music += int(changed or bool(got))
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
        has_files = any(isinstance((getattr(src, "files", None) or {}).get(s), dict) for s in SLOTS)
        if not has_files and not any((getattr(src, f) or "").strip() for f in ("composer", "publisher", "pro", "license_status")):
            continue  # nothing known about it yet
        lib = match(library, src)
        if lib is None:
            lib = MusicSource(project_id=ws.id, source_name=src.source_name, **{f: getattr(src, f) or "" for f in FIELDS})
            _copy_files(lib, src)
            db.add(lib)
            library.append(lib)
            added += 1
            continue
        changed = bool(_copy_files(lib, src))
        for f in FILLABLE:
            if not (getattr(lib, f) or "").strip() and (getattr(src, f) or "").strip():
                setattr(lib, f, getattr(src, f))
                changed = True
        updated += int(changed)
    db.commit()
    return {"added": added, "updated": updated}



@router.get("/me/music-library/{entry_id}/file")
def library_file(entry_id: uuid.UUID, slot: str, download: bool = False, db: Session = Depends(get_db),
                 current_user: User = Depends(get_current_user)):
    """Where to play or download a library song's temp or master (fork)."""
    if slot not in SLOTS:
        raise HTTPException(status_code=400, detail="Temp or master")
    m = _mine(db, current_user, entry_id)
    f = (getattr(m, "files", None) or {}).get(slot)
    if not isinstance(f, dict) or not (f.get("key") or f.get("url")):
        raise HTTPException(status_code=404, detail="No file")
    if f.get("url"):
        return {"url": f["url"], "link": True}
    from ..services import s3_service

    return {"url": s3_service.generate_presigned_get_url(
        f["key"], expires_in=3600, download_filename=(f.get("name") or None) if download else None,
        response_content_type=(f.get("type") or None)), "link": False}


# ── many files at once (fork) ────────────────────────────────────────────────

class LibraryFileStart(BaseModel):
    file_name: str = Field(..., max_length=300)
    content_type: str = Field("application/octet-stream", max_length=200)
    file_size: int = Field(0, ge=0)


@router.post("/me/music-library/files/upload")
def start_library_file(body: LibraryFileStart, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """Somewhere to upload a temp or master straight into your library; then
    PUT /me/music-library/{id}/file sets it."""
    from ..services import s3_service
    from .editorial import music_upload_key

    ws = _library(db, current_user)
    key = music_upload_key(ws.id, body.file_name)
    return {"upload_url": s3_service.generate_presigned_put_url(key, content_type=body.content_type, expires_in=3600),
            "key": key}


class LibraryFileSet(BaseModel):
    slot: str = Field(..., pattern="^(temp|master)$")
    key: Optional[str] = Field(None, max_length=1000)
    url: Optional[str] = Field(None, max_length=2000)
    name: str = Field("", max_length=300)
    size: Optional[int] = None
    type: str = Field("", max_length=200)


@router.put("/me/music-library/{entry_id}/file")
def set_library_file(entry_id: uuid.UUID, body: LibraryFileSet, db: Session = Depends(get_db),
                     current_user: User = Depends(get_current_user)):
    """A library song's temp or master (fork); the one it replaces is kept in
    its history."""
    from .editorial import with_music_file

    m = _mine(db, current_user, entry_id)
    if bool(body.key) == bool(body.url):
        raise HTTPException(status_code=400, detail="Give a file or a link")
    if body.key and not body.key.startswith(f"music-files/{m.project_id}/"):
        raise HTTPException(status_code=400, detail="That file wasn't uploaded to your library")
    if body.url and not body.url.lower().startswith(("https://", "http://")):
        raise HTTPException(status_code=400, detail="Links start with https://")
    m.files = with_music_file(getattr(m, "files", None), body, current_user)
    db.commit()
    return _row(m)
