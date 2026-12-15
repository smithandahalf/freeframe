"""The sound effects library (fork): search, preview, favourites, and files
to drag out of the browser. See services/sfx_library.py and tasks/sfx_tasks.py.

Everyone signed in to the server can use the library (not share-link guests).
Rescanning is for admins. Audio links are signed, since an <audio> element
and a file dragged out of the browser can't send the sign-in header.
"""
from __future__ import annotations

import os
import re
import tempfile
import time
import uuid
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.sfx import SfxFavorite, SfxFile
from ..models.user import User
from ..services import sfx_library
from .users import require_admin

router = APIRouter(tags=["sfx"])

LINK_S = 12 * 3600
MIME = {"wav": "audio/wav", "wave": "audio/wav", "bwf": "audio/wav", "mp3": "audio/mpeg", "flac": "audio/flac",
        "ogg": "audio/ogg", "m4a": "audio/mp4", "aif": "audio/aiff", "aiff": "audio/aiff", "aifc": "audio/aiff",
        "caf": "audio/x-caf", "w64": "audio/x-w64"}


def _root() -> Optional[str]:
    root = settings.sfx_library_path
    return root if root and os.path.isdir(root) else None


def _row(f: SfxFile, fav: set, exp: int) -> dict:
    fid = str(f.id)
    return {
        "id": fid, "name": f.name, "ext": f.ext, "rel_path": f.rel_path, "library": f.library, "folder": f.folder,
        "description": f.description, "category": f.category, "subcategory": f.subcategory,
        "duration": f.duration, "sample_rate": f.sample_rate, "channels": f.channels, "bits": f.bits, "size": f.size,
        "favorite": f.id in fav,
        "audio": f"/sfx/files/{fid}/audio?exp={exp}&sig={sfx_library.sign(fid, exp)}",
    }


def tsquery(q: str) -> Optional[str]:
    """"door creak wood" → "door:* & creak:* & wood:*" (every word, as a
    prefix). Anything but letters and digits is a space."""
    words = [w for w in re.split(r"[^\w]+", q.lower(), flags=re.UNICODE) if w][:12]
    return " & ".join(f"{w}:*" for w in words) or None


