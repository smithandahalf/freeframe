"""Continuity (fork): a cut's scene-by-scene list.

GET   /assets/{id}/continuity          the list (with people's edits), or what's missing
POST  /assets/{id}/continuity/build    (re)build it from the scripts and transcript
PATCH /assets/{id}/continuity/rows     edit one scene's summary, story day, notes, status
GET   /assets/{id}/continuity/history  earlier continuities (one per earlier version)
GET   /continuity-history/{hid}        one of them, read-only
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion, MediaFile
from ..models.continuity import ContinuityDoc, ContinuityVersion
from ..models.editorial import EditImport
from ..models.project import ProjectRole
from ..models.transcript import Transcript
from ..models.user import User
from ..services import ai, continuity
from ..services.permissions import require_asset_access, require_project_role
from ..services.project_scripts import load_script
from .transcripts import _script_pages

router = APIRouter(tags=["continuity"])

STATUSES = ("in_cut", "omitted", "reshoot", "new", "not_in_cut", "unplaced", "moved")


def _asset(db: Session, asset_id: uuid.UUID, user: User, editor: bool = False) -> Asset:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    if editor:
        require_project_role(db, asset.project_id, user, ProjectRole.editor)
    else:
        require_asset_access(db, asset, user)
    return asset


def _transcribed(db: Session, asset: Asset):
    """The newest version of the cut with a finished transcript."""
    for v in (
        db.query(AssetVersion)
        .filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
        .order_by(AssetVersion.version_number.desc())
        .limit(10)
        .all()
    ):
        t = db.query(Transcript).filter(Transcript.version_id == v.id).first()
        if t is not None and getattr(t.status, "value", t.status) == "ready":
            return v, t
    return None, None


def _import_info(db: Session, asset: Asset) -> Optional[dict]:
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if not isinstance(imp, EditImport):
        return None
    return {"fps": imp.fps, "start_frame": imp.start_frame, "reels": imp.reels or [],
            "frame_offset": getattr(imp, "frame_offset", None)}


def _body(db: Session, asset: Asset, doc: Optional[ContinuityDoc]) -> dict:
    version, transcript = _transcribed(db, asset)
    ids = (list(transcript.script_asset_ids or []) or ([str(transcript.script_asset_id)] if transcript and transcript.script_asset_id else [])) if transcript else []
    edits = (doc.edits or {}) if doc else {}
    prev = (
        db.query(ContinuityVersion).filter(ContinuityVersion.asset_id == asset.id)
        .order_by(ContinuityVersion.built_at.desc()).first()
    )
    prev = prev if isinstance(prev, ContinuityVersion) else None
    was = {r["key"]: r for r in (prev.rows if prev else [])}
    # The scene list (fork, the scripts' breakdowns): its number, heading,
    # summary and story day show in every cut built from the script, unless
    # this cut has its own; a row matched by hand to a scene on the list
    # takes that scene's.
    from .script_breakdown import list_fields, list_key

    lists = list_fields(db, asset.project_id, (doc.scripts if doc else []) or [])
    rows = []
    for r in (doc.rows if doc else []) or []:
        e = dict(edits.get(r["key"], {}))
        # Which of the summary and story day are this cut's own (fork); the
        # rest show from the scene list, for every cut.
        own = [f for f in ("summary", "story_day") if e.get(f)]
        si = r.get("script_index")
        ref = e.get("scene_ref")
        src: dict = {}
        if ref and "::" in ref:
            sid, k = ref.split("::", 1)
            i = next((n for n, sc in enumerate((doc.scripts if doc else []) or []) if str(sc.get("id")) == sid), None)
            src = (lists[i].get(k) or {}) if i is not None and i < len(lists) else {}
        elif isinstance(si, int) and si < len(lists):
            src = lists[si].get(list_key(r["key"]) or "", {}) or {}
        for f in ("number", "heading", "summary", "story_day"):
            if f not in e and (src.get(f) or e.get("ref_" + f)):
                e[f] = src.get(f) or e["ref_" + f]
        e.pop("ref_number", None)
        e.pop("ref_heading", None)
        e["_own"] = own
        p = was.get(r["key"])
        rows.append({**{k: v for k, v in r.items() if k != "text"}, "edit": e,
                     "was": ({"status": p["status"], "start": p.get("start")} if p else ({"status": None} if prev else None))})
    return {
        "rows": rows,
        "built_at": doc.built_at.isoformat() if doc and doc.built_at else None,
        "scripts": (doc.scripts if doc else []) or [],
        "version_id": str(doc.version_id) if doc and doc.version_id else (str(version.id) if version else None),
        "can_build": bool(transcript and ids),
        "missing": None if transcript and ids else ("transcript" if not transcript else "scripts"),
        "import": _import_info(db, asset),
        "ai": ai.enabled(),
        # Rows combined into scenes of the cut's own (fork).
        "groups": list(edits.get(continuity.GROUPS_KEY) or []),
        "compared_to": ({"id": str(prev.id), "version_number": prev.version_number,
                         "built_at": prev.built_at.isoformat() if prev.built_at else None} if prev else None),
    }


@router.get("/assets/{asset_id}/continuity")
def get_continuity(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user)
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    return _body(db, asset, doc if isinstance(doc, ContinuityDoc) else None)


def _cut_clips(db: Session, asset) -> list[dict]:
    """The cut's visible picture clips from its AAF, in seconds of the video
    (with its picture sync), or [] when no AAF is in."""
    from ..models.editorial import EditImport
    from ..services import cut_diff

    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if not isinstance(imp, EditImport) or not getattr(imp, "picture", None):
        return []
    fps = imp.fps or 24
    off = imp.frame_offset or 0
    try:
        events = cut_diff.visible(list(imp.picture or []), list(imp.tracks or []))
    except Exception:  # noqa: BLE001 - an odd AAF falls back to the transcript
        return []
    return [{"a": (e["rec_in"] - imp.start_frame + off) / fps, "b": (e["rec_out"] - imp.start_frame + off) / fps,
             "clip": e.get("clip") or ""} for e in events]


class BuildRequest(BaseModel):
    summaries: bool = True
    #: Write every scene's summary again (fork): ones typed by hand stay.
    rewrite: bool = False


@router.post("/assets/{asset_id}/continuity/build")
def build_continuity(
    asset_id: uuid.UUID, body: BuildRequest,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Scenes from the scripts picked in the cut's Transcript tab, placed by
    matching the transcript to their dialogue. People's edits are kept."""
    asset = _asset(db, asset_id, current_user, editor=True)
    version, transcript = _transcribed(db, asset)
    if transcript is None:
        raise HTTPException(status_code=409, detail="Transcribe this cut first (Transcript tab in the viewer).")
    ids = list(transcript.script_asset_ids or []) or ([str(transcript.script_asset_id)] if transcript.script_asset_id else [])
    if not ids:
        raise HTTPException(status_code=409, detail="Pick the scripts in this cut's Transcript tab first.")
    scripts = []
    for sid in ids[:6]:
        name, pages = load_script(db, asset.project_id, uuid.UUID(str(sid)), _script_pages)
        scripts.append({"id": str(sid), "name": name, "pages": pages})
    segments = list(transcript.segments or [])
    mf = db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
    duration = float(getattr(mf, "duration_seconds", None) or max((float(s.get("end") or 0) for s in segments), default=0.0))
    info: dict = {}
    rows = continuity.build(scripts, segments, duration, clips=_cut_clips(db, asset), info=info)
    if not any(r["script_index"] == 0 for r in rows):
        raise HTTPException(status_code=422, detail="No scene headings (INT. / EXT.) found in the first script.")

    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    if not isinstance(doc, ContinuityDoc):
        doc = None
    before = {r["key"]: r for r in (doc.rows if doc else [])}
    if not body.rewrite:
        for r in rows:
            if before.get(r["key"], {}).get("summary"):
                r["summary"] = before[r["key"]]["summary"]
    if body.summaries and ai.enabled():
        todo = [r for r in rows if not r.get("summary") and r["text"] and not r.get("of")]
        # The cut's own words, clips and notes for each scene, with the script.
        context = continuity.cut_context(rows, segments, _cut_clips(db, asset), (doc.edits or {}) if doc else {})
        try:
            for k, line in continuity.write_summaries(todo, context).items():
                next(r for r in rows if r["key"] == k)["summary"] = line
        except ai.AiError as err:
            raise HTTPException(status_code=502, detail=str(err))
    # A scene's later parts say what its first does.
    firsts = {r["key"]: r for r in rows if not r.get("of")}
    for r in rows:
        if r.get("of") and not r.get("summary") and firsts.get(r["of"], {}).get("summary"):
            r["summary"] = firsts[r["of"]]["summary"]
    for r in rows:
        r["text"] = r["text"][:700]
    if doc is not None and doc.version_id and doc.version_id != version.id and doc.rows:
        old_v = db.query(AssetVersion).filter(AssetVersion.id == doc.version_id).first()
        db.add(ContinuityVersion(
            asset_id=asset.id, project_id=asset.project_id, version_id=doc.version_id,
            version_number=getattr(old_v, "version_number", None), rows=doc.rows, edits=doc.edits or {},
            scripts=doc.scripts or [], built_at=doc.built_at,
        ))
    if doc is None:
        doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, edits={})
        db.add(doc)
    # What was worked out in the script's breakdown before there was footage
    # (summaries, story days, notes) fills what this continuity hasn't got.
    from .script_breakdown import carry_into

    doc.edits = carry_into(db, asset.project_id, scripts, rows, doc.edits or {})
    doc.version_id = version.id
    doc.rows = rows
    doc.scripts = [{"id": s["id"], "name": s["name"]} for s in scripts]
    doc.built_at = datetime.now(timezone.utc)
    db.commit()
    return {**_body(db, asset, doc), "placed_by": info}


