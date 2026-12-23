"""Comps delivered for VFX shots (fork).

The editor uploads what the vendor sent into the project's "VFX deliveries"
folder (any video format; the worker makes it playable like any upload).
Each video there becomes a delivery: matched to its shot and version by its
name (DDD_023_010_comp_v003.mov), checked against the current cut, and
given a review status. Approving one sets the shot's tracker status.

GET   /projects/{id}/vfx-deliveries           every delivery, newest first
POST  /projects/{id}/vfx-deliveries/folder    the folder to upload into
PATCH /projects/{id}/vfx-deliveries/{vid}     shot, version, status, note
"""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetType, MediaFile
from ..models.editorial import EditImport, VfxSettings, VfxShotInfo, VfxVersion
from ..models.folder import Folder
from ..models.project import ProjectRole
from ..models.user import User
from ..services import vfx_deliveries as vd
from ..services.permissions import require_project_role
from ..services.s3_service import generate_presigned_get_url
from ..services.tracker_log import Who, log_change

router = APIRouter(tags=["vfx-deliveries"])

FOLDER_NAME = "VFX deliveries"


def _folder(db: Session, project_id: uuid.UUID) -> Optional[Folder]:
    return db.query(Folder).filter(
        Folder.project_id == project_id, Folder.parent_id.is_(None), Folder.name == FOLDER_NAME,
        Folder.deleted_at.is_(None),
    ).first()


def folder_paths(rows: list[tuple], root_id) -> dict:
    """{folder id: its path inside the deliveries folder ("" for it, "Vendor/1219"
    for one two down)} from (id, parent id, name) rows: deliveries are often
    sorted by vendor and date."""
    kids: dict = {}
    for fid, parent, name in rows:
        kids.setdefault(parent, []).append((fid, name))
    out, todo = {}, [(root_id, "")]
    while todo:
        f, path = todo.pop()
        if f in out:
            continue
        out[f] = path
        todo.extend((k, f"{path}/{n}" if path else n) for k, n in kids.get(f, []))
    return out


def _folder_paths(db: Session, root: Folder) -> dict:
    rows = db.query(Folder.id, Folder.parent_id, Folder.name).filter(
        Folder.project_id == root.project_id, Folder.deleted_at.is_(None)).all()
    return folder_paths(rows, root.id)


def _known_shots(db: Session, project_id: uuid.UUID, cut_rows: list[dict]) -> list[str]:
    ids = {r["shot_id"] for r in cut_rows if r.get("shot_id")}
    ids.update(s for (s,) in db.query(VfxShotInfo.shot_id).filter(VfxShotInfo.project_id == project_id).all())
    return sorted(ids)


def _cut_rows(db: Session, project_id: uuid.UUID, cut: Optional[str]) -> tuple[list[dict], Optional[float], int]:
    """The cut's VFX shots (tracker rows), its fps and the project's handles."""
    from .editorial import current_cut_id, tracker_rows
    cut_id = cut or current_cut_id(db, project_id)
    settings = db.query(VfxSettings).filter(VfxSettings.project_id == project_id).first()
    handles = int(settings.handles) if isinstance(settings, VfxSettings) and settings.handles is not None else 8
    if not cut_id:
        return [], None, handles
    asset = db.query(Asset).filter(Asset.id == uuid.UUID(str(cut_id)), Asset.project_id == project_id,
                                   Asset.deleted_at.is_(None)).first()
    if asset is None:
        return [], None, handles
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    try:
        rows = tracker_rows(db, asset, imp) if imp is not None else []
    except Exception:  # noqa: BLE001 - deliveries still list without the cut
        return [], None, handles
    return rows, (float(imp.fps) if imp and imp.fps else None), handles


