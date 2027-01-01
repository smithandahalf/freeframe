"""Tracker links (fork): the VFX list, music cue sheet and titles of a
project, in tabs, on one link for people outside it.

In the app (project editors):
GET    /projects/{id}/tracker-links              the project's links
POST   /projects/{id}/tracker-links              a new one
PATCH  /tracker-links/{lid}                      change it (passwords, tabs, …)
DELETE /tracker-links/{lid}                      delete it
GET    /projects/{id}/tracker-collaborators      everyone who joined a link
PATCH  /tracker-collaborators/{cid}              allow / stop editing, revoke
GET    /projects/{id}/tracker-changes            the change log

On the link (no sign-in; a session header after joining):
GET    /tl/{token}                               what the link shows, and who I am
POST   /tl/{token}/join                          name (+ password, + edit password)
GET    /tl/{token}/vfx | /cues | /titles | /cuts
GET    /tl/{token}/cuts/{cut}/vfx | /cues        an older cut, if the link allows
PATCH  /tl/{token}/vfx/{shot_id}                 editors
PATCH  /tl/{token}/cues/{cue_id}                 editors
PUT    /tl/{token}/titles                        editors

The session is a random token the browser keeps (X-Tracker-Session); only
its sha256 is stored. Viewers see notes, licence status and the project's
own columns only if the link says so; editors always do.
"""
from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset
from ..models.editorial import EditImport, EditImportSnapshot, MusicSource, VfxShotInfo
from ..models.project import Project, ProjectRole
from ..models.tracker_link import TrackerChange, TrackerCollaborator, TrackerLink
from ..models.user import User
from ..services.auth_service import hash_password, verify_password
from ..services.permissions import require_project_role
from ..services.tracker_log import Who, log_change
from . import editorial, titles

router = APIRouter(tags=["tracker-links"])