class RowEdit(BaseModel):
    key: str = Field(min_length=1, max_length=600)
    summary: Optional[str] = Field(default=None, max_length=500)
    story_day: Optional[str] = Field(default=None, max_length=40)
    notes: Optional[str] = Field(default=None, max_length=2000)
    status: Optional[str] = Field(default=None, max_length=20)
    #: The scene's thumbnail: seconds into the cut ("" for the default).
    thumb_t: Optional[str] = Field(default=None, max_length=20)
    #: The scene on the scene list this row is (fork): "<script id>::<key>",
    #: "" to undo. Its number, heading, summary and story day show.
    scene_ref: Optional[str] = Field(default=None, max_length=700)
    #: Keep a summary or story day to this cut (fork); by default they go to
    #: the scene list, for every cut built from the script.
    this_cut_only: bool = False
    #: Everything shown is editable (fork): the scene's number, heading,
    #: day/night and characters, over what the script said.
    number: Optional[str] = Field(default=None, max_length=40)
    heading: Optional[str] = Field(default=None, max_length=300)
    dn: Optional[str] = Field(default=None, max_length=40)
    characters: Optional[str] = Field(default=None, max_length=600)


@router.patch("/assets/{asset_id}/continuity/rows")
def edit_row(
    asset_id: uuid.UUID, body: RowEdit,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    asset = _asset(db, asset_id, current_user, editor=True)
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    if not isinstance(doc, ContinuityDoc):
        raise HTTPException(status_code=404, detail="Build the continuity first")
    if body.key.startswith(continuity.GROUPS_KEY[0]):
        raise HTTPException(status_code=422, detail="Not a scene")
    if body.status is not None and body.status not in STATUSES + ("",):
        raise HTTPException(status_code=422, detail="Unknown status")
    if body.thumb_t:
        try:
            body.thumb_t = f"{max(0.0, float(body.thumb_t)):.2f}"
        except ValueError:
            raise HTTPException(status_code=422, detail="A thumbnail is a time in seconds")
    edits = dict(doc.edits or {})
    e = dict(edits.get(body.key, {}))
    # A summary or story day goes to the scene list (fork), for every cut
    # built from the script: the scene this row is matched to by hand, else
    # its own scene in its script.
    to_list: dict = {}
    if not body.this_cut_only:
        from .script_breakdown import _save as save_list, list_key

        row = next((r for r in doc.rows or [] if r.get("key") == body.key), None)
        ref = body.scene_ref if body.scene_ref is not None else e.get("scene_ref")
        target = None
        if ref and "::" in ref:
            target = tuple(ref.split("::", 1))
        elif row is not None and isinstance(row.get("script_index"), int) and row["script_index"] < len(doc.scripts or []):
            k = list_key(body.key)
            if k:
                target = (str(doc.scripts[row["script_index"]].get("id")), k)
        if target:
            for f in ("summary", "story_day"):
                v = getattr(body, f)
                if v is not None:
                    to_list[f] = v
                    setattr(body, f, None)
                    e.pop(f, None)
            if to_list:
                save_list(db, asset.project_id, uuid.UUID(target[0]),
                          {target[1]: {**to_list, **({"summary_by": ""} if "summary" in to_list else {})}})
    # Matched by hand to a scene on the scene list (fork): its number and
    # heading as the list had them, for when the list hasn't changed them;
    # the list's own edits show over these.
    if body.scene_ref is not None:
        for f in ("number", "heading"):
            v = getattr(body, f)
            setattr(body, f, None)
            if body.scene_ref.strip() and v and v.strip():
                e["ref_" + f] = v.strip()
            else:
                e.pop("ref_" + f, None)
    for f in ("summary", "story_day", "notes", "status", "thumb_t", "number", "heading", "dn", "characters", "scene_ref"):
        v = getattr(body, f)
        if v is not None:
            if v.strip():
                e[f] = v.strip()
            else:
                e.pop(f, None)
    edits[body.key] = e
    doc.edits = edits
    db.commit()
    return {"key": body.key, "edit": {**e, **{k: v.strip() for k, v in to_list.items() if v.strip()}},
            "to_list": sorted(to_list)}



@router.get("/assets/{asset_id}/continuity/versions")
def continuity_versions(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Which video each Continuity build is of (fork; the Review viewer's
    Tools menu): the current one's version id (null: none built), and the
    older builds with their version numbers, newest first. Light: no rows."""
    asset = _asset(db, asset_id, current_user)
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    doc = doc if isinstance(doc, ContinuityDoc) else None
    rows = (
        db.query(ContinuityVersion).filter(ContinuityVersion.asset_id == asset.id)
        .order_by(ContinuityVersion.built_at.desc()).limit(100).all()
    )
    return {
        "current": str(doc.version_id) if doc and doc.version_id else None,
        "history": [{"id": str(v.id), "version_number": v.version_number} for v in rows if isinstance(v, ContinuityVersion)],
    }


@router.get("/assets/{asset_id}/continuity/history")
def continuity_history(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user)
    rows = (
        db.query(ContinuityVersion).filter(ContinuityVersion.asset_id == asset.id)
        .order_by(ContinuityVersion.built_at.desc()).limit(100).all()
    )
    return [{"id": str(v.id), "version_number": v.version_number,
             "built_at": v.built_at.isoformat() if v.built_at else None,
             "scenes": len(v.rows or [])} for v in rows]


@router.get("/continuity-history/{history_id}")
def continuity_history_entry(history_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    v = db.query(ContinuityVersion).filter(ContinuityVersion.id == history_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="Not found")
    asset = _asset(db, v.asset_id, current_user)
    edits = v.edits or {}
    return {
        "rows": [{**{k: x for k, x in r.items() if k != "text"}, "edit": edits.get(r["key"], {}), "was": None} for r in v.rows or []],
        "built_at": v.built_at.isoformat() if v.built_at else None,
        "scripts": v.scripts or [], "version_id": str(v.version_id) if v.version_id else None,
        "version_number": v.version_number, "can_build": False, "missing": None,
        "import": _import_info(db, asset), "ai": False, "compared_to": None,
    }


# ── Scenes of the cut's own (fork) ───────────────────────────────────────────
# Rows next to each other in the cut, combined into one scene with its own
# number: shots pulled from later scenes and cut together into a scene the
# script never had.


class GroupFields(BaseModel):
    number: Optional[str] = Field(default=None, max_length=40)
    heading: Optional[str] = Field(default=None, max_length=300)
    summary: Optional[str] = Field(default=None, max_length=500)
    story_day: Optional[str] = Field(default=None, max_length=40)
    notes: Optional[str] = Field(default=None, max_length=2000)


class GroupNew(GroupFields):
    keys: list[str] = Field(min_length=2, max_length=200)


def _groups_doc(db: Session, asset_id: uuid.UUID, current_user: User) -> ContinuityDoc:
    asset = _asset(db, asset_id, current_user, editor=True)
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    if not isinstance(doc, ContinuityDoc):
        raise HTTPException(status_code=404, detail="Build the continuity first")
    return doc


def _set(g: dict, body: GroupFields) -> None:
    for f in ("number", "heading", "summary", "story_day", "notes"):
        v = getattr(body, f)
        if v is not None:
            if v.strip():
                g[f] = v.strip()
            else:
                g.pop(f, None)


@router.post("/assets/{asset_id}/continuity/groups", status_code=201)
def combine_rows(asset_id: uuid.UUID, body: GroupNew, db: Session = Depends(get_db),
                 current_user: User = Depends(get_current_user)):
    doc = _groups_doc(db, asset_id, current_user)
    known = {r["key"] for r in (doc.rows or [])}
    keys = list(dict.fromkeys(body.keys))
    if len(keys) < 2 or any(k not in known for k in keys):
        raise HTTPException(status_code=422, detail="Pick two or more scenes of this continuity")
    edits = dict(doc.edits or {})
    groups = [g for g in (edits.get(continuity.GROUPS_KEY) or []) if not set(g.get("keys") or []) & set(keys)]
    g: dict = {"id": uuid.uuid4().hex[:12], "keys": keys}
    _set(g, body)
    groups.append(g)
    edits[continuity.GROUPS_KEY] = groups
    doc.edits = edits
    db.commit()
    return g


@router.patch("/assets/{asset_id}/continuity/groups/{group_id}")
def edit_group(asset_id: uuid.UUID, group_id: str, body: GroupFields, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    doc = _groups_doc(db, asset_id, current_user)
    edits = dict(doc.edits or {})
    groups = [dict(g) for g in (edits.get(continuity.GROUPS_KEY) or [])]
    g = next((x for x in groups if x.get("id") == group_id), None)
    if g is None:
        raise HTTPException(status_code=404, detail="That scene was uncombined")
    _set(g, body)
    edits[continuity.GROUPS_KEY] = groups
    doc.edits = edits
    db.commit()
    return g


@router.delete("/assets/{asset_id}/continuity/groups/{group_id}", status_code=204)
def uncombine(asset_id: uuid.UUID, group_id: str, db: Session = Depends(get_db),
              current_user: User = Depends(get_current_user)):
    doc = _groups_doc(db, asset_id, current_user)
    edits = dict(doc.edits or {})
    edits[continuity.GROUPS_KEY] = [g for g in (edits.get(continuity.GROUPS_KEY) or []) if g.get("id") != group_id]
    doc.edits = edits
    db.commit()


# ── The continuity sheet (fork) ─────────────────────────────────────────────
# GET  /assets/{id}/continuity/sheet           rows, shots, cast, progress
# POST /assets/{id}/continuity/sheet/propose   Claude proposes the rows (and describes them)
# POST /assets/{id}/continuity/sheet/describe  Claude describes these rows (or every empty one)
# POST /assets/{id}/continuity/sheet/stop      stop describing
# PUT  /assets/{id}/continuity/sheet           save the rows as the page has them


def _sheet_doc(db: Session, asset: Asset) -> Optional[ContinuityDoc]:
    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    return doc if isinstance(doc, ContinuityDoc) else None


def _sheet_body(db: Session, asset: Asset, doc: Optional[ContinuityDoc]) -> dict:
    from ..services import continuity_sheet as cs
    from ..tasks.conform_tasks import sheet_status

    sheet = ((doc.edits or {}).get(cs.SHEET_KEY) if doc else None) or {}
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    imp = imp if isinstance(imp, EditImport) else None
    newest = (db.query(AssetVersion).filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
              .order_by(AssetVersion.version_number.desc()).first())
    mf = db.query(MediaFile).filter(MediaFile.version_id == newest.id).first() if newest else None
    st = sheet_status(asset.id)
    import time as _time

    if st.get("state") in ("running", "queued", "stopping") and _time.time() - float(st.get("at") or 0) > 1800:
        st = {**st, "state": "stopped"}  # its worker went away
    version, transcript = _transcribed(db, asset)
    return {
        "rows": sheet.get("rows") or [],
        "shots": sheet.get("shots") or [],
        "shots_from": sheet.get("shots_from"),
        "cast": sheet.get("cast") or [],
        "script_scenes": sheet.get("script_scenes"),
        "proposed_at": sheet.get("proposed_at"),
        "version_id": str(newest.id) if newest else None,
        "duration": float(getattr(mf, "duration_seconds", None) or 0) or None,
        "timeline": ({"fps": imp.fps or 24, "start_frame": imp.start_frame or 0,
                      "offset": getattr(imp, "frame_offset", None) or 0} if imp else None),
        "has": {"aaf": imp is not None, "transcript": transcript is not None,
                "scripts": bool(transcript and (transcript.script_asset_ids or transcript.script_asset_id))},
        "job": st,
        "ai": ai.enabled(),
    }


@router.get("/assets/{asset_id}/continuity/sheet")
def get_sheet(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user)
    return _sheet_body(db, asset, _sheet_doc(db, asset))


class SheetJob(BaseModel):
    ids: Optional[list[str]] = None
    #: Describe again even cells Claude or the script already filled (not ones typed).
    force: bool = False


def _queue_sheet(db: Session, asset: Asset, mode: str, body: SheetJob) -> dict:
    from ..tasks.conform_tasks import continuity_sheet, set_sheet_status, sheet_status

    import time as _time

    st = sheet_status(asset.id)
    if st.get("state") in ("running", "queued") and _time.time() - float(st.get("at") or 0) < 1800:
        raise HTTPException(status_code=409, detail="Claude is already working on this continuity")
    set_sheet_status(asset.id, state="queued", step=None, done=0, total=0, error=None)
    continuity_sheet.apply_async(
        kwargs={"asset_id": str(asset.id), "mode": mode, "ids": [str(i)[:20] for i in (body.ids or [])][:500] or None,
                "force": bool(body.force)},
        queue="maintenance",
    )
    return _sheet_body(db, asset, _sheet_doc(db, asset))


@router.post("/assets/{asset_id}/continuity/sheet/propose", status_code=202)
def propose_sheet(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user, editor=True)
    return _queue_sheet(db, asset, "propose", SheetJob())


@router.post("/assets/{asset_id}/continuity/sheet/check-scripts", status_code=202)
def check_sheet_scripts(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Which script scenes are in the cut, omitted, reshot or new (fork),
    worked out again without touching the rows."""
    asset = _asset(db, asset_id, current_user, editor=True)
    return _queue_sheet(db, asset, "script", SheetJob())


@router.post("/assets/{asset_id}/continuity/sheet/describe", status_code=202)
def describe_sheet(asset_id: uuid.UUID, body: SheetJob, db: Session = Depends(get_db),
                   current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user, editor=True)
    if not ai.enabled():
        raise HTTPException(status_code=409, detail="Set up the API key on the server first")
    return _queue_sheet(db, asset, "describe", body)


@router.post("/assets/{asset_id}/continuity/sheet/stop")
def stop_sheet(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from ..tasks.conform_tasks import set_sheet_status, sheet_status

    asset = _asset(db, asset_id, current_user, editor=True)
    if sheet_status(asset.id).get("state") in ("running", "queued"):
        set_sheet_status(asset.id, state="stopping")
    return _sheet_body(db, asset, _sheet_doc(db, asset))


class SheetSave(BaseModel):
    rows: list[dict] = Field(default_factory=list, max_length=3000)


@router.put("/assets/{asset_id}/continuity/sheet")
def save_sheet(asset_id: uuid.UUID, body: SheetSave, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    import copy

    from sqlalchemy.orm.attributes import flag_modified

    from ..services import continuity_sheet as cs

    asset = _asset(db, asset_id, current_user, editor=True)
    doc = _sheet_doc(db, asset)
    if doc is None:
        doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, edits={}, rows=[], scripts=[])
        db.add(doc)
    sheet = copy.deepcopy((doc.edits or {}).get(cs.SHEET_KEY) or {})
    body_ = _sheet_body(db, asset, doc)
    sheet["rows"] = cs.clean_rows(body.rows, sheet.get("rows") or [], body_.get("duration"))
    doc.edits = {**(doc.edits or {}), cs.SHEET_KEY: sheet}
    flag_modified(doc, "edits")
    db.commit()  # open pages hear of it through the collab middleware
    return _sheet_body(db, asset, doc)