def _register(db: Session, project_id: uuid.UUID, known: list[str]) -> None:
    """Every video in the folder not yet a delivery becomes one."""
    root = _folder(db, project_id)
    if root is None:
        return
    assets = db.query(Asset).filter(
        Asset.project_id == project_id, Asset.folder_id.in_(list(_folder_paths(db, root))),
        Asset.deleted_at.is_(None), Asset.asset_type == AssetType.video,
    ).all()
    have = {a for (a,) in db.query(VfxVersion.media_asset_id).filter(VfxVersion.project_id == project_id).all()}
    added = False
    for a in assets:
        if a.id in have:
            continue
        shot, version = vd.parse_name(a.name, known)
        db.add(VfxVersion(project_id=project_id, media_asset_id=a.id, shot_id=shot, version=version,
                          status="review", note=""))
        added = True
    if added:
        db.commit()


def _media(db: Session, asset: Asset):
    """(the file, the version, its thumbnail url) of the asset's shown version."""
    from .assets import _display_version
    v = _display_version(db, asset.id)
    if v is None:
        return None, None, None
    files = db.query(MediaFile).filter(MediaFile.version_id == v.id).all()
    f = files[0] if files else None
    thumb = None
    for x in files:
        key = getattr(x, "thumbnail_key", None)
        if key:
            try:
                thumb = generate_presigned_get_url(key)
            except Exception:  # noqa: BLE001
                thumb = None
            break
    return f, v, thumb


def _status_of(v) -> str:
    s = getattr(v, "processing_status", None)
    return getattr(s, "value", s) or ""


def _tc_head(d: VfxVersion, shot: Optional[dict], fps: Optional[float], handles: int) -> Optional[int]:
    """Frames before the shot's first in the comp, by timecode: the plate's
    timecode at the shot's first frame less the comp's start timecode, when
    the comp carries the plate's timecode (vendors usually keep it)."""
    src = (shot or {}).get("source") or {}
    start = vd.tc_frames(getattr(d, "start_tc", None), fps)
    if start is None or src.get("src_in") is None or src.get("short") or src.get("plates", 0) != 1:
        return None
    src_fps = src.get("src_fps") or fps
    if not fps or not src_fps or int(round(src_fps)) != int(round(fps)):
        return None
    # The pull starts its handles before the shot (it isn't short of them).
    return int(src["src_in"]) + handles - start


def probe_deliveries(ids: list) -> None:
    """Read each delivery's frame count and start timecode from its file's
    header, in the background, with its own session."""
    from ..database import SessionLocal

    db = SessionLocal()
    try:
        for vid in ids:
            d = db.query(VfxVersion).filter(VfxVersion.id == vid).first()
            if d is None or d.probed:
                continue
            asset = db.query(Asset).filter(Asset.id == d.media_asset_id).first()
            f, _, _ = _media(db, asset) if asset else (None, None, None)
            key = getattr(f, "s3_key_raw", None) if f else None
            if not key:
                continue
            try:
                info = vd.probe(generate_presigned_get_url(key))
            except Exception:  # noqa: BLE001
                info = {"frames": None, "tc": None}
            d.frame_count, d.start_tc, d.probed = info["frames"], info["tc"], True
            db.commit()
    finally:
        db.close()


