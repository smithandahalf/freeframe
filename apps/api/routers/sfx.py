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
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.sfx import SfxCollection, SfxCollectionItem, SfxFavorite, SfxFile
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
        "keywords": f.keywords, "tagged_by": getattr(f, "tagged_by", "") or "",
        "audio": f"/sfx/files/{fid}/audio?exp={exp}&sig={sfx_library.sign(fid, exp)}",
    }


STOP = {"the", "a", "an", "and", "of", "in", "on", "at", "to", "with", "for", "by", "sfx", "fx", "wav", "aif", "aiff",
        "mono", "stereo", "ms", "st", "take", "tk", "version", "ver", "edit", "mix", "v1", "v2", "01", "02", "03"}


def like_query(f: SfxFile) -> Optional[str]:
    """Its own words (name, category, description, keywords), any of them."""
    text = " ".join(x or "" for x in (f.name, f.category, f.subcategory, f.description, f.keywords))
    words = []
    for w in re.split(r"[^\w]+", text.lower(), flags=re.UNICODE):
        if len(w) > 2 and w not in STOP and not w.isdigit() and w not in words:
            words.append(w)
    return " | ".join(f"{w}:*" for w in words[:16]) or None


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
        "describe": describe_status_now(),
        "untagged": int(db.query(func.count(SfxFile.id)).filter(SfxFile.description == "", SfxFile.keywords == "").scalar() or 0),
        # Not yet through Claude at all (fork): what "Describe everything" covers.
        "not_by_claude": int(db.query(func.count(SfxFile.id)).filter(SfxFile.tagged_by != "claude").scalar() or 0),
        "can_scan": bool(getattr(current_user, "is_superadmin", False)),
    }


@router.post("/sfx/scan", status_code=202)
def scan(current_user: User = Depends(require_admin)):
    if _root() is None:
        raise HTTPException(status_code=409, detail="The sound library folder isn't mounted on the server. Set SFX_LIBRARY_HOST in .env.prod and update.")
    from ..tasks.celery_app import send_task_safe
    from ..tasks.sfx_tasks import _set, clear_dead_scan, queue_token, request_stop, scan_sfx_library, scan_status

    # Rescan while one runs: stop it; the new one takes over from there
    # (files already read aren't read again). One that died is cleared.
    if not clear_dead_scan() and scan_status().get("state") in ("running", "queued", "stopping"):
        request_stop()
    _set(state="queued", error=None)
    send_task_safe(scan_sfx_library, queue_token())
    return {"queued": True}


@router.post("/sfx/scan/stop")
def stop_scan(current_user: User = Depends(require_admin)):
    import time

    from ..tasks.sfx_tasks import _set, cancel_queued, clear_dead_scan, request_stop, scan_holds_library

    # A scan still waiting in the queue exits when it starts (fork).
    cancel_queued()
    if clear_dead_scan():
        return {"stopping": False, "stopped": True}
    if not scan_holds_library():
        # Nothing is reading the library: it's stopped now, not "stopping".
        _set(state="stopped", finished_at=time.time())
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
    collection: Optional[uuid.UUID] = None,
    like: Optional[uuid.UUID] = None,
    sort: str = Query("best", pattern="^(best|name|length|newest)$"),
    limit: int = Query(100, ge=1, le=300),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = db.query(SfxFile)
    tq = tsquery(q)
    if like is not None:
        # More like this: any of its words, ranked by how many it shares.
        base = db.query(SfxFile).filter(SfxFile.id == like).first()
        if base is None:
            raise HTTPException(status_code=404, detail="That sound isn't in the library")
        lq = like_query(base)
        if not lq:
            return {"total": 0, "items": []}
        query = query.filter(SfxFile.id != base.id, SfxFile.search.op("@@")(func.to_tsquery("simple", lq)))
        tq, sort = lq, "best"
    order_by_position = False
    if collection is not None:
        coll = _collection(db, collection, current_user)
        query = query.join(SfxCollectionItem, SfxCollectionItem.file_id == SfxFile.id).filter(
            SfxCollectionItem.collection_id == coll.id)
        order_by_position = sort == "best" and not tq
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
    elif order_by_position:
        query = query.order_by(SfxCollectionItem.position, SfxCollectionItem.created_at)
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



# ── Collections (fork) ───────────────────────────────────────────────────────


