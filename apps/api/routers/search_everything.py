"""Search everywhere (fork): one box across a project's cuts.

GET /projects/{project_id}/search/everything?q=...

Finds, in the cuts you can see: their names, clip names in their AAFs, VFX
labels, music cues, words said (transcripts), continuity scenes and
comments; and sounds in the effects library. Each hit says where it plays
(seconds into the cut's video) so the page can jump straight there.
"""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion
from ..models.user import User
from ..schemas.comment import usable_timecode
from ..services.permissions import accessible_asset_clause, require_project_visible

router = APIRouter(tags=["search"])

PER_KIND = 25


def _secs(frame: int, fps: float, start: int, offset: int) -> float:
    return max(0.0, (int(frame) - int(start or 0) + int(offset or 0)) / float(fps or 24))


def _hit(kind: str, title: str, asset: Optional[Asset] = None, t: Optional[float] = None, detail: str = "", **extra) -> dict:
    return {"kind": kind, "title": title[:200], "detail": detail[:300], "asset_id": str(asset.id) if asset else None,
            "asset_name": getattr(asset, "name", None), "t": round(t, 2) if t is not None else None, **extra}


def _snippet(text: str, q: str, width: int = 90) -> str:
    i = text.lower().find(q)
    if i < 0:
        return text[:width]
    a = max(0, i - width // 3)
    return ("…" if a else "") + text[a:a + width] + ("…" if a + width < len(text) else "")


def search_project(db: Session, project_id: uuid.UUID, user: User, q: str) -> list[dict]:
    from ..models.comment import Comment
    from ..models.continuity import ContinuityDoc
    from ..models.editorial import EditImport, MusicCue
    from ..models.transcript import Transcript

    ql = q.lower()
    like = f"%{q}%"
    assets = (
        db.query(Asset)
        .filter(Asset.project_id == project_id, Asset.deleted_at.is_(None), accessible_asset_clause(user))
        .limit(2000)
        .all()
    )
    if not assets:
        return []
    by_id = {a.id: a for a in assets}
    ids = list(by_id)
    out: list[dict] = []

    # Cuts and files by name.
    for a in assets:
        if ql in (a.name or "").lower():
            out.append(_hit("asset", a.name, a))
    out = out[:PER_KIND]

    # The AAFs: clip names and VFX labels.
    imps = db.query(EditImport).filter(EditImport.asset_id.in_(ids)).all()
    clips: list[dict] = []
    vfx: list[dict] = []
    for imp in imps:
        a = by_id.get(imp.asset_id)
        fps, start, off = imp.fps or 24, imp.start_frame or 0, getattr(imp, "frame_offset", None) or 0
        seen: set[str] = set()
        for p in getattr(imp, "picture", None) or []:
            name = str(p.get("clip") or "")
            if name and ql in name.lower() and name not in seen and len(clips) < PER_KIND:
                seen.add(name)
                clips.append(_hit("clip", name, a, _secs(p.get("in") or 0, fps, start, off), detail=str(p.get("track") or "")))
        for s in imp.shots or []:
            text = str(s.get("text") or "")
            if text and ql in text.lower() and len(vfx) < PER_KIND:
                vfx.append(_hit("vfx", text.split("\n", 1)[0], a, _secs(s.get("in") or 0, fps, start, off),
                                detail=_snippet(text.replace("\n", " · "), ql)))
    out += clips + vfx
    fps_of = {imp.asset_id: (imp.fps or 24, imp.start_frame or 0, getattr(imp, "frame_offset", None) or 0) for imp in imps}

    # Music cues.
    cues = (
        db.query(MusicCue)
        .filter(MusicCue.asset_id.in_(ids), or_(MusicCue.source_name.ilike(like), MusicCue.scene.ilike(like),
                                                MusicCue.cue_number.ilike(like), MusicCue.notes.ilike(like)))
        .limit(PER_KIND)
        .all()
    )
    for c in cues:
        fps, start, off = fps_of.get(c.asset_id, (24, 0, 0))
        out.append(_hit("cue", f"{c.cue_number} · {c.source_name}", by_id.get(c.asset_id), _secs(c.record_in, fps, start, off),
                        detail=c.scene or ""))

    # Words said: each cut's newest transcript.
    rows = (
        db.query(Transcript, AssetVersion)
        .join(AssetVersion, AssetVersion.id == Transcript.version_id)
        .filter(AssetVersion.asset_id.in_(ids), AssetVersion.deleted_at.is_(None))
        .order_by(AssetVersion.version_number.desc())
        .all()
    )
    done: set = set()
    said: list[dict] = []
    for t, v in rows:
        if v.asset_id in done:
            continue
        done.add(v.asset_id)
        for seg in t.segments or []:
            text = str(seg.get("text") or "")
            if ql in text.lower():
                who = str(seg.get("speaker") or "")
                said.append(_hit("said", _snippet(text, ql), by_id.get(v.asset_id), float(seg.get("start") or 0),
                                 detail=who, version_id=str(v.id)))
                if len(said) >= PER_KIND:
                    break
        if len(said) >= PER_KIND:
            break
    out += said

    # Continuity scenes.
    scenes: list[dict] = []
    for doc in db.query(ContinuityDoc).filter(ContinuityDoc.asset_id.in_(ids)).all():
        sheet = (doc.edits or {}).get("@sheet") or {}
        for r in sheet.get("rows") or []:
            blob = " ".join(str(r.get(k) or "") for k in ("number", "location", "description", "notes")) + " " + " ".join(r.get("characters") or [])
            if ql in blob.lower() and len(scenes) < PER_KIND:
                title = " · ".join(x for x in (f"Sc. {r['number']}" if r.get("number") else "", r.get("location") or "") if x) or "Scene"
                scenes.append(_hit("scene", title, by_id.get(doc.asset_id), float(r.get("start") or 0),
                                   detail=_snippet(str(r.get("description") or r.get("notes") or ""), ql)))
    out += scenes

    # Comments (not internal ones unless they're yours).
    comments = (
        db.query(Comment)
        .filter(Comment.asset_id.in_(ids), Comment.deleted_at.is_(None), Comment.body.ilike(like),
                or_(Comment.visibility != "internal", Comment.author_id == user.id))
        .order_by(Comment.created_at.desc())
        .limit(PER_KIND)
        .all()
    )
    for c in comments:
        out.append(_hit("comment", _snippet(c.body or "", ql), by_id.get(c.asset_id),
                        usable_timecode(c.timecode_start),
                        comment_id=str(c.id), version_id=str(c.version_id)))
    return out


def search_sounds(db: Session, q: str) -> list[dict]:
    try:
        from ..models.sfx import SfxFile
    except Exception:  # noqa: BLE001
        return []
    like = f"%{q}%"
    try:
        rows = (
            db.query(SfxFile)
            .filter(or_(SfxFile.name.ilike(like), SfxFile.description.ilike(like), SfxFile.keywords.ilike(like)))
            .limit(8)
            .all()
        )
    except Exception:  # noqa: BLE001 - no library
        return []
    return [{"kind": "sound", "title": f.name, "detail": (f.description or f.library or "")[:200], "sound_id": str(f.id),
             "asset_id": None, "asset_name": None, "t": None} for f in rows]


@router.get("/projects/{project_id}/search/everything")
def search_everything(
    project_id: uuid.UUID,
    q: str = Query("", max_length=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_visible(db, project_id, current_user)
    q = q.strip()
    if len(q) < 2:
        return {"q": q, "results": []}
    return {"q": q, "results": search_project(db, project_id, current_user, q) + search_sounds(db, q)}