def _row(db: Session, d: VfxVersion, asset: Optional[Asset], by_shot: dict, cut_fps: Optional[float],
         handles: int, versions_of: dict, paths: Optional[dict] = None) -> dict:
    f, ver, thumb = _media(db, asset) if asset else (None, None, None)
    version_id = str(ver.id) if ver is not None else None
    fps = float(f.fps) if f and f.fps else None
    # The file's own frame count once its header's been read, else estimated.
    est, exact = vd.length_of(getattr(d, "frame_count", None), f.duration_seconds if f else None, fps)
    frames = int(round(est)) if est is not None else None
    shot = by_shot.get(d.shot_id) if d.shot_id else None
    cut_frames = (int(shot["record_out"]) - int(shot["record_in"])) if shot else None
    shot_handles = shot.get("handles") if shot else None
    h = int(shot_handles) if shot_handles is not None else handles
    earlier = [v for (i, v) in versions_of.get(d.shot_id, []) if i != d.id]
    out = vd.checks(frames=est, fps=fps, cut_frames=cut_frames, handles=h, cut_fps=cut_fps,
                    version=d.version, earlier=earlier, exact=exact,
                    width=f.width if f else None, height=f.height if f else None) if d.shot_id else []
    align = vd.alignment(frames=est, exact=exact, cut_frames=cut_frames, handles=h,
                         manual=getattr(d, "head_frames", None), tc_head=_tc_head(d, shot, fps, h))
    if not d.shot_id:
        out = [{"ok": False, "text": "Not matched to a shot: pick one."}]
    elif shot is None:
        out = [c for c in out if "length" not in c["text"]]
    return {
        "id": str(d.id), "shot_id": d.shot_id, "version": d.version, "status": d.status, "note": d.note,
        "asset_id": str(d.media_asset_id), "name": asset.name if asset else "",
        "version_id": version_id, "thumbnail_url": thumb,
        "processing": _status_of(ver) if ver is not None else "",
        "frames": frames, "frames_exact": exact, "fps": fps, "start_tc": getattr(d, "start_tc", None),
        # Which of its frames is the shot's first (see vd.alignment).
        "alignment": align, "width": f.width if f else None, "height": f.height if f else None,
        "in_cut": shot is not None,
        "record_in": int(shot["record_in"]) if shot else None,
        "record_out": int(shot["record_out"]) if shot else None,
        "handles": h if shot else None,
        "checks": out,
        "created_at": d.created_at.isoformat() if d.created_at else None,
        # Where it is inside VFX deliveries; moved out of it, where it was.
        "folder": (paths or {}).get(asset.folder_id, "") if asset is not None else "",
    }