def _hash_session(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _link_body(link: TrackerLink, asset_name: str | None = None) -> dict:
    return {
        "id": str(link.id), "token": link.token, "title": link.title,
        "asset_id": str(link.asset_id) if link.asset_id else None, "asset_name": asset_name,
        "include_vfx": link.include_vfx, "include_music": link.include_music, "include_titles": link.include_titles,
        "include_continuity": bool(getattr(link, "include_continuity", False)),
        "include_adr": bool(getattr(link, "include_adr", False)),
        "include_changes": bool(getattr(link, "include_changes", False)),
        "include_cutlist": bool(getattr(link, "include_cutlist", False)),
        "include_transcript": bool(getattr(link, "include_transcript", False)),
        "show_notes": link.show_notes, "allow_history": link.allow_history,
        "allow_previews": bool(getattr(link, "allow_previews", False)),
        "allow_cut": bool(getattr(link, "allow_cut", False)),
        "allow_design": bool(getattr(link, "allow_design", False)),
        "has_password": bool(link.view_password_hash), "edit_enabled": link.edit_enabled,
        "edit_tabs": edit_tabs_of(link),
        "has_edit_password": bool(link.edit_password_hash), "enabled": link.enabled,
        "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        "created_at": link.created_at.isoformat() if link.created_at else None,
    }


# ── In the app ──────────────────────────────────────────────────────────────


class LinkIn(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    asset_id: Optional[uuid.UUID] = None
    #: True: always the newest cut (asset_id ignored).
    latest_cut: Optional[bool] = None
    include_vfx: Optional[bool] = None
    include_music: Optional[bool] = None
    include_titles: Optional[bool] = None
    include_continuity: Optional[bool] = None
    include_adr: Optional[bool] = None
    include_changes: Optional[bool] = None
    include_cutlist: Optional[bool] = None
    include_transcript: Optional[bool] = None
    show_notes: Optional[bool] = None
    allow_history: Optional[bool] = None
    allow_previews: Optional[bool] = None
    allow_cut: Optional[bool] = None
    allow_design: Optional[bool] = None
    #: "" removes it.
    password: Optional[str] = Field(default=None, max_length=200)
    edit_enabled: Optional[bool] = None
    #: The tabs editors may change (fork); every editable tab when all are given.
    edit_tabs: Optional[list[str]] = Field(default=None, max_length=10)
    edit_password: Optional[str] = Field(default=None, max_length=200)
    enabled: Optional[bool] = None
    expires_at: Optional[datetime] = None


#: Tabs a link's editors can change (fork).
EDIT_TABS = ("vfx", "music", "titles", "adr")


def edit_tabs_of(link: TrackerLink) -> list[str]:
    """The tabs editors may change: all of them unless the link says which."""
    tabs = getattr(link, "edit_tabs", None)
    return list(EDIT_TABS) if tabs is None else [t for t in EDIT_TABS if t in tabs]


def _apply(db: Session, link: TrackerLink, body: LinkIn) -> None:
    for f in ("title", "include_vfx", "include_music", "include_titles", "include_continuity", "include_adr", "include_changes",
              "include_cutlist", "include_transcript", "show_notes", "allow_history",
              "allow_previews", "allow_cut", "allow_design", "edit_enabled", "enabled", "expires_at"):
        v = getattr(body, f)
        if v is not None:
            setattr(link, f, v.strip() if isinstance(v, str) else v)
    if body.edit_tabs is not None:
        tabs = [t for t in EDIT_TABS if t in set(body.edit_tabs)]
        if len(tabs) != len(set(body.edit_tabs)):
            raise HTTPException(status_code=422, detail="Only VFX, music, titles and ADR can be edited")
        link.edit_tabs = None if len(tabs) == len(EDIT_TABS) else tabs
    if body.latest_cut:
        link.asset_id = None
    elif body.asset_id is not None:
        a = db.query(Asset).filter(Asset.id == body.asset_id, Asset.deleted_at.is_(None)).first()
        if a is None or a.project_id != link.project_id:
            raise HTTPException(status_code=404, detail="That video isn't in this project")
        link.asset_id = a.id
    if body.password is not None:
        link.view_password_hash = hash_password(body.password) if body.password else None
    if body.edit_password is not None:
        link.edit_password_hash = hash_password(body.edit_password) if body.edit_password else None
    if link.edit_enabled and not link.edit_password_hash:
        raise HTTPException(status_code=422, detail="Set an edit password to let people edit")


def _auto_previews(db: Session, link: TrackerLink) -> None:
    """A link that plays VFX shots: get its cut's clips ready now."""
    if link.enabled and link.include_vfx and getattr(link, "allow_previews", False):
        from ..services import vfx_previews
        asset = _cut_asset(db, link)
        if asset is not None:
            vfx_previews.auto(db, asset)


def _owned(db: Session, link_id: uuid.UUID, user: User) -> TrackerLink:
    link = db.query(TrackerLink).filter(TrackerLink.id == link_id).first()
    if link is None:
        raise HTTPException(status_code=404, detail="Link not found")
    require_project_role(db, link.project_id, user, ProjectRole.editor)
    return link


def _asset_names(db: Session, ids: set) -> dict:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {a.id: a.name for a in db.query(Asset).filter(Asset.id.in_(list(ids))).all()}


@router.get("/projects/{project_id}/tracker-links")
def list_links(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    links = db.query(TrackerLink).filter(TrackerLink.project_id == project_id).order_by(TrackerLink.created_at.desc()).all()
    names = _asset_names(db, {l.asset_id for l in links})
    return [_link_body(l, names.get(l.asset_id)) for l in links]


@router.post("/projects/{project_id}/tracker-links", status_code=201)
def create_link(
    project_id: uuid.UUID, body: LinkIn,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    link = TrackerLink(
        project_id=project_id, token=secrets.token_urlsafe(24), title="Trackers",
        include_vfx=True, include_music=True, include_titles=False, include_continuity=False, include_adr=False, show_notes=False, allow_history=False, allow_previews=False,
        edit_enabled=False, enabled=True, created_by=current_user.id,
    )
    _apply(db, link, body)
    db.add(link)
    db.commit()
    db.refresh(link)
    _auto_previews(db, link)
    return _link_body(link)


@router.patch("/tracker-links/{link_id}")
def update_link(link_id: uuid.UUID, body: LinkIn, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    link = _owned(db, link_id, current_user)
    _apply(db, link, body)
    db.commit()
    _auto_previews(db, link)
    return _link_body(link)


@router.delete("/tracker-links/{link_id}", status_code=204)
def delete_link(link_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    link = _owned(db, link_id, current_user)
    db.delete(link)
    db.commit()


@router.get("/projects/{project_id}/tracker-collaborators")
def list_collaborators(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    rows = (
        db.query(TrackerCollaborator, TrackerLink)
        .join(TrackerLink, TrackerLink.id == TrackerCollaborator.link_id)
        .filter(TrackerLink.project_id == project_id)
        .order_by(TrackerCollaborator.last_seen_at.desc())
        .all()
    )
    return [
        {
            "id": str(c.id), "name": c.name, "can_edit": c.can_edit, "revoked": c.revoked, "edits": c.edits,
            "link_id": str(l.id), "link_title": l.title,
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "last_seen_at": c.last_seen_at.isoformat() if c.last_seen_at else None,
        }
        for c, l in rows
    ]


class CollaboratorIn(BaseModel):
    can_edit: Optional[bool] = None
    revoked: Optional[bool] = None


@router.patch("/tracker-collaborators/{collab_id}")
def update_collaborator(
    collab_id: uuid.UUID, body: CollaboratorIn,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    c = db.query(TrackerCollaborator).filter(TrackerCollaborator.id == collab_id).first()
    if c is None:
        raise HTTPException(status_code=404, detail="Not found")
    link = _owned(db, c.link_id, current_user)
    if body.can_edit is not None:
        c.can_edit = body.can_edit and link.edit_enabled
    if body.revoked is not None:
        c.revoked = body.revoked
    db.commit()
    return {"id": str(c.id), "can_edit": c.can_edit, "revoked": c.revoked}


@router.get("/projects/{project_id}/tracker-changes")
def list_changes(
    project_id: uuid.UUID, area: Optional[str] = None, limit: int = 300,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    membership = require_project_role(db, project_id, current_user, ProjectRole.viewer)
    q = db.query(TrackerChange).filter(TrackerChange.project_id == project_id)
    if area in ("vfx", "music", "titles"):
        q = q.filter(TrackerChange.area == area)
    rows = q.order_by(TrackerChange.created_at.desc()).limit(max(1, min(limit, 2000))).all()
    seen = set()

    def offer(row):
        key = (row.area, row.target, row.field)
        first = key not in seen
        seen.add(key)
        return (first and membership.role in (ProjectRole.owner, ProjectRole.editor)
                and _restorable(row))

    return [
        {
            "can_restore": offer(r), "id": str(r.id), "area": r.area, "target": r.target, "field": r.field, "old": r.old, "new": r.new,
            "who": r.who, "guest": r.collaborator_id is not None,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]


def _restorable(row: TrackerChange) -> bool:
    # The historical log clips values and keys. Never replay a possibly
    # truncated value, a per-cue field, a title summary or a custom column.
    return bool(row.target and row.created_at and row.old != row.new
                and max(len(row.old), len(row.new)) < 5000
                and ((row.area == "vfx" and len(row.target) <= 200 and row.field in editorial.VFX_FIELDS)
                     or (row.area == "music" and len(row.target) < 500 and row.field in editorial.SOURCE_FIELDS)))


@router.post("/projects/{project_id}/tracker-changes/{change_id}/undo")
def undo_change(
    project_id: uuid.UUID, change_id: uuid.UUID,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Restore one shared field as a fresh, reversible edit."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    change = db.query(TrackerChange).filter(
        TrackerChange.project_id == project_id, TrackerChange.id == change_id,
    ).first()
    if not change:
        raise HTTPException(status_code=404, detail="Change not found")
    if not _restorable(change):
        raise HTTPException(status_code=422, detail="This entry is for reference only")
    model, key = ((VfxShotInfo, VfxShotInfo.shot_id) if change.area == "vfx"
                  else (MusicSource, MusicSource.source_name))
    row = db.query(model).filter(
        model.project_id == project_id, key == change.target,
    ).populate_existing().with_for_update().first()
    # Guard against A → B → A, including ambiguous timestamp ties.
    newer = db.query(TrackerChange.id).filter(
        TrackerChange.project_id == project_id, TrackerChange.area == change.area,
        TrackerChange.target == change.target, TrackerChange.field == change.field,
        TrackerChange.id != change.id, TrackerChange.created_at >= change.created_at,
    ).first()
    if newer or row is None or getattr(row, change.field) != change.new:
        raise HTTPException(status_code=409, detail="This field has changed. Refresh history before undoing.")
    setattr(row, change.field, change.old)
    log_change(db, project_id, change.area, change.target, change.field,
               change.new, change.old, Who.member(current_user))
    db.commit()
    return {"restored": True}


# ── On the link ─────────────────────────────────────────────────────────────


def _open_link(db: Session, token: str) -> TrackerLink:
    link = db.query(TrackerLink).filter(TrackerLink.token == token).first()
    if link is None or not link.enabled:
        raise HTTPException(status_code=404, detail="This link isn't active")
    if link.expires_at and link.expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=410, detail="This link has expired")
    return link


def _session(db: Session, link: TrackerLink, session: Optional[str]) -> Optional[TrackerCollaborator]:
    if not session:
        return None
    c = db.query(TrackerCollaborator).filter(TrackerCollaborator.session_hash == _hash_session(session)).first()
    if c is None or c.link_id != link.id or c.revoked:
        return None
    c.last_seen_at = datetime.now(timezone.utc)
    return c


def _viewer(db: Session, token: str, session: Optional[str]) -> tuple[TrackerLink, Optional[TrackerCollaborator]]:
    link = _open_link(db, token)
    me = _session(db, link, session)
    if link.view_password_hash and me is None:
        raise HTTPException(status_code=401, detail="Enter the link's password")
    db.commit()
    return link, me


def _editor(db: Session, token: str, session: Optional[str], tab: Optional[str] = None) -> tuple[TrackerLink, TrackerCollaborator]:
    link, me = _viewer(db, token, session)
    if me is None or not me.can_edit or not link.edit_enabled:
        raise HTTPException(status_code=403, detail="Ask for edit access first")
    if tab is not None and tab not in edit_tabs_of(link):
        raise HTTPException(status_code=403, detail="This tab is view only on this link")
    return link, me


def _who(link: TrackerLink, me: TrackerCollaborator) -> Who:
    return Who(name=f"{me.name} (guest, {link.title or 'tracker link'})"[:200], collaborator_id=me.id)


def _cut_asset(db: Session, link: TrackerLink) -> Optional[Asset]:
    if link.asset_id:
        return db.query(Asset).filter(Asset.id == link.asset_id, Asset.deleted_at.is_(None)).first()
    # The project's current cut (fork): set by hand, else the newest version's.
    try:
        cid = editorial.current_cut_id(db, link.project_id)
    except Exception:  # noqa: BLE001 - fall back to the newest import
        cid = None
    if cid:
        hit = db.query(Asset).filter(Asset.id == uuid.UUID(cid), Asset.deleted_at.is_(None)).first()
        if isinstance(hit, Asset):
            return hit
    snap = (
        db.query(EditImportSnapshot)
        .join(Asset, Asset.id == EditImportSnapshot.asset_id)
        .filter(EditImportSnapshot.project_id == link.project_id, Asset.deleted_at.is_(None))
        .order_by(EditImportSnapshot.created_at.desc())
        .first()
    )
    if snap is None:
        imp = db.query(EditImport).filter(EditImport.project_id == link.project_id).order_by(EditImport.updated_at.desc()).first()
        aid = imp.asset_id if imp else None
    else:
        aid = snap.asset_id
    return db.query(Asset).filter(Asset.id == aid, Asset.deleted_at.is_(None)).first() if aid else None


def _ready_media(db: Session, asset: Asset, version_id=None):
    from ..models.asset import AssetVersion, MediaFile, ProcessingStatus
    q = (
        db.query(MediaFile)
        .join(AssetVersion, AssetVersion.id == MediaFile.version_id)
        .filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None),
                AssetVersion.processing_status == ProcessingStatus.ready)
    )
    if version_id:
        q = q.filter(AssetVersion.id == version_id)
    return q.order_by(AssetVersion.version_number.desc()).first()


def _tc_frames(tc: str | None, fps: float) -> Optional[int]:
    import re as _re
    m = _re.match(r"^(\d{1,2})[:;](\d{2})[:;](\d{2})[:;](\d{2})$", (tc or "").strip())
    if not m:
        return None
    n = round(fps) or 24
    h, mi, se, fr = (int(x) for x in m.groups())
    return ((h * 60 + mi) * 60 + se) * n + fr


def shot_clock(db: Session, asset: Asset, media_file, summary: dict | None) -> dict:
    """How AAF frames map to seconds of this video, the same way the
    project's own tracker does it: the file's start timecode when it's near
    the AAF's (else the AAF's start), plus the cut's saved picture-sync
    offset."""
    from .frames import source_timecode
    imp_start = int((summary or {}).get("start_frame") or 0)
    fps = float(getattr(media_file, "fps", None) or (summary or {}).get("fps") or 24)
    start = imp_start
    try:
        tc = source_timecode(db, asset, media_file).get("start_tc") if media_file is not None else None
        f = _tc_frames(tc, fps)
        if f is not None and abs(f - imp_start) <= fps * 10:
            start = f
    except Exception:  # noqa: BLE001 - fall back to the AAF's start
        pass
    return {"start": start, "fps": fps, "offset": int((summary or {}).get("frame_offset") or 0)}


def _with_times(payload: dict, clock: dict) -> dict:
    """Each shot gets the seconds the master tracker would use: its first
    frame (half a frame in), its end, and where its still is taken."""
    f = 1 / clock["fps"]
    def sec(frame):
        return max(0.0, (frame - clock["start"]) / clock["fps"]) + clock["offset"] * f
    for s in payload.get("shots") or []:
        a, b = sec(s["record_in"]), sec(s["record_out"])
        s["start_t"], s["end_t"] = round(a + f / 2, 4), round(b, 4)
        s["still_t"] = round(min(b, a + 0.5), 3)
    return payload


def _private(link: TrackerLink, me: Optional[TrackerCollaborator]) -> bool:
    return link.show_notes or bool(me and me.can_edit and link.edit_enabled)


def _strip_vfx(payload: dict, private: bool) -> dict:
    payload = dict(payload)
    payload["shots"] = [
        {**s, **({} if private else {"notes": "", "extra": {}})} for s in payload.get("shots") or [] if not s.get("hidden")
    ]
    if not private:
        payload["columns"] = []
    payload.pop("changes", None) if not private else None
    return payload


def _strip_cues(payload: dict, private: bool) -> dict:
    payload = dict(payload)
    payload["cues"] = [
        {**c, **({} if private else {"notes": "", "license_status": ""})} for c in payload.get("cues") or [] if not c.get("hidden")
    ]
    payload["hidden"] = []
    payload.pop("changes", None) if not private else None
    return payload


@router.get("/tl/{token}", dependencies=[Depends(rate_limit("tracker_link", 120, 60))])
def link_info(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link = _open_link(db, token)
    me = _session(db, link, x_tracker_session)
    db.commit()
    project = db.query(Project).filter(Project.id == link.project_id).first()
    asset = _cut_asset(db, link)
    locked = bool(link.view_password_hash) and me is None
    return {
        "title": link.title, "project_name": getattr(project, "name", "") or "",
        "tabs": [t for t, on in (("vfx", link.include_vfx), ("music", link.include_music), ("titles", link.include_titles),
                                         ("continuity", bool(getattr(link, "include_continuity", False))),
                                         ("adr", bool(getattr(link, "include_adr", False))),
                                         ("changes", bool(getattr(link, "include_changes", False))),
                                         ("cutlist", bool(getattr(link, "include_cutlist", False))),
                                         ("transcript", bool(getattr(link, "include_transcript", False)))) if on],
        "requires_password": locked, "edit_enabled": link.edit_enabled, "allow_history": link.allow_history,
        "allow_previews": bool(getattr(link, "allow_previews", False)) and link.include_vfx,
        "allow_cut": bool(getattr(link, "allow_cut", False)) and (link.include_music or bool(getattr(link, "include_continuity", False))
                                                                  or bool(getattr(link, "include_adr", False))),
        "allow_design": bool(getattr(link, "allow_design", False)) and link.include_titles,
        "cut": None if locked or asset is None else {"asset_id": str(asset.id), "name": asset.name},
        "me": None if me is None else {"name": me.name, "can_edit": me.can_edit and link.edit_enabled},
        "edit_tabs": edit_tabs_of(link),
    }


class JoinIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    password: Optional[str] = Field(default=None, max_length=200)
    edit_password: Optional[str] = Field(default=None, max_length=200)


@router.post("/tl/{token}/join", dependencies=[Depends(rate_limit("tracker_link_join", 10, 60))])
def join(token: str, body: JoinIn, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """Join with a name: the link's password if it has one, and the edit
    password to edit. Asking again with the edit password upgrades a
    session that was viewing."""
    link = _open_link(db, token)
    edit_ok = bool(body.edit_password) and link.edit_enabled and bool(link.edit_password_hash) \
        and verify_password(body.edit_password, link.edit_password_hash)
    if body.edit_password and not edit_ok:
        raise HTTPException(status_code=403, detail="That edit password isn't right")
    if link.view_password_hash and not edit_ok:
        if not body.password or not verify_password(body.password, link.view_password_hash):
            raise HTTPException(status_code=403, detail="That password isn't right")
    me = _session(db, link, x_tracker_session)
    session = None
    if me is None:
        session = secrets.token_urlsafe(32)
        me = TrackerCollaborator(link_id=link.id, name=body.name.strip(), session_hash=_hash_session(session),
                                 can_edit=edit_ok, revoked=False, edits=0)
        db.add(me)
    else:
        me.name = body.name.strip()
        me.can_edit = me.can_edit or edit_ok
    db.commit()
    return {"session": session, "name": me.name, "can_edit": me.can_edit}


@router.get("/tl/{token}/vfx")
def link_vfx(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, me = _viewer(db, token, x_tracker_session)
    if not link.include_vfx:
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        return {"import": None, "shots": [], "columns": [], "handles": 8}
    payload = _strip_vfx(editorial.vfx_payload(db, asset), _private(link, me))
    return _with_times(payload, shot_clock(db, asset, _ready_media(db, asset), payload.get("import")))


@router.get("/tl/{token}/cues")
def link_cues(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, me = _viewer(db, token, x_tracker_session)
    if not link.include_music:
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        return {"import": None, "cues": [], "hidden": []}
    payload = editorial.cue_payload(db, asset)
    # Each cue's seconds in the video, as the VFX tab works them out: what
    # its thumbnail and the quick look use.
    try:
        clock = shot_clock(db, asset, _ready_media(db, asset), payload.get("import"))
        f = 1 / clock["fps"]
        for c in payload.get("cues") or []:
            a = max(0.0, (c["record_in"] - clock["start"]) / clock["fps"]) + clock["offset"] * f
            b = max(0.0, (c["record_out"] - clock["start"]) / clock["fps"]) + clock["offset"] * f
            c["start_t"], c["end_t"] = round(a + f / 2, 4), round(b, 4)
            c["still_t"] = c.get("thumb_t") if c.get("thumb_t") is not None else round(min(b, a + 1.0), 3)
    except Exception:  # noqa: BLE001 - the list still shows
        pass
    return _strip_cues(payload, _private(link, me))


def link_continuity_body(db: Session, asset: Asset, private: bool) -> dict:
    """The cut's continuity as a link shows it: read only; notes only
    where the link shows notes."""
    from ..models.continuity import ContinuityDoc
    from . import continuity

    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    body = continuity._body(db, asset, doc if isinstance(doc, ContinuityDoc) else None)
    if not private:
        body["rows"] = [{**r, "edit": {k: v for k, v in (r.get("edit") or {}).items() if k != "notes"}} for r in body["rows"]]
    body.update(can_build=False, ai=False, compared_to=None, missing=None if body["rows"] else body.get("missing"))
    return body


@router.get("/tl/{token}/continuity")
def link_continuity(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_continuity", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        return {"rows": [], "import": None, "scripts": [], "built_at": None}
    return link_continuity_body(db, asset, _private(link, me))


@router.get("/tl/{token}/adr")
def link_adr(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """The cut's ADR list as a link shows it: read only; notes only where
    the link shows notes."""
    from . import adr

    link, me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_adr", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        return {"lines": [], "cut": None}
    private = _private(link, me)
    return {"lines": [adr.row(x, private) for x in adr.lines_for(db, asset.id)],
            "cut": {"asset_id": str(asset.id), "name": asset.name}}


class LinkAdrEdit(BaseModel):
    character: Optional[str] = Field(default=None, max_length=200)
    actor: Optional[str] = Field(default=None, max_length=200)
    line: Optional[str] = Field(default=None, max_length=4000)
    reason: Optional[str] = Field(default=None, max_length=20)
    scene: Optional[str] = Field(default=None, max_length=300)
    status: Optional[str] = Field(default=None, max_length=20)
    priority: Optional[str] = Field(default=None, max_length=10)
    notes: Optional[str] = Field(default=None, max_length=4000)


@router.patch("/tl/{token}/adr/{line_id}")
def link_edit_adr(
    token: str, line_id: uuid.UUID, body: LinkAdrEdit,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    """An ADR line's details, edited on a link (fork): status, notes, actor
    and the like; never where it sits in the cut."""
    from . import adr
    from ..models.adr import AdrLine

    link, me = _editor(db, token, x_tracker_session, "adr")
    if not getattr(link, "include_adr", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    x = db.query(AdrLine).filter(AdrLine.id == line_id).first()
    if asset is None or x is None or x.asset_id != asset.id:
        raise HTTPException(status_code=404, detail="That line isn't on this link")
    adr.apply(x, adr.LineIn(**body.model_dump(exclude_unset=True)))
    me.edits += 1
    db.commit()
    return adr.row(x, _private(link, me))


@router.get("/tl/{token}/titles")
def link_titles(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, _me = _viewer(db, token, x_tracker_session)
    if not link.include_titles:
        raise HTTPException(status_code=404, detail="Not on this link")
    return titles._body(titles._list(db, link.project_id))


def _history_snap(db: Session, link: TrackerLink, cut_id: uuid.UUID) -> tuple[EditImportSnapshot, Asset]:
    if not link.allow_history:
        raise HTTPException(status_code=403, detail="This link doesn't show older cuts")
    snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == cut_id).first()
    if snap is None or snap.project_id != link.project_id:
        raise HTTPException(status_code=404, detail="That cut isn't here")
    asset = db.query(Asset).filter(Asset.id == snap.asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="That cut isn't here")
    return snap, asset


@router.get("/tl/{token}/cuts")
def link_cuts(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, _me = _viewer(db, token, x_tracker_session)
    if not link.allow_history:
        return []
    rows = (
        db.query(EditImportSnapshot, Asset.name)
        .join(Asset, Asset.id == EditImportSnapshot.asset_id)
        .filter(EditImportSnapshot.project_id == link.project_id, Asset.deleted_at.is_(None))
        .order_by(EditImportSnapshot.created_at.desc())
        .limit(100)
        .all()
    )
    return [editorial._snap_info(s, n or "") for s, n in rows]


@router.get("/tl/{token}/cuts/{cut_id}/vfx")
def link_cut_vfx(token: str, cut_id: uuid.UUID, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, me = _viewer(db, token, x_tracker_session)
    snap, asset = _history_snap(db, link, cut_id)
    payload = _strip_vfx(editorial.history_vfx_payload(db, snap, asset), _private(link, me))
    return _with_times(payload, shot_clock(db, asset, _ready_media(db, asset, snap.version_id), payload.get("import")))


@router.get("/tl/{token}/cuts/{cut_id}/cues")
def link_cut_cues(token: str, cut_id: uuid.UUID, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    link, me = _viewer(db, token, x_tracker_session)
    snap, asset = _history_snap(db, link, cut_id)
    return _strip_cues(editorial.history_cue_payload(db, snap, asset), _private(link, me))


class LinkVfxEdit(BaseModel):
    description: Optional[str] = Field(default=None, max_length=5000)
    status: Optional[str] = Field(default=None, max_length=50)
    vendor: Optional[str] = Field(default=None, max_length=200)
    due_date: Optional[str] = Field(default=None, pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    notes: Optional[str] = Field(default=None, max_length=5000)
    handles: Optional[int] = Field(default=None, ge=-1, le=500)
    extra: Optional[dict[str, str]] = None


@router.patch("/tl/{token}/vfx/{shot_id}")
def link_edit_vfx(
    token: str, shot_id: str, body: LinkVfxEdit,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    link, me = _editor(db, token, x_tracker_session, "vfx")
    if not link.include_vfx:
        raise HTTPException(status_code=404, detail="Not on this link")
    me.edits += 1
    edit = editorial.VfxEdit(**body.model_dump(exclude_unset=True))
    return editorial.apply_vfx_edit(db, link.project_id, shot_id, edit, _who(link, me))


class LinkCueEdit(BaseModel):
    usage: Optional[str] = Field(default=None, max_length=50)
    notes: Optional[str] = Field(default=None, max_length=5000)
    title: Optional[str] = Field(default=None, max_length=500)
    composer: Optional[str] = Field(default=None, max_length=500)
    publisher: Optional[str] = Field(default=None, max_length=500)
    pro: Optional[str] = Field(default=None, max_length=200)
    license_status: Optional[str] = Field(default=None, max_length=100)


@router.patch("/tl/{token}/cues/{cue_id}")
def link_edit_cue(
    token: str, cue_id: uuid.UUID, body: LinkCueEdit,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    link, me = _editor(db, token, x_tracker_session, "music")
    if not link.include_music:
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        raise HTTPException(status_code=404, detail="No cue sheet yet")
    me.edits += 1
    edit = editorial.CueEdit(**body.model_dump(exclude_unset=True))
    res = editorial.apply_cue_edit(db, asset, cue_id, edit, _who(link, me))
    return _strip_cues({"cues": res["cues"]}, True)


class LinkTitlesSave(BaseModel):
    doc: dict
    rev: int = Field(ge=0)


class TitlesSuggestion(BaseModel):
    doc: dict
    note: str = Field(default="", max_length=120)


@router.post("/tl/{token}/titles/suggest", status_code=201,
             dependencies=[Depends(rate_limit("tracker_link_suggest", 20, 600))])
def link_suggest_titles(
    token: str, body: TitlesSuggestion,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    """Titles someone tried in the designer, sent to the team (fork): saved
    as a version of the project's titles, never made live from here."""
    from ..models.titles import TitleListVersion

    link, me = _viewer(db, token, x_tracker_session)
    if not (link.include_titles and getattr(link, "allow_design", False)):
        raise HTTPException(status_code=403, detail="This link doesn't open the designer")
    if me is None:
        raise HTTPException(status_code=401, detail="Add your name first, so the team knows who it's from")
    doc = titles._check_doc(body.doc)
    label = f"Suggested by {me.name}" + (f": {body.note.strip()}" if body.note.strip() else "")
    db.add(TitleListVersion(project_id=link.project_id, label=label[:200], doc=doc))
    db.commit()
    return {"label": label[:200]}


@router.put("/tl/{token}/titles")
def link_save_titles(
    token: str, body: LinkTitlesSave,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    link, me = _editor(db, token, x_tracker_session, "titles")
    if not link.include_titles:
        raise HTTPException(status_code=404, detail="Not on this link")
    me.edits += 1
    return titles.apply_titles_save(db, link.project_id, body.doc, body.rev, _who(link, me))



@router.get("/tl/{token}/frame", dependencies=[Depends(rate_limit("tracker_link_frame", 300, 60))])
def link_frame(
    token: str, t: float, cut: Optional[uuid.UUID] = None,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    """A still of the cut at `t` seconds, for the VFX and continuity tabs'
    thumbnails."""
    from .frames import frame_url

    link, _me = _viewer(db, token, x_tracker_session)
    if not (link.include_vfx or link.include_music or getattr(link, "include_continuity", False) or getattr(link, "include_adr", False)):
        raise HTTPException(status_code=404, detail="Not on this link")
    version_id = None
    if cut:
        snap, asset = _history_snap(db, link, cut)
        version_id = snap.version_id
    else:
        asset = _cut_asset(db, link)
        if asset is None:
            raise HTTPException(status_code=404, detail="No cut yet")
    media_file = _ready_media(db, asset, version_id)
    if media_file is None:
        raise HTTPException(status_code=404, detail="That cut isn't ready")
    return frame_url(asset, media_file, max(0.0, min(t, 7 * 24 * 3600)))



@router.get("/tl/{token}/cut-stream", dependencies=[Depends(rate_limit("tracker_link_cut", 60, 60))])
def link_cut_stream(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """The cut to play in the music and continuity tabs, when the link
    allows it (fork)."""
    from .hls_proxy import create_hls_token

    link, _me = _viewer(db, token, x_tracker_session)
    # The cut list plays the cut by its nature (fork).
    if not (getattr(link, "include_cutlist", False) or getattr(link, "include_transcript", False)
            or ((link.include_music or getattr(link, "include_continuity", False) or getattr(link, "include_adr", False))
                and getattr(link, "allow_cut", False))):
        raise HTTPException(status_code=403, detail="This link doesn't play the cut")
    asset = _cut_asset(db, link)
    media_file = _ready_media(db, asset) if asset is not None else None
    if media_file is None or not media_file.s3_key_processed:
        raise HTTPException(status_code=404, detail="The cut isn't ready to play yet")
    return {"url": f"/stream/hls/master.m3u8?token={create_hls_token(media_file.s3_key_processed)}"}


def _link_cuts(db: Session, link: TrackerLink):
    """The link's cut and the one before it (fork), for its picture changes."""
    asset = _cut_asset(db, link)
    new = editorial._latest_snapshot(db, asset.id) if asset is not None else None
    if not isinstance(new, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="No cut with an AAF yet")
    old = editorial._snapshot_before(db, new)
    if not isinstance(old, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="There's no earlier cut to compare with")
    return old, new


@router.get("/tl/{token}/changes")
def link_changes(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """The picture change list on a link (fork): the link's cut against the
    one before it, read only."""
    link, _me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_changes", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    old, new = _link_cuts(db, link)
    return editorial.cut_diff_body(db, old, new)


@router.get("/tl/{token}/changes-stream", dependencies=[Depends(rate_limit("tracker_link_cut", 60, 60))])
def link_changes_stream(token: str, side: str = "new", db: Session = Depends(get_db),
                        x_tracker_session: Optional[str] = Header(default=None)):
    """Either cut of the link's picture changes, to play side by side (fork)."""
    from .hls_proxy import create_hls_token

    link, _me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_changes", False):
        raise HTTPException(status_code=403, detail="This link doesn't show picture changes")
    old, new = _link_cuts(db, link)
    snap = old if side == "old" else new
    asset = db.query(Asset).filter(Asset.id == snap.asset_id, Asset.deleted_at.is_(None)).first()
    media_file = (_ready_media(db, asset, snap.version_id) or _ready_media(db, asset)) if asset is not None else None
    if media_file is None or not media_file.s3_key_processed:
        raise HTTPException(status_code=404, detail="That cut isn't ready to play yet")
    return {"url": f"/stream/hls/master.m3u8?token={create_hls_token(media_file.s3_key_processed)}"}


@router.get("/tl/{token}/transcript")
def link_transcript(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """The cut's transcript on a link (fork): the lines of the version that
    plays, read only."""
    from .transcripts import shared_segments

    link, _me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_transcript", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    media_file = _ready_media(db, asset) if asset is not None else None
    if media_file is None:
        return {"cut": None, "segments": []}
    return {"cut": {"asset_id": str(asset.id), "name": asset.name}, "segments": shared_segments(db, media_file.version_id)}


@router.get("/tl/{token}/cutlist")
def link_cutlist(token: str, db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None)):
    """The cut list on a link (fork): every picture cut in the AAF, its clip,
    source timecode and where it plays in the video."""
    link, _me = _viewer(db, token, x_tracker_session)
    if not getattr(link, "include_cutlist", False):
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = _cut_asset(db, link)
    if asset is None:
        return {"import": None, "cuts": []}
    imp = editorial.vfx_payload(db, asset).get("import")
    if not imp:
        return {"import": None, "cuts": []}
    vid = imp.get("version_id") if imp.get("newer_video_without_aaf") else None
    media_file = _ready_media(db, asset, vid) if vid else _ready_media(db, asset)
    clock = shot_clock(db, asset, media_file, imp)
    f = 1 / clock["fps"]
    names = imp.get("cut_clips") or []
    srcs = imp.get("cut_src") or []
    cuts = []
    for i, frame in enumerate(imp.get("cut_points") or []):
        t = max(0.0, (frame - clock["start"]) / clock["fps"]) + clock["offset"] * f
        src = srcs[i] if i < len(srcs) else None
        cuts.append({"frame": frame, "t": round(t, 4), "clip": names[i] if i < len(names) else "",
                     "src": src[0] if src else None, "src_fps": src[1] if src else None})
    return {"import": {"fps": imp.get("fps") or 24, "start_frame": imp.get("start_frame") or 0,
                       "sequence_name": imp.get("sequence_name") or "", "clock_start": clock["start"],
                       "clock_fps": clock["fps"], "offset": clock["offset"],
                       # The timeline's dissolves and fades, and the Opticals
                       # view (fork): record frames, as in the cut's tools.
                       "picture_fx": imp.get("picture_fx"), "opticals": imp.get("opticals"),
                       "vfx_plates": imp.get("vfx_plates")},
            "cut": {"asset_id": str(asset.id), "name": asset.name}, "cuts": cuts}


@router.get("/tl/{token}/clip", dependencies=[Depends(rate_limit("tracker_link_clip", 60, 60))])
def link_clip(
    token: str, record_in: int, cut: Optional[uuid.UUID] = None,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    """A short clip of one VFX shot, with its handles, for the link's
    preview (when the link allows previews). Only shots on the list can be
    asked for, so the cut itself can't be pieced together. Made once, then
    kept with the version's other generated files."""
    link, me = _viewer(db, token, x_tracker_session)
    if not (link.include_vfx and getattr(link, "allow_previews", False)):
        raise HTTPException(status_code=403, detail="This link doesn't play shots")
    if cut:
        snap, asset = _history_snap(db, link, cut)
        payload = editorial.history_vfx_payload(db, snap, asset)
        media_file = _ready_media(db, asset, snap.version_id)
    else:
        asset = _cut_asset(db, link)
        if asset is None:
            raise HTTPException(status_code=404, detail="No cut yet")
        payload = editorial.vfx_payload(db, asset)
        media_file = _ready_media(db, asset)
    if media_file is None:
        raise HTTPException(status_code=404, detail="That cut isn't ready")
    shot = next((s for s in payload.get("shots") or [] if s["record_in"] == record_in and not s.get("hidden")), None)
    if shot is None:
        raise HTTPException(status_code=404, detail="That shot isn't on this list")
    from ..services.vfx_previews import shot_range
    _with_times({"shots": [shot]}, shot_clock(db, asset, media_file, payload.get("import")))
    a, b, handles, fps = shot_range(shot, payload, media_file)
    url = make_clip(asset, media_file, a, b)
    return {"url": url, "clip_start": round(a, 4), "start_t": shot["start_t"], "end_t": shot["end_t"],
            "fps": fps, "handles": handles, "record_in": shot["record_in"], "record_out": shot["record_out"]}


def make_clip(asset: Asset, media_file, a: float, b: float) -> str:
    """A 720p H.264 clip of [a, b] seconds, cached in storage (ready-made
    once the sync is confirmed: services/vfx_previews)."""
    from ..services.s3_service import generate_presigned_get_url
    from ..services.vfx_previews import render_clip

    try:
        return generate_presigned_get_url(render_clip(asset, media_file, a, b))
    except RuntimeError:
        raise HTTPException(status_code=502, detail="Couldn't make a clip of that shot")