def _collection(db: Session, collection_id: uuid.UUID, user: User, mine: bool = False) -> SfxCollection:
    c = db.query(SfxCollection).filter(SfxCollection.id == collection_id).first()
    if c is None or (c.owner_id != user.id and (mine or not c.shared)):
        raise HTTPException(status_code=404, detail="That collection isn't here")
    return c


@router.get("/sfx/collections")
def list_collections(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    rows = (db.query(SfxCollection).filter((SfxCollection.owner_id == current_user.id) | (SfxCollection.shared.is_(True)))
            .order_by(SfxCollection.name).all())
    counts = dict(db.query(SfxCollectionItem.collection_id, func.count(SfxCollectionItem.id))
                  .filter(SfxCollectionItem.collection_id.in_([c.id for c in rows] or [uuid.uuid4()]))
                  .group_by(SfxCollectionItem.collection_id).all())
    return [{"id": str(c.id), "name": c.name, "shared": c.shared, "mine": c.owner_id == current_user.id,
             "count": int(counts.get(c.id, 0))} for c in rows]


class CollectionIn(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    shared: Optional[bool] = None


@router.post("/sfx/collections", status_code=201)
def create_collection(body: CollectionIn, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    c = SfxCollection(owner_id=current_user.id, name=(body.name or "New collection").strip(), shared=bool(body.shared))
    db.add(c)
    db.commit()
    return {"id": str(c.id), "name": c.name, "shared": c.shared, "mine": True, "count": 0}


@router.patch("/sfx/collections/{collection_id}")
def edit_collection(collection_id: uuid.UUID, body: CollectionIn, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    c = _collection(db, collection_id, current_user, mine=True)
    if body.name is not None:
        c.name = body.name.strip()
    if body.shared is not None:
        c.shared = body.shared
    db.commit()
    return {"id": str(c.id), "name": c.name, "shared": c.shared, "mine": True}


@router.delete("/sfx/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    c = _collection(db, collection_id, current_user, mine=True)
    db.delete(c)
    db.commit()


class ItemsIn(BaseModel):
    file_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)


@router.post("/sfx/collections/{collection_id}/items", status_code=204)
def add_to_collection(collection_id: uuid.UUID, body: ItemsIn, db: Session = Depends(get_db),
                      current_user: User = Depends(get_current_user)):
    """Anyone can add to a shared collection; only you to yours."""
    c = _collection(db, collection_id, current_user)
    have = {fid for (fid,) in db.query(SfxCollectionItem.file_id).filter(SfxCollectionItem.collection_id == c.id).all()}
    top = db.query(func.max(SfxCollectionItem.position)).filter(SfxCollectionItem.collection_id == c.id).scalar() or 0
    for fid in body.file_ids:
        if fid in have:
            continue
        top += 1
        db.add(SfxCollectionItem(collection_id=c.id, file_id=fid, position=top))
        have.add(fid)
    db.commit()


@router.delete("/sfx/collections/{collection_id}/items/{file_id}", status_code=204)
def remove_from_collection(collection_id: uuid.UUID, file_id: uuid.UUID, db: Session = Depends(get_db),
                           current_user: User = Depends(get_current_user)):
    c = _collection(db, collection_id, current_user)
    db.query(SfxCollectionItem).filter(SfxCollectionItem.collection_id == c.id,
                                       SfxCollectionItem.file_id == file_id).delete(synchronize_session=False)
    db.commit()


# ── Claude writes descriptions (fork) ───────────────────────────────────────


class DescribeBody(BaseModel):
    #: Just these sounds (picked in the list), described again if need be.
    ids: Optional[list[uuid.UUID]] = None
    #: Only this many untagged ones: to try it, and see the cost, first.
    limit: Optional[int] = None
    #: Every sound Claude hasn't been through (fork). A description from the
    #: library's maker is kept; Claude adds keywords and a category.
    everything: bool = False


class CategoryRemove(BaseModel):
    name: str
    #: Then have Claude give those sounds a category (fork).
    redescribe: bool = False


@router.post("/sfx/categories/remove")
def remove_category(body: CategoryRemove, db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """Take a category off every sound that has it (fork), and keep later
    scans from bringing it back (it came from file names or their metadata)."""
    from ..services import ai
    from ..tasks.sfx_tasks import HIDDEN_KEY, _redis

    rows = db.query(SfxFile.id).filter(SfxFile.category == body.name).all()
    ids = [str(r[0]) for r in rows]
    db.query(SfxFile).filter(SfxFile.category == body.name).update(
        {SfxFile.category: "", SfxFile.subcategory: ""}, synchronize_session=False)
    db.commit()
    try:
        _redis().sadd(HIDDEN_KEY, body.name)
    except Exception:  # noqa: BLE001
        pass
    queued = False
    if body.redescribe and ids and ai.enabled():
        try:
            describe(DescribeBody(ids=[uuid.UUID(i) for i in ids[:2000]]), current_user)
            queued = True
        except HTTPException:  # describing already: they can be described later
            pass
    return {"removed": len(ids), "describing": queued}


@router.post("/sfx/describe", status_code=202)
def describe(body: Optional[DescribeBody] = None, current_user: User = Depends(require_admin)):
    """Claude describes and tags the sounds that have none, from their names
    and folders (only text goes out, never the audio)."""
    from ..services import ai
    from ..tasks.sfx_tasks import describe_sounds, set_describe

    if not ai.enabled():
        raise HTTPException(status_code=409, detail="Set up the API key on the server first")
    body = body or DescribeBody()
    ids = [str(i) for i in (body.ids or [])][:2000] or None
    limit = max(1, min(int(body.limit), 100000)) if body.limit else None
    from ..tasks.sfx_tasks import _redis

    try:
        busy = bool(_redis().exists("sfx:describe:lock"))
    except Exception:  # noqa: BLE001
        busy = False
    if busy:
        raise HTTPException(status_code=409, detail="Claude is already describing sounds")
    everything = bool(body.everything) and not ids
    set_describe(state="queued", done=0, total=len(ids) if ids else limit, error=None, everything=everything)
    describe_sounds.apply_async(kwargs={"ids": ids, "limit": limit, "everything": everything}, queue="maintenance")
    return {"queued": True}


def describe_status_now() -> dict:
    """The describe status, except that a run whose worker went away (no
    lock for a while) reads as stopped rather than running for days."""
    import time as _time

    from ..tasks.sfx_tasks import _redis, describe_status

    st = describe_status()
    if st.get("state") in ("running", "stopping"):
        try:
            alive = bool(_redis().exists("sfx:describe:lock"))
        except Exception:  # noqa: BLE001
            alive = True
        # A whole-library pass hands over to a new task every few hours,
        # without the lock for half a minute.
        if not alive and _time.time() - float(st.get("at") or 0) > 300:
            st = {**st, "state": "stopped"}
    return st


@router.post("/sfx/describe/stop")
def stop_describe(current_user: User = Depends(require_admin)):
    """Stop describing after the requests already out (fork). What's done
    stays; a whole-library pass carries on from there next time."""
    from ..tasks.sfx_tasks import set_describe

    if describe_status_now().get("state") in ("queued", "running"):
        set_describe(state="stopping")
    return {"state": describe_status_now().get("state")}


# ── Several at once (fork) ───────────────────────────────────────────────────


@router.get("/sfx/zip")
def zip_sounds(ids: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Several sounds in one zip (originals, not recompressed)."""
    import zipfile

    want = []
    for x in ids.split(",")[:200]:
        try:
            want.append(uuid.UUID(x.strip()))
        except ValueError:
            continue
    root = _root()
    if not want or root is None:
        raise HTTPException(status_code=404, detail="Nothing to zip")
    files = db.query(SfxFile).filter(SfxFile.id.in_(want)).all()
    if sum(f.size or 0 for f in files) > 4 * 1024 ** 3:
        raise HTTPException(status_code=413, detail="That's over 4 GB: pick fewer")
    out = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
    used: set[str] = set()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as z:
        for f in files:
            path = sfx_library.safe_path(root, f.rel_path)
            if path is None:
                continue
            arc = os.path.basename(f.rel_path)
            n = 2
            while arc in used:
                stem, dot, ext = os.path.basename(f.rel_path).rpartition(".")
                arc = f"{stem} {n}.{ext}" if dot else f"{arc} {n}"
                n += 1
            used.add(arc)
            z.write(path, arc)
    out.close()
    from starlette.background import BackgroundTask

    return FileResponse(out.name, media_type="application/zip", filename="Sounds.zip",
                        background=BackgroundTask(os.unlink, out.name))