@router.get("/projects/{project_id}/vfx-deliveries")
def list_deliveries(project_id: uuid.UUID, background: BackgroundTasks, cut: Optional[str] = Query(default=None),
                    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Every delivery, with its checks against the cut (the current one, or `cut`)."""
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    rows, cut_fps, handles = _cut_rows(db, project_id, cut)
    _register(db, project_id, _known_shots(db, project_id, rows))
    by_shot: dict = {}
    for r in rows:
        if not r.get("hidden"):
            by_shot.setdefault(r["shot_id"], r)
    ds = db.query(VfxVersion).filter(VfxVersion.project_id == project_id).all()
    assets = {a.id: a for a in db.query(Asset).filter(
        Asset.id.in_([d.media_asset_id for d in ds] or [uuid.uuid4()]), Asset.deleted_at.is_(None)).all()}
    ds = [d for d in ds if d.media_asset_id in assets]
    versions_of: dict = {}
    for d in ds:
        versions_of.setdefault(d.shot_id, []).append((d.id, d.version))
    folder = _folder(db, project_id)
    paths = _folder_paths(db, folder) if folder is not None else {}
    out = [_row(db, d, assets.get(d.media_asset_id), by_shot, cut_fps, handles, versions_of, paths) for d in ds]
    # A tracker status set by hand stands over deliveries: said on the row.
    held: dict = {}
    for sid, status, extra in db.query(VfxShotInfo.shot_id, VfxShotInfo.status, VfxShotInfo.extra).filter(
            VfxShotInfo.project_id == project_id).all():
        mine = (extra or {}).get("_delivery") if isinstance(extra, dict) else None
        if isinstance(mine, dict) and mine.get("set") is not None and (status or "") != mine.get("set"):
            held[sid] = status or ""
    for r in out:
        r["tracker_held"] = held.get(r["shot_id"]) if r["shot_id"] in held else None
    out.sort(key=lambda r: (r["shot_id"] or "~", -(r["version"] or 0), r["created_at"] or ""))
    # Files made playable but not yet read for their frame count and timecode.
    todo = [d.id for d in ds if not getattr(d, "probed", True)
            and next((r for r in out if r["id"] == str(d.id)), {}).get("processing") == "ready"]
    if todo:
        background.add_task(probe_deliveries, todo)
    return {"deliveries": out, "folder_id": str(folder.id) if folder else None,
            "shots": sorted(by_shot.keys()), "formats": list(vd.VIDEO_EXT)}


@router.post("/projects/{project_id}/vfx-deliveries/folder")
def deliveries_folder(project_id: uuid.UUID, db: Session = Depends(get_db),
                      current_user: User = Depends(get_current_user)):
    """The folder deliveries are uploaded into, made the first time."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    f = _folder(db, project_id)
    if f is None:
        f = Folder(project_id=project_id, parent_id=None, name=FOLDER_NAME, created_by=current_user.id)
        db.add(f)
        db.commit()
    return {"folder_id": str(f.id), "name": FOLDER_NAME}


class DeliveryEdit(BaseModel):
    shot_id: Optional[str] = Field(default=None, max_length=200)
    version: Optional[int] = Field(default=None, ge=0, le=9999)
    status: Optional[str] = Field(default=None, pattern=r"^(review|notes|approved|final)$")
    note: Optional[str] = Field(default=None, max_length=5000)
    #: Frames before the shot's first, set by hand; null clears it.
    head_frames: Optional[int] = Field(default=None, ge=0, le=100000)


def sync_tracker(db: Session, project_id: uuid.UUID, shot_id: str, who: Who, why: str) -> bool:
    """Bring a shot's tracker status in line with its versions (see
    vd.tracker_decision). Returns False when a status set by hand stands."""
    if not shot_id:
        return True
    statuses = [s for (s,) in db.query(VfxVersion.status).filter(
        VfxVersion.project_id == project_id, VfxVersion.shot_id == shot_id).all()]
    row = db.query(VfxShotInfo).filter(VfxShotInfo.project_id == project_id,
                                       VfxShotInfo.shot_id == shot_id).first()
    current = (row.status or "") if row is not None else ""
    new, extra, manual = vd.tracker_decision(statuses, current, getattr(row, "extra", None) or {})
    if manual:
        return False
    if row is None:
        if new is None:
            return True
        row = VfxShotInfo(project_id=project_id, shot_id=shot_id, description="", status="",
                          vendor="", due_date="", notes="", hidden=False, extra={})
        db.add(row)
    if new is not None:
        log_change(db, project_id, "vfx", shot_id, "status", current, new,
                   Who(name=f"{who.name} ({why})"[:200], user_id=who.user_id, collaborator_id=who.collaborator_id))
        row.status = new
    row.extra = extra
    return True


def apply_delivery_edit(db: Session, project_id: uuid.UUID, d: VfxVersion, body: DeliveryEdit, who: Who) -> None:
    was_shot, was_status = d.shot_id, d.status
    if body.shot_id is not None:
        d.shot_id = body.shot_id.strip()
    if body.version is not None:
        d.version = body.version
    if body.note is not None:
        d.note = body.note
    if "head_frames" in body.model_fields_set:
        d.head_frames = body.head_frames
    if body.status is not None:
        d.status = body.status
    if d.shot_id != was_shot or d.status != was_status:
        # The shot's tracker status follows its versions; a move recounts both shots.
        db.flush()
        label = f"v{d.version:03d} delivery" if d.version is not None else "a delivery"
        sync_tracker(db, project_id, d.shot_id, who, label)
        if was_shot and was_shot != d.shot_id:
            sync_tracker(db, project_id, was_shot, who, label)
    db.commit()


@router.patch("/projects/{project_id}/vfx-deliveries/{delivery_id}")
def edit_delivery(project_id: uuid.UUID, delivery_id: uuid.UUID, body: DeliveryEdit,
                  db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    d = db.query(VfxVersion).filter(VfxVersion.id == delivery_id, VfxVersion.project_id == project_id).first()
    if d is None:
        raise HTTPException(status_code=404, detail="Delivery not found")
    apply_delivery_edit(db, project_id, d, body, Who.member(current_user))
    return {"id": str(d.id), "shot_id": d.shot_id, "version": d.version, "status": d.status, "note": d.note}