@router.get("/sfx/status")
def status(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from ..tasks.sfx_tasks import scan_status

    libs = (db.query(SfxFile.library, func.count(SfxFile.id)).group_by(SfxFile.library)
            .order_by(SfxFile.library).all())
    cats = (db.query(SfxFile.category, func.count(SfxFile.id)).filter(SfxFile.category != "")
            .group_by(SfxFile.category).order_by(func.count(SfxFile.id).desc()).limit(80).all())
    return {
        "mounted": _root() is not None,
        "count": sum(int(n) for _l, n in libs),
        "libraries": [{"name": l or "(top level)", "key": l, "count": int(n)} for l, n in libs],
        "categories": [{"name": c, "count": int(n)} for c, n in cats],
        "scan": scan_status(),
        "can_scan": bool(getattr(current_user, "is_superadmin", False)),
    }


@router.post("/sfx/scan", status_code=202)
def scan(current_user: User = Depends(require_admin)):
    if _root() is None:
        raise HTTPException(status_code=409, detail="The sound library folder isn't mounted on the server. Set SFX_LIBRARY_HOST in .env.prod and update.")
    from ..tasks.celery_app import send_task_safe
    from ..tasks.sfx_tasks import _set, clear_dead_scan, request_stop, scan_sfx_library, scan_status

    # Rescan while one runs: stop it; the new one takes over from there
    # (files already read aren't read again). One that died is cleared.
    if not clear_dead_scan() and scan_status().get("state") in ("running", "queued", "stopping"):
        request_stop()
    _set(state="queued", error=None)
    send_task_safe(scan_sfx_library)
    return {"queued": True}


@router.post("/sfx/scan/stop")
def stop_scan(current_user: User = Depends(require_admin)):
    from ..tasks.sfx_tasks import _set, clear_dead_scan, request_stop

    if clear_dead_scan():
        return {"stopping": False, "stopped": True}
    request_stop()
    _set(state="stopping")
    return {"stopping": True}


@router.get("/sfx/search")
def search(
    q: str = "",
    library: Optional[str] = None,
    category: Optional[str] = None,
    favorites: bool = False,
    sort: str = Query("best", pattern="^(best|name|length|newest)$"),
    limit: int = Query(100, ge=1, le=300),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = db.query(SfxFile)
    tq = tsquery(q)
    if tq:
        query = query.filter(SfxFile.search.op("@@")(func.to_tsquery("simple", tq)))
    if library is not None:
        query = query.filter(SfxFile.library == library)
    if category:
        query = query.filter(SfxFile.category == category)
    fav_ids = {fid for (fid,) in db.query(SfxFavorite.file_id).filter(SfxFavorite.user_id == current_user.id).all()}
    if favorites:
        query = query.filter(SfxFile.id.in_(fav_ids or [uuid.uuid4()]))
    total = query.count()
    if sort == "name":
        query = query.order_by(SfxFile.name)
    elif sort == "length":
        query = query.order_by(SfxFile.duration.asc().nullslast())
    elif sort == "newest":
        query = query.order_by(SfxFile.indexed_at.desc())
    elif tq:
        query = query.order_by(func.ts_rank(SfxFile.search, func.to_tsquery("simple", tq)).desc(), SfxFile.name)
    else:
        query = query.order_by(SfxFile.library, SfxFile.folder, SfxFile.name)
    exp = int(time.time()) + LINK_S
    return {"total": total, "items": [_row(f, fav_ids, exp) for f in query.offset(offset).limit(limit).all()]}


def _file(db: Session, file_id: uuid.UUID) -> tuple[SfxFile, str]:
    f = db.query(SfxFile).filter(SfxFile.id == file_id).first()
    root = _root()
    if f is None or root is None:
        raise HTTPException(status_code=404, detail="That sound isn't in the library")
    path = sfx_library.safe_path(root, f.rel_path)
    if path is None:
        raise HTTPException(status_code=404, detail="That sound's file is gone (rescan the library)")
    return f, path


@router.get("/sfx/files/{file_id}/peaks")
def get_peaks(file_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    f, path = _file(db, file_id)
    if not f.peaks:
        f.peaks = sfx_library.peaks(path, f.duration)
        db.commit()
    return {"peaks": f.peaks or [], "duration": f.duration}


@router.post("/sfx/files/{file_id}/favorite", status_code=204)
def add_favorite(file_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if not db.query(SfxFavorite).filter(SfxFavorite.user_id == current_user.id, SfxFavorite.file_id == file_id).first():
        db.add(SfxFavorite(user_id=current_user.id, file_id=file_id))
        db.commit()


@router.delete("/sfx/files/{file_id}/favorite", status_code=204)
def remove_favorite(file_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    db.query(SfxFavorite).filter(SfxFavorite.user_id == current_user.id, SfxFavorite.file_id == file_id).delete()
    db.commit()


def _clean(name: str) -> str:
    return re.sub(r"[^\w .-]+", "_", name).strip() or "sound"


CONVERTED = os.path.join(tempfile.gettempdir(), "sfx-play")


STREAM_OVER = 500 * 1024 * 1024  # bytes; the same limit as the library page


def _stream(path: str, t: float, bits: Optional[int]):
    import subprocess

    from fastapi.responses import StreamingResponse

    proc = subprocess.Popen(["ffmpeg", "-v", "quiet", "-ss", f"{t:.3f}", "-i", path, "-map", "0:a:0",
                             "-c:a", "pcm_s24le" if (bits or 16) > 16 else "pcm_s16le", "-f", "wav", "-"],
                            stdout=subprocess.PIPE)

    def gen():
        try:
            while chunk := proc.stdout.read(64 * 1024):
                yield chunk
        finally:
            proc.kill()
            proc.wait()

    return StreamingResponse(gen(), media_type="audio/wav", headers={"Cache-Control": "no-store"})


def _converted(f, path: str) -> Optional[str]:
    """A WAV copy of a sound the browser can't play, made once and kept a day."""
    import subprocess

    os.makedirs(CONVERTED, exist_ok=True)
    out = os.path.join(CONVERTED, f"{f.id}-{int(f.mtime or 0)}.wav")
    if os.path.exists(out):
        return out
    now = time.time()
    for n in os.listdir(CONVERTED):  # tidy: copies not played for a day
        try:
            if now - os.path.getatime(os.path.join(CONVERTED, n)) > 86400:
                os.unlink(os.path.join(CONVERTED, n))
        except OSError:
            pass
    tmp = out + f".{os.getpid()}.part"
    try:
        r = subprocess.run(["ffmpeg", "-v", "quiet", "-y", "-i", path, "-map", "0:a:0", "-c:a", "pcm_s24le" if (f.bits or 16) > 16 else "pcm_s16le",
                            "-f", "wav", tmp], timeout=600)
    except (subprocess.SubprocessError, OSError):
        r = None
    if not r or r.returncode != 0 or not os.path.exists(tmp):
        if os.path.exists(tmp):
            os.unlink(tmp)
        return None
    os.replace(tmp, out)
    return out


@router.get("/sfx/files/{file_id}/audio")
def audio(
    file_id: uuid.UUID,
    background: BackgroundTasks,
    exp: int,
    sig: str,
    start: Optional[float] = Query(None, ge=0),
    end: Optional[float] = Query(None, ge=0),
    dl: bool = False,
    raw: bool = False,
    t: Optional[float] = Query(None, ge=0),
    db: Session = Depends(get_db),
):
    """The sound: to play (converted for the browser when it can't play the
    format), or with `dl` as a file to keep or drag out, the whole of it or
    from `start` to `end` seconds."""
    if not sfx_library.check(str(file_id), exp, sig):
        raise HTTPException(status_code=403, detail="That link has run out. Reload the library.")
    f, path = _file(db, file_id)
    if start is not None and end is not None and end > start:
        fd, tmp = tempfile.mkstemp(suffix=".wav", prefix="sfx-")
        os.close(fd)
        if not sfx_library.trimmed(path, start, end, f.bits, tmp):
            os.unlink(tmp)
            raise HTTPException(status_code=500, detail="Couldn't cut that part out")
        background.add_task(os.unlink, tmp)
        name = f"{_clean(f.name)}_{start:.2f}-{end:.2f}.wav"
        return FileResponse(tmp, media_type="audio/wav", filename=name)
    if dl:
        return FileResponse(path, media_type=MIME.get(f.ext, "application/octet-stream"), filename=_clean(f.name) + "." + f.ext)
    if f.ext in sfx_library.PLAYABLE:
        return FileResponse(path, media_type=MIME.get(f.ext, "audio/wav"),
                            headers={"Cache-Control": "private, max-age=3600"})
    if raw:
        # The browser said it can play this format itself (Safari: AIFF, CAF).
        return FileResponse(path, media_type=MIME.get(f.ext, "application/octet-stream"),
                            headers={"Cache-Control": "private, max-age=3600"})
    if t is not None or (f.size or 0) > STREAM_OVER:
        # Hours long: converted as it plays, from `t` seconds (the player
        # asks again from wherever you click), instead of copied whole first.
        return _stream(path, t or 0.0, f.bits)
    # AIFF, CAF and the like in a browser that can't play them: the same sound
    # as a WAV (a quick rewrap for PCM), kept a while so it can be scrubbed.
    out = _converted(f, path)
    if not out:
        raise HTTPException(status_code=500, detail="Couldn't open that sound")
    return FileResponse(out, media_type="audio/wav", headers={"Cache-Control": "private, max-age=3600"})

