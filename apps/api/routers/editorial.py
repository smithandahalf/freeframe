"""Music cue sheets from an Avid AAF (fork).

POST  /assets/{asset_id}/edit-import          upload an AAF (replaces the last one)
GET   /assets/{asset_id}/cue-sheet            the import summary and the cues
PUT   /assets/{asset_id}/edit-import/tracks   choose the music and VFX tracks
PATCH /assets/{asset_id}/cues/{cue_id}        edit a cue (and its music's details)
GET   /assets/{asset_id}/cue-sheet.csv        export
GET   /assets/{asset_id}/vfx                  the VFX shots from the AAF's label track
PATCH /projects/{project_id}/vfx/{shot_id}    a shot's status, vendor, due date…

Reading the file and building the cues is in services/aaf_import.py. What is
typed about a piece of music lives in `music_sources`, once per project, so it
carries to every use and to the next cut's import.
"""
import csv
import io
import json
import os
import tempfile
import re
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, UploadFile, status, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user, get_optional_user
from ..models.asset import Asset
from ..models.asset import AssetVersion
from ..models.editorial import EditImport, EditImportSnapshot, MusicCue, MusicSource, VfxSettings, VfxShotInfo
from ..models.project import ProjectRole
from ..models.user import User
from ..services import picture_sync, vfx_previews
from ..services.big_json import big_json
from ..services import aaf_import, cut_cache, cut_changes, cut_diff, import_jobs
from ..services.tracker_log import Who, log_change
from ..services.permissions import (
    require_asset_access, require_project_role, validate_asset_in_share, validate_share_link_with_session,
)

router = APIRouter(tags=["editorial"])

MAX_AAF_BYTES = 200 * 1024 * 1024
SOURCE_FIELDS = ("title", "composer", "publisher", "pro", "license_status")


def _asset(db: Session, asset_id: uuid.UUID, user: User, editor: bool = False) -> Asset:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if not asset:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    if editor:
        require_project_role(db, asset.project_id, user, ProjectRole.editor)
    else:
        require_asset_access(db, asset, user)
    return asset


def _sources_for(db: Session, project_id: uuid.UUID, names: set[str]) -> dict[str, MusicSource]:
    if not names:
        return {}
    rows = db.query(MusicSource).filter(
        MusicSource.project_id == project_id, MusicSource.source_name.in_(list(names)),
    ).all()
    return {r.source_name: r for r in rows}


def _rebuild(db: Session, asset: Asset, imp: EditImport, before_cut: Optional[dict] = None) -> None:
    """Make the cue sheet again from the stored import and the tracks chosen.
    Usage, scene and notes typed on a cue carry over to the cue it became in
    the new list (fork): matched like the changes are, by where it sits
    (traced back through the picture edit, when a new cut came in:
    `before_cut` = {"cues": the old cut's cues, "sync": the picture edit})
    and which part of the music it plays, not by counting uses."""
    music = [t["name"] for t in imp.tracks if t.get("music")]
    hidden = _hidden_sources(db, asset.project_id)
    uses = [u for u in (imp.uses or []) if u["source"] not in hidden]
    cues = aaf_import.build_cues(uses, imp.reels or [], music)

    olds = db.query(MusicCue).filter(MusicCue.asset_id == asset.id).order_by(MusicCue.position).all()
    came_from = _cues_came_from(olds, cues, before_cut, int(getattr(imp, "fps", 24) or 24))
    db.query(MusicCue).filter(MusicCue.asset_id == asset.id).delete(synchronize_session=False)

    known = _sources_for(db, asset.project_id, {c["source_name"] for c in cues})
    for i, c in enumerate(cues):
        name = c["source_name"]
        before = came_from[i]
        db.add(MusicCue(
            asset_id=asset.id,
            usage=before.usage if before else "",
            scene=(before.scene or "") if before else "",
            thumb_t=getattr(before, "thumb_t", None) if before else None,
            notes=before.notes if before else "",
            hidden=before.hidden if before else False,
            # "segs" is for matching cuts only, not a column.
            **{k: v for k, v in c.items() if k != "segs"},
        ))
        if name not in known:
            src = MusicSource(project_id=asset.project_id, source_name=name, title=aaf_import.clean_title(name))
            db.add(src)
            known[name] = src
    db.flush()
    _renumber(db, asset)


def _cues_came_from(olds: list, cues: list[dict], before_cut: Optional[dict], fps: int) -> list:
    """For each new cue, the old cue row it came from, or None (fork)."""
    try:
        segs = {(c["source_name"], int(c["record_in"])): c.get("segs")
                for c in ((before_cut or {}).get("cues") or [])}
        old_rows: dict[str, MusicCue] = {}
        old_dicts = []
        for r in olds:
            d = {"source_name": r.source_name, "record_in": int(r.record_in), "record_out": int(r.record_out),
                 "cue_number": r.cue_number}
            s = segs.get((r.source_name, int(r.record_in)))
            if s:
                d["segs"] = s
            old_rows[cut_changes.use_key(d, "source_name")] = r
            old_dicts.append(d)
        pairing = cut_changes.pair_uses(old_dicts, cues, "source_name",
                                        sync=(before_cut or {}).get("sync"), fps=fps)
        return [old_rows.get(pairing.get(cut_changes.use_key(c, "source_name")) or "") for c in cues]
    except Exception:  # noqa: BLE001 - counting uses, as before
        kept: dict[tuple[str, int], object] = {}
        seen: dict[str, int] = {}
        for r in olds:
            n = seen.get(r.source_name, 0)
            seen[r.source_name] = n + 1
            kept[(r.source_name, n)] = r
        out = []
        seen = {}
        for c in cues:
            n = seen.get(c["source_name"], 0)
            seen[c["source_name"]] = n + 1
            out.append(kept.get((c["source_name"], n)))
        return out


def _pull_picture(picture: list, tracks: list) -> list:
    """The picture clips on the tracks VFX pulls read from (as _snap_picture)."""
    chosen = {t["name"] for t in tracks or [] if t.get("pull", t.get("kind") == "picture" and not t.get("vfx")) and not t.get("vfx")}
    return [p for p in picture or [] if p.get("track") in chosen]


def picture_edit(old_picture: list, old_tracks: list, new_picture: list, new_tracks: list) -> Optional[list]:
    """The picture edit between two cuts (fork): [[new in, new out, old frame
    at new in]], or None without picture in both."""
    try:
        old_pic, new_pic = _pull_picture(old_picture, old_tracks), _pull_picture(new_picture, new_tracks)
        if not old_pic or not new_pic:
            return None
        return cut_diff.compare_cuts(old_pic, old_tracks or [], new_pic, new_tracks or [])["sync"]
    except Exception:  # noqa: BLE001 - matched on position alone
        return None


def _shot_rows(shots: list[dict]) -> list[dict]:
    out = []
    for s in shots or []:
        sid = ((s.get("text") or "").strip().split("\n", 1)[0] or "").upper()
        if sid:
            out.append({"shot_id": sid, "record_in": int(s.get("in", 0) or 0), "record_out": int(s.get("out", 0) or 0)})
    return out


def carry_hidden(old_shots: list[dict], hidden: list, new_shots: list[dict], sync: Optional[list], fps: int) -> list[int]:
    """The new cut's places of the VFX labels hidden in the old one (fork):
    each matched with the label it came from, as the changes are."""
    try:
        here = {int(x) for x in hidden or []}
        if not here:
            return []
        old = _shot_rows(old_shots)
        gone = {cut_changes.use_key(r, "shot_id") for r in old if r["record_in"] in here}
        pairing = cut_changes.pair_uses(old, _shot_rows(new_shots), "shot_id", sync=sync, fps=fps)
        return sorted({int(k.rsplit("@", 1)[1]) for k, v in pairing.items() if v in gone})
    except Exception:  # noqa: BLE001 - by ID and place, as before
        return remap_hidden(new_shots or [], hidden_places(old_shots or [], hidden or []))


def _renumber(db: Session, asset: Asset) -> None:
    """Cue numbers for the cues on the sheet, in order, per reel (1M1, 1M2…,
    or M1, M2… without reels); a cue taken off gets none."""
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    numbered = bool(imp and imp.reels)
    counts: dict[int, int] = {}
    for c in db.query(MusicCue).filter(MusicCue.asset_id == asset.id).order_by(MusicCue.position).all():
        if c.hidden:
            c.cue_number = "—"
            continue
        counts[c.reel] = counts.get(c.reel, 0) + 1
        c.cue_number = f"{c.reel}M{counts[c.reel]}" if numbered else f"M{counts[c.reel]}"
    db.flush()


def _hidden_sources(db: Session, project_id: uuid.UUID) -> set[str]:
    return {
        r[0] for r in db.query(MusicSource.source_name).filter(
            MusicSource.project_id == project_id, MusicSource.hidden.is_(True),
        ).all()
    }


def _hidden_in(db: Session, asset: Asset, imp: EditImport) -> list[str]:
    """Hidden music that this cut uses on its chosen tracks, to show again."""
    return sorted(_music_names(imp) & _hidden_sources(db, asset.project_id))


def _latest_version_id(db: Session, asset_id: uuid.UUID):
    v = (
        db.query(AssetVersion)
        .filter(AssetVersion.asset_id == asset_id, AssetVersion.deleted_at.is_(None))
        .order_by(AssetVersion.version_number.desc())
        .first()
    )
    return getattr(v, "id", None)


def current_from_history(db: Session, asset: Asset) -> bool:
    """Give a cut a current import from its own history (fork): after a
    version is unstacked, the cut it became, and the stack it left, each
    take the AAF of their newest video that has one, rather than asking for
    an AAF again. Nothing happens when the cut has a current import."""
    if db.query(EditImport).filter(EditImport.asset_id == asset.id).first() is not None:
        return False
    snap = (
        db.query(EditImportSnapshot)
        .join(AssetVersion, AssetVersion.id == EditImportSnapshot.version_id)
        .filter(EditImportSnapshot.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
        .order_by(AssetVersion.version_number.desc(), EditImportSnapshot.created_at.desc())
        .first()
    )
    if not isinstance(snap, EditImportSnapshot):
        return False
    imp = EditImport(
        asset_id=asset.id, project_id=asset.project_id, created_by=snap.created_by,
        file_name=snap.file_name, sequence_name=snap.sequence_name, fps=snap.fps, start_frame=snap.start_frame,
        reels=snap.reels or [], tracks=snap.tracks or [], uses=snap.uses or [], shots=snap.shots or [],
        picture=snap.picture or [], opticals=getattr(snap, "opticals", None) or [],
        aaf_key=getattr(snap, "aaf_key", None),
        hidden_shots=[], frame_offset=snap.frame_offset,
    )
    db.add(imp)
    db.flush()
    _rebuild(db, asset, imp)
    return True


def sync_offset_for(db: Session, asset_id: uuid.UUID, version_id) -> int:
    """Frames this video runs late (+) or early (-) against its AAF (fork):
    0 when it has no AAF or no sync found. Its own AAF's, else the current
    import's when that goes with this video."""
    try:
        snap = _snapshot_for(db, asset_id, version_id)
        if isinstance(snap, EditImportSnapshot) and snap.frame_offset is not None:
            latest = _latest_snapshot(db, asset_id)
            if isinstance(latest, EditImportSnapshot) and latest.id == snap.id:
                imp = db.query(EditImport).filter(EditImport.asset_id == asset_id).first()
                if isinstance(imp, EditImport) and imp.frame_offset is not None:
                    return int(imp.frame_offset)
            return int(snap.frame_offset)
        if snap is None:
            latest = _latest_snapshot(db, asset_id)
            newest = _latest_version_id(db, asset_id)
            if isinstance(latest, EditImportSnapshot) and latest.version_id is None and newest == version_id:
                imp = db.query(EditImport).filter(EditImport.asset_id == asset_id).first()
                if isinstance(imp, EditImport) and imp.frame_offset is not None:
                    return int(imp.frame_offset)
    except Exception:  # noqa: BLE001 - timecode without the correction
        return 0
    return 0


def _snapshot_for(db: Session, asset_id: uuid.UUID, version_id) -> Optional[EditImportSnapshot]:
    """The AAF for one video of the stack (fork): one per video."""
    if version_id is None:
        return None
    return (
        db.query(EditImportSnapshot)
        .filter(EditImportSnapshot.asset_id == asset_id, EditImportSnapshot.version_id == version_id)
        .order_by(EditImportSnapshot.created_at.desc())
        .first()
    )


#: The newest snapshot wasn't handed over: look for it.
_UNKNOWN = object()


def _latest_snapshot(db: Session, asset_id: uuid.UUID) -> Optional[EditImportSnapshot]:
    """The current cut's AAF: the newest video's in the stack that has one
    (fork), not the one imported last. A newer cut stacked onto an older one
    brings an AAF imported earlier than the older cut's; going by import
    time, the stack said its newest video had no AAF."""
    rows = list(
        db.query(EditImportSnapshot)
        .filter(EditImportSnapshot.asset_id == asset_id)
        .order_by(EditImportSnapshot.created_at.desc())
        .all()
        or []
    )
    if not rows:
        return None
    ids = [r.version_id for r in rows if r.version_id is not None]
    numbers: dict = {}
    if ids:
        for vid, n, gone in (db.query(AssetVersion.id, AssetVersion.version_number, AssetVersion.deleted_at)
                             .filter(AssetVersion.id.in_(ids)).all()):
            if gone is None:
                numbers[vid] = n
    placed = [r for r in rows if r.version_id in numbers]
    if not placed:
        return rows[0]
    # Newest video first; for one video, its newest import.
    return max(placed, key=lambda r: (numbers[r.version_id], r.created_at))


def _snapshot_before(db: Session, snap: EditImportSnapshot) -> Optional[EditImportSnapshot]:
    """The cut this one is compared with (fork): the one chosen for it, or
    "none"; else the version below it in its own stack that has an AAF.
    A separate cut isn't compared with anything unless one is chosen."""
    choice = getattr(snap, "compare_to", None)
    if choice == "none":
        return None
    if choice:
        try:
            other = (
                db.query(EditImportSnapshot)
                .join(Asset, Asset.id == EditImportSnapshot.asset_id)
                .filter(EditImportSnapshot.id == uuid.UUID(str(choice)), Asset.deleted_at.is_(None))
                .first()
            )
        except ValueError:
            other = None
        if isinstance(other, EditImportSnapshot) and other.id != snap.id:
            return other
    if snap.version_id is not None:
        mine = db.query(AssetVersion).filter(AssetVersion.id == snap.version_id).first()
        if isinstance(mine, AssetVersion):
            return (
                db.query(EditImportSnapshot)
                .join(AssetVersion, AssetVersion.id == EditImportSnapshot.version_id)
                .filter(
                    EditImportSnapshot.asset_id == snap.asset_id,
                    EditImportSnapshot.id != snap.id,
                    AssetVersion.deleted_at.is_(None),
                    AssetVersion.version_number < mine.version_number,
                )
                .order_by(AssetVersion.version_number.desc(), EditImportSnapshot.created_at.desc())
                .first()
            )
    # An import from before versions were recorded: the one before it on
    # the same cut.
    return (
        db.query(EditImportSnapshot)
        .filter(
            EditImportSnapshot.asset_id == snap.asset_id,
            EditImportSnapshot.id != snap.id,
            EditImportSnapshot.created_at < snap.created_at,
        )
        .order_by(EditImportSnapshot.created_at.desc())
        .first()
    )


def _compare_info(db: Session, snap: Optional[EditImportSnapshot]) -> Optional[dict]:
    """For the Compare with… picker (fork): this cut, what it's compared
    with now, and whether that was chosen."""
    if not isinstance(snap, EditImportSnapshot):
        return None
    try:
        prev = _snapshot_before(db, snap)
    except Exception:  # noqa: BLE001
        prev = None
    choice = getattr(snap, "compare_to", None) or ""
    return {
        "snapshot_id": str(snap.id),
        "to": str(prev.id) if isinstance(prev, EditImportSnapshot) else None,
        "mode": "none" if choice == "none" else ("chosen" if choice else "auto"),
    }


def _snap_shots(snap) -> list[dict]:
    return _shot_list(snap)[1]


def _snap_cues(snap, hidden: set[str]) -> list[dict]:
    return _cue_list(snap, hidden)[1]


def _version_label(snap: EditImportSnapshot) -> tuple[str, Optional[int]]:
    """The cut's own name (fork): its version's file, without the extension,
    and the version's number. A stack's name is its newest file's, so every
    cut in a stack showed the same name."""
    try:
        from sqlalchemy.orm import object_session

        from ..models.asset import MediaFile

        db = object_session(snap)
        if db is None or not snap.version_id:
            return "", None
        v = db.query(AssetVersion).filter(AssetVersion.id == snap.version_id).first()
        f = db.query(MediaFile.original_filename).filter(MediaFile.version_id == snap.version_id).first()
        name = (f[0] if f and isinstance(f[0], str) else "") or ""
        if "." in name:
            name = name.rsplit(".", 1)[0]
        # "v1" only says something in a stack: a cut on its own is just its
        # name (two separate cuts both read "v1").
        stacked = (
            db.query(AssetVersion)
            .filter(AssetVersion.asset_id == snap.asset_id, AssetVersion.deleted_at.is_(None))
            .count()
        )
        number = v.version_number if isinstance(v, AssetVersion) else None
        return name, (number if isinstance(stacked, int) and stacked > 1 else None)
    except Exception:  # noqa: BLE001 - the stack's name stands in
        return "", None


def _version_labels(db: Session, snaps: list) -> dict:
    """_version_label for many cuts at once (fork): {snapshot id: label}. A
    cut left out is looked up on its own."""
    try:
        from ..models.asset import MediaFile

        vids = {s.version_id for s in snaps if s.version_id}
        if not vids:
            return {}
        numbers = dict(db.query(AssetVersion.id, AssetVersion.version_number).filter(AssetVersion.id.in_(vids)).all())
        files: dict = {}
        for vid, name in db.query(MediaFile.version_id, MediaFile.original_filename).filter(MediaFile.version_id.in_(vids)).all():
            files.setdefault(vid, []).append(name or "")
        stacked = dict(
            db.query(AssetVersion.asset_id, func.count(AssetVersion.id))
            .filter(AssetVersion.asset_id.in_({s.asset_id for s in snaps}), AssetVersion.deleted_at.is_(None))
            .group_by(AssetVersion.asset_id).all())
        out = {}
        for s in snaps:
            # More than one file (a carousel): which is named is
            # _version_label's to say.
            if s.version_id and len(files.get(s.version_id, [])) <= 1:
                name = (files.get(s.version_id) or [""])[0]
                out[s.id] = (name.rsplit(".", 1)[0] if "." in name else name,
                             numbers.get(s.version_id) if stacked.get(s.asset_id, 0) > 1 else None)
        return out
    except Exception:  # noqa: BLE001 - one at a time instead
        return {}


def _snap_info(snap: EditImportSnapshot, asset_name: str = "", label: Optional[tuple] = None) -> dict:
    version_name, version_number = label or _version_label(snap)
    return {
        "version_name": version_name,
        "version_number": version_number,
        "id": str(snap.id),
        "asset_id": str(snap.asset_id),
        "asset_name": asset_name,
        "version_id": str(snap.version_id) if snap.version_id else None,
        "file_name": snap.file_name,
        "sequence_name": snap.sequence_name,
        # When its AAF was imported (last time, if imported again).
        "created_at": (getattr(snap, "imported_at", None) or snap.created_at).isoformat() if (getattr(snap, "imported_at", None) or snap.created_at) else None,
    }


def _changes(db: Session, snap: Optional[EditImportSnapshot], kind: str) -> Optional[dict]:
    """What changed in this cut since the one imported before it. Never in
    the way of the tracker itself: on any trouble there's just no summary."""
    try:
        return _changes_or_raise(db, snap, kind)
    except Exception:  # noqa: BLE001
        return None


def _changes_or_raise(db: Session, snap: Optional[EditImportSnapshot], kind: str) -> Optional[dict]:
    if not isinstance(snap, EditImportSnapshot):
        return None
    prev = _snapshot_before(db, snap)
    if not isinstance(prev, EditImportSnapshot):
        return None
    # Each use on its own (fork), paired with the use it came from: traced
    # back through the picture edit, and by the part of the music it plays.
    sync = _sync_between(db, prev, snap)
    pairs = (getattr(snap, "use_pairs", None) or {}).get(str(prev.id)) or {}
    fps = int(getattr(snap, "fps", 24) or 24)
    if kind == "vfx":
        (was, before), (now, after), name = _shot_list(prev), _shot_list(snap), "shot_id"
    else:
        hidden = _hidden_sources(db, snap.project_id)
        (was, before), (now, after), name = _cue_list(prev, hidden), _cue_list(snap, hidden), "source_name"
    # Kept until either cut changes, a use is paired by hand or music is
    # hidden (cut_cache).
    out = cut_cache.together(
        "changes", (was, now), lambda: cut_changes.match(before, after, name, sync=sync, fps=fps, pairs=pairs),
        extra=(kind, fps, _sync_stamp(prev, snap), sync is None, json.dumps(pairs, sort_keys=True), None if kind == "vfx" else frozenset(hidden)))
    prev_asset = db.query(Asset).filter(Asset.id == prev.asset_id).first()
    return {"since": _snap_info(prev, getattr(prev_asset, "name", "") or ""), "cut": str(snap.id), **out}


_SYNC: dict = {}


#: Bumped when the matching changes (fork), so picture edits kept on the
#: cuts are worked out again: 2, Avid's * on a clip name no longer makes it
#: a different clip; 3, a clip with a tape or file is matched by it alone.
SYNC_VERSION = "3"


def _sync_stamp(prev: EditImportSnapshot, snap: EditImportSnapshot) -> str:
    return SYNC_VERSION + "|" + "|".join(str(getattr(x, "imported_at", None) or x.created_at) for x in (prev, snap))


def _sync_between(db: Session, prev: EditImportSnapshot, snap: EditImportSnapshot, keep: bool = True) -> Optional[list]:
    """The picture edit between two cuts (fork): [[new in, new out, old frame
    at new in]], or None without picture in both. Worked out once and kept
    on the cut (done in the background after an import, so the trackers
    don't wait); a cut imported again works it out afresh."""
    stamp = _sync_stamp(prev, snap)
    key = (str(prev.id), str(snap.id), stamp)
    if key in _SYNC:
        return _SYNC[key]
    stored = (getattr(snap, "picture_edits", None) or {}).get(str(prev.id))
    if isinstance(stored, dict) and stored.get("stamp") == stamp:
        sync = stored.get("sync")
    else:
        try:
            new_pic, new_tracks = _snap_picture(db, snap)
            old_pic, old_tracks = _snap_picture(db, prev)
            sync = cut_diff.compare_cuts(old_pic, old_tracks, new_pic, new_tracks)["sync"] if new_pic and old_pic else None
        except Exception:  # noqa: BLE001 - matched without the picture
            return None
        if keep:
            try:
                every = dict(getattr(snap, "picture_edits", None) or {})
                every[str(prev.id)] = {"stamp": stamp, "sync": sync}
                snap.picture_edits = every
                db.commit()
            except Exception:  # noqa: BLE001 - worked out again next time
                db.rollback()
    if len(_SYNC) > 32:
        _SYNC.clear()
    _SYNC[key] = sync
    return sync


def queue_picture_edit(snapshot_id) -> None:
    """Work out a cut's picture edit from the cut it's compared with, in the
    background (fork)."""
    try:
        from ..tasks.celery_app import send_task_safe
        from ..tasks.conform_tasks import picture_edit as task

        send_task_safe(task, str(snapshot_id))
    except Exception:  # noqa: BLE001 - worked out on the first look instead
        pass


def _shot_places(shots: list[dict]) -> list[tuple[int, str, int]]:
    """(record_in, shot ID, nth place of that ID) for each VFX label."""
    seen: dict[str, int] = {}
    out = []
    for s in sorted(shots, key=lambda s: int(s.get("in", 0) or 0)):
        sid = ((s.get("text") or "").strip().split("\n", 1)[0] or "").upper()
        n = seen.get(sid, 0)
        seen[sid] = n + 1
        out.append((int(s.get("in", 0) or 0), sid, n))
    return out


def hidden_places(shots: list[dict], hidden: list) -> set[tuple[str, int]]:
    here = {int(x) for x in hidden}
    return {(sid, n) for rin, sid, n in _shot_places(shots) if rin in here and sid}


def remap_hidden(shots: list[dict], keys: set[tuple[str, int]]) -> list[int]:
    """The new cut's places of the shots hidden before (same ID, same
    nth place)."""
    return [rin for rin, sid, n in _shot_places(shots) if (sid, n) in keys]


def _cut_rows(picture: list, tracks: list, graphics: bool) -> list:
    """The picture clips a cut list is made of: those with a source, and
    with `graphics` (fork) titles and stills with no timecode too, so a
    title cut in over a shot is its own row, not part of the shot."""
    chosen = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx")
              and t.get("pull", True) and not t.get("muted")}
    return [p for p in picture or [] if (not chosen or p.get("track") in chosen)
            and (p.get("src") is not None or (graphics and (p.get("clip") or p.get("file"))))]


def cut_list(picture: list, tracks: list, limit: int = 2000, graphics: bool = False) -> dict:
    """picture_cuts, picture_cut_names and picture_cut_sources together, from
    one look at the picture (fork)."""
    cuts = _picture_cut_list(_cut_rows(picture, tracks, graphics), over=graphics)[:limit]
    return {"cut_points": [c["frame"] for c in cuts], "cut_clips": [c["clip"] for c in cuts],
            "cut_src": [[c["src"], c["src_fps"]] if c["src"] is not None else None for c in cuts]}


def picture_cuts(picture: list, tracks: list, limit: int = 2000, graphics: bool = False) -> list[int]:
    """Where the picture really cuts (fork), record frames: each change of
    the top clip on the picture tracks (labels left out). What picture sync
    is measured against; VFX labels don't always sit on a cut."""
    pic = _cut_rows(picture, tracks, graphics)
    return [c["frame"] for c in _picture_cut_list(pic, over=graphics)][:limit]


def picture_cut_names(picture: list, tracks: list, limit: int = 2000, graphics: bool = False) -> list[str]:
    """The clip each picture cut goes to (fork), beside picture_cuts."""
    pic = _cut_rows(picture, tracks, graphics)
    return [c["clip"] for c in _picture_cut_list(pic, over=graphics)][:limit]


def picture_fx(picture: list, tracks: list) -> dict:
    """Dissolves and fades on the picture (fork), in record frames, for the
    Cut list's timeline: a dissolve where two clips on a track overlap
    (the AAF's transition steps the second clip back over the first); a
    fade from or to black where a clip has one."""
    chosen = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx")
              and t.get("pull", True) and not t.get("muted")}
    pic = [p for p in picture or [] if (not chosen or p.get("track") in chosen)]
    dissolves: list = []
    fades: list = []
    by_track: dict = {}
    for p in pic:
        by_track.setdefault(p.get("track"), []).append(p)
        if p.get("fade_in"):
            fades.append([int(p["in"]), int(p["in"]) + int(p["fade_in"]), "in"])
        if p.get("fade_out"):
            fades.append([int(p["out"]) - int(p["fade_out"]), int(p["out"]), "out"])
    for clips in by_track.values():
        clips.sort(key=lambda p: (int(p["in"]), int(p["out"])))
        for a, b in zip(clips, clips[1:]):
            if int(a["out"]) > int(b["in"]) and int(b["in"]) > int(a["in"]):
                dissolves.append([int(b["in"]), int(a["out"])])
    return {"dissolves": sorted(dissolves)[:2000], "fades": sorted(fades)[:2000]}


def picture_cut_sources(picture: list, tracks: list, limit: int = 2000, graphics: bool = False) -> list:
    """Each picture cut's source frame and rate (fork), beside picture_cuts:
    [src, src_fps] or None."""
    pic = _cut_rows(picture, tracks, graphics)
    return [[c["src"], c["src_fps"]] if c["src"] is not None else None for c in _picture_cut_list(pic, over=graphics)][:limit]


def vfx_plates(picture: list, shots: list, tracks: list, hidden: list | None = None, fps: int = 24,
               limit: int = 1500, opticals: Optional[list] = None) -> list[dict]:
    """What each VFX shot is made from (fork): for every VFX label, the clips
    seen under it, cut to the shot's length, with their source timecode,
    top track first. Comps already cut in are left out (they're the shot);
    under them, a clip that fills the frame hides what's below it, so only a
    see-through one (a key, an AniMatte, a resize that leaves room, an
    effect over the tracks below) lets the clips under it count too."""
    from ..services.conform import _layer, _src_at
    from ..services.turnover import _is_comp, _layers_through, comp_shots

    vfx_tracks = {t["name"] for t in tracks or [] if t.get("vfx")}
    seen = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx") and not t.get("muted")}
    gone = {int(x) for x in hidden or []}
    ids = comp_shots(shots, vfx_tracks)
    fx_of: dict = {}
    effects: list[dict] = []
    for o in opticals or []:
        if o.get("kind") == "clip":
            fx_of[(o.get("track"), int(o["in"]))] = o.get("fx") or []
        elif o.get("kind") == "effect" and (not seen or o.get("track") in seen):
            effects.append(o)
    rows = [p for p in picture or [] if (not seen or p.get("track") in seen) and int(p["out"]) > int(p["in"])]
    comp_keys = {(p["track"], int(p["in"])) for p in rows if _is_comp(p, ids)}
    clips_in = [p for p in rows if (p["track"], int(p["in"])) not in comp_keys]
    effects = [o for o in effects if (o["track"], int(o["in"])) not in comp_keys]
    out = []
    for s in sorted(shots or [], key=lambda s: int(s.get("in", 0) or 0)):
        if s.get("track") not in vfx_tracks:  # no VFX track chosen: none
            continue
        a, b = int(s.get("in", 0) or 0), int(s.get("out", 0) or 0)
        sid = ((s.get("text") or "").strip().split("\n", 1)[0] or "").upper()
        if not sid or b <= a or a in gone:
            continue
        here = [("clip", p) for p in clips_in if int(p["in"]) < b and int(p["out"]) > a]
        here += [("effect", o) for o in effects if int(o["in"]) < b and int(o["out"]) > a]
        edges = sorted({a, b} | {max(a, min(b, int(x["in"]))) for _k, x in here} | {max(a, min(b, int(x["out"]))) for _k, x in here})
        used: dict[int, list] = {}
        for sa, sb in zip(edges, edges[1:]):
            on: dict[int, tuple] = {}
            for kind, x in here:
                if int(x["in"]) <= sa < int(x["out"]):
                    n = _layer(x["track"])
                    # Per track the one that started last (a dissolve's
                    # incoming clip); a clip over an effect piece's place.
                    if n not in on or int(x["in"]) > int(on[n][1]["in"]) or (kind == "clip" and on[n][0] == "effect"):
                        on[n] = (kind, x)
            for n in sorted(on, reverse=True):
                kind, x = on[n]
                if kind == "effect":
                    continue  # it lays something over the tracks below: look on
                r = used.setdefault(id(x), [x, sa, sb])
                r[1], r[2] = min(r[1], sa), max(r[2], sb)
                if not (x.get("over") or _layers_through(fx_of.get((x["track"], int(x["in"]))) or [])):
                    break  # fills the frame: nothing under it is seen
        # The comps cut in for the shot, first (fork): with their own
        # effects, a resize or a warp on the comp is an optical too.
        for p in rows:
            if (p["track"], int(p["in"])) in comp_keys and int(p["in"]) < b and int(p["out"]) > a:
                used.setdefault(id(p), [p, max(a, int(p["in"])), min(b, int(p["out"]))])
        clips = []
        for p, pa, pb in used.values():
            src = _src_at(p, pa, fps)
            src_end = _src_at(p, pb, fps)
            clips.append({"track": p.get("track") or "", "clip": p.get("clip") or p.get("file") or p.get("tape") or "",
                          "in": pa, "out": pb, "src": round(src) if src is not None else None,
                          "src_out": round(src_end) if src_end is not None else None,
                          "src_fps": p.get("src_fps") or None, "tape": p.get("tape") or "",
                          "speed": p.get("speed") if p.get("speed") not in (None, 1, 1.0) else None,
                          "effects": [e for e in (p.get("effects") or []) if e != "SpatialAdapter"][:4],
                          **({"comp": True} if (p["track"], int(p["in"])) in comp_keys else {})})
        clips.sort(key=lambda c: (not c.get("comp"), -_layer(c["track"]), c["in"]))
        out.append({"shot_id": sid, "in": a, "out": b, "clips": clips[:24]})
        if len(out) >= limit:
            break
    return out


def opticals_from_picture(picture: list) -> list[dict]:
    """Opticals for a cut imported before they were read (fork): from the
    effect names, speeds, fades and overlaps its picture clips already
    carry. No settings: importing the AAF again adds them."""
    out: list[dict] = []
    by_track: dict = {}
    for p in picture or []:
        by_track.setdefault(p.get("track"), []).append(p)
        names = [e for e in (p.get("effects") or []) if e not in ("SpatialAdapter", "SubCap")]
        if names:
            speed = p.get("speed")
            fx = []
            for n in names:
                label = aaf_import.fx_label(n)
                settings = ""
                if label in ("Speed", "Timewarp", "Fit to Fill") and speed not in (None, 1, 1.0):
                    settings = "Freeze" if speed == 0 else f"{round(float(speed) * 100, 1):g}%"
                fx.append({"name": n, "label": label, "settings": settings, "keyframed": False})
            out.append({"track": p.get("track"), "in": int(p["in"]), "out": int(p["out"]), "kind": "clip",
                        "clip": p.get("clip") or "", "fx": fx})
        for side in ("fade_in", "fade_out"):
            n = int(p.get(side) or 0)
            if n:
                a = int(p["in"]) if side == "fade_in" else int(p["out"]) - n
                out.append({"track": p.get("track"), "in": a, "out": a + n, "kind": "transition", "clip": p.get("clip") or "",
                            "fx": [{"name": "VideoDissolve", "label": "Fade in" if side == "fade_in" else "Fade out",
                                    "settings": f"{n}f", "keyframed": False}]})
    for clips in by_track.values():
        clips.sort(key=lambda p: (int(p["in"]), int(p["out"])))
        for a, b in zip(clips, clips[1:]):
            if int(a["out"]) > int(b["in"]) > int(a["in"]):
                out.append({"track": b.get("track"), "in": int(b["in"]), "out": int(a["out"]), "kind": "transition",
                            "clip": b.get("clip") or "", "fx": [{"name": "Transition", "label": "Dissolve",
                                                                 "settings": f"{int(a['out']) - int(b['in'])}f", "keyframed": False}]})
    return out


def _seen_opticals(rows: list[dict], picture: list, opticals: list, tracks: list, shots: list, fps: int) -> list[dict]:
    """The opticals that are seen (fork), each with its clip's source
    timecode. A transition on a track with no picture of its own there (a
    muted title's fade) isn't one. Nor is anything under a clip that fills
    the frame on a higher track; a VFX comp doesn't count as covering, since
    with it muted the clips under it are what shows. A comp is dropped like
    any clip when one fills the frame over it (an old comp left under a
    reshoot); a see-through clip over it (a resize that leaves room, a key)
    or a gap in the cover keeps it."""
    from ..services.conform import _layer, _src_at
    from ..services.turnover import _is_comp, _layers_through, comp_shots

    vfx_tracks = {t["name"] for t in tracks or [] if t.get("vfx")}
    shown = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx") and not t.get("muted")}
    ids = comp_shots(shots or [], vfx_tracks)
    fx_of = {(o.get("track"), int(o["in"])): o.get("fx") or [] for o in opticals or [] if o.get("kind") == "clip"}
    pic = [p for p in picture or [] if (not shown or p.get("track") in shown) and int(p["out"]) > int(p["in"])]
    own: dict = {}
    for p in pic:
        own.setdefault(p.get("track"), []).append((int(p["in"]), int(p["out"])))
    for o in opticals or []:
        if o.get("kind") in ("clip", "effect"):
            own.setdefault(o.get("track"), []).append((int(o["in"]), int(o["out"])))
    block = 240
    covers: dict[int, list] = {}
    for p in pic:
        if p.get("over") or _is_comp(p, ids) or _layers_through(fx_of.get((p.get("track"), int(p["in"]))) or []):
            continue
        a, b = int(p["in"]), int(p["out"])
        for k in range(a // block, (b - 1) // block + 1):
            covers.setdefault(k, []).append((_layer(p.get("track") or ""), a, b))
    at: dict = {}
    for p in pic:
        at.setdefault(p.get("track"), []).append(p)
    out = []
    for o in rows:
        a, b = int(o["in"]), int(o["out"])
        if b <= a:
            b = a + 1
        if o.get("kind") == "transition" and not any(x < b and y > a for x, y in own.get(o.get("track"), [])):
            continue  # nothing of its own there: a muted title's fade
        n = _layer(o.get("track") or "")
        over = sorted({(x, y) for k in range(a // block, (b - 1) // block + 1) for (m, x, y) in covers.get(k, [])
                       if m > n and x < b and y > a})
        pos, seen = a, False
        for x, y in over:
            if x > pos:
                seen = True
                break
            pos = max(pos, y)
        if not seen and pos < b:
            seen = True
        if not seen:
            continue
        here = [p for p in at.get(o.get("track"), []) if int(p["in"]) <= a < int(p["out"])]
        p = max(here, key=lambda p: int(p["in"]), default=None)
        src = _src_at(p, a, fps) if p is not None else None
        if src is not None:
            o = {**o, "src": round(src), "src_fps": p.get("src_fps") or fps, "tape": p.get("tape") or ""}
        out.append(o)
    return out


def opticals_view(opticals: list, tracks: list, limit: int = 3000, picture: Optional[list] = None,
                  shots: Optional[list] = None, fps: int = 24) -> dict:
    """The opticals list (fork): effects and transitions on the picture
    tracks that are seen (not muted, not VFX labels), in record order. A
    reframe most clips share (the show's standard extraction) isn't an
    optical: it's left out and said once."""
    shown = {t["name"] for t in tracks or [] if t.get("kind") == "picture" and not t.get("vfx") and not t.get("muted")}
    names_only = not opticals and bool(picture)
    if names_only:
        opticals = opticals_from_picture(picture or [])
    rows = [o for o in opticals or [] if not shown or o.get("track") in shown]
    clips = sum(1 for o in rows if o.get("kind") == "clip") or 1
    framings: dict = {}
    for o in rows:
        for f in o.get("fx") or []:
            if f.get("label") == "Reframe":
                framings[f.get("settings") or ""] = framings.get(f.get("settings") or "", 0) + 1
    standard, count = max(framings.items(), key=lambda kv: kv[1]) if framings else ("", 0)
    if count < max(20, clips // 4):
        standard, count = "", 0
    out = []
    for o in rows:
        fx = [f for f in o.get("fx") or [] if not (standard and f.get("label") == "Reframe" and (f.get("settings") or "") == standard)]
        if fx:
            out.append({**o, "fx": fx})
    if picture and not names_only:
        out = _seen_opticals(out, picture, opticals or [], tracks, shots or [], fps)
    from ..services.conform import _layer

    # Starting together: the highest track first (fork).
    out.sort(key=lambda o: (int(o["in"]), -_layer(str(o.get("track") or "")), str(o.get("track"))))
    return {"rows": out[:limit], "standard_framing": standard or None, "standard_count": count,
            "names_only": names_only and bool(out)}


def _picture_cut_list(pic: list, over: bool = False) -> list[dict]:
    from ..services.conform import _identity, visible

    out: list[dict] = []
    prev = None
    for seg in visible(pic, over=over):
        clip = seg["clip"]
        key = (_identity(clip), int(clip.get("src") or 0) - int(clip["in"])) if clip else None
        if clip is not None and key != prev and seg["in"] > 0:
            src = clip.get("src")
            out.append({"frame": int(seg["in"]), "clip": str(clip.get("clip") or clip.get("name") or ""),
                        # The source frame on the cut's first frame (fork).
                        "src": int(src) + int(seg["in"]) - int(clip["in"]) if src is not None else None,
                        "src_fps": clip.get("src_fps") or None, "track": clip.get("track") or ""})
        prev = key
    return out


def keep_aaf(path: str, asset: Asset, file_name: Optional[str]) -> Optional[str]:
    """Put an imported AAF on the server's storage (fork); its key, or None
    when it couldn't be kept."""
    import re as _re

    try:
        from ..config import settings
        from ..services.s3_service import get_s3_client

        safe = _re.sub(r"[^A-Za-z0-9._-]+", "_", file_name or "edit.aaf").strip("._") or "edit.aaf"
        key = f"edit-aafs/{asset.project_id}/{asset.id}/{uuid.uuid4()}/{safe}"
        get_s3_client().upload_file(path, settings.s3_bucket, key, ExtraArgs={"ContentType": "application/octet-stream"})
        return key
    except Exception:  # noqa: BLE001 - the import goes on without it
        return None


def _picture_lists(row) -> dict:
    """What the pages show of a cut's picture (fork): its cuts, dissolves and
    fades, opticals and the plates under its VFX shots. Kept until the AAF is
    imported again, its tracks are chosen or a shot is hidden (cut_cache):
    don't change what comes back."""
    def make(c) -> dict:
        picture, tracks, shots = getattr(c, "picture", None) or [], c.tracks or [], c.shots or []
        opticals, fps = getattr(c, "opticals", None) or [], int(c.fps or 24)
        return {
            **cut_list(picture, tracks, graphics=True),
            "picture_fx": picture_fx(picture, tracks),
            "opticals": opticals_view(opticals, tracks, picture=picture, shots=shots, fps=fps),
            "vfx_plates": vfx_plates(picture, shots, tracks, getattr(c, "hidden_shots", None) or [], fps, opticals=opticals),
            "shot_count": len(shots),
            "picture_clips": len(picture),
        }
    columns = ("picture", "opticals", "shots", "tracks", "fps") + (("hidden_shots",) if hasattr(type(row), "hidden_shots") else ())
    return cut_cache.derived(row, "picture lists", columns, make)


def _shot_list(row) -> tuple:
    """(the row's version, its VFX shots from the AAF's labels), kept as
    _picture_lists."""
    return cut_cache.derived_with_version(row, "shots", ("shots", "reels", "tracks"), lambda c: aaf_import.build_shots(
        c.shots or [], c.reels or [], [t["name"] for t in c.tracks or [] if t.get("vfx")]))


def _cue_list(row, hidden: set[str]) -> tuple:
    """(the row's version, its music cues without the hidden music), kept as
    _picture_lists."""
    return cut_cache.derived_with_version(row, "cues", ("uses", "reels", "tracks"), lambda c: aaf_import.build_cues(
        [u for u in (c.uses or []) if u["source"] not in hidden], c.reels or [],
        [t["name"] for t in c.tracks or [] if t.get("music")]), extra=frozenset(hidden))


def _music_names(row) -> frozenset:
    """The music on a cut's chosen tracks, by its source name, kept as
    _picture_lists."""
    def make(c) -> frozenset:
        music = {t["name"] for t in c.tracks or [] if t.get("music")}
        return frozenset(u["source"] for u in (c.uses or []) if u["track"] in music)
    return cut_cache.derived(row, "music names", ("uses", "tracks"), make)


def _summary(imp: Optional[EditImport], latest: object = _UNKNOWN) -> Optional[dict]:
    if imp is None:
        return None
    return {
        **_picture_lists(imp),
        "file_name": imp.file_name,
        "sequence_name": imp.sequence_name,
        "fps": imp.fps,
        "start_frame": imp.start_frame,
        "reels": imp.reels or [],
        "tracks": imp.tracks or [],
        "updated_at": imp.updated_at.isoformat() if imp.updated_at else None,
        "frame_offset": getattr(imp, "frame_offset", None),
        **_aaf_video(imp, latest),
    }


def _aaf_video(imp: EditImport, latest: object = _UNKNOWN) -> dict:
    """Which video in the stack the current AAF goes with, and the newest
    video (fork). When a newer video was stacked and its AAF isn't imported
    yet, the trackers show the AAF's own video and say so."""
    from sqlalchemy.orm import object_session

    db = object_session(imp)
    if db is None:
        return {}
    try:
        newest = (
            db.query(AssetVersion)
            .filter(AssetVersion.asset_id == imp.asset_id, AssetVersion.deleted_at.is_(None))
            .order_by(AssetVersion.version_number.desc())
            .first()
        )
        snap = _latest_snapshot(db, imp.asset_id) if latest is _UNKNOWN else latest
        vid = getattr(snap, "version_id", None) if isinstance(snap, EditImportSnapshot) else None
        mine = db.query(AssetVersion).filter(AssetVersion.id == vid).first() if vid else None
    except Exception:  # noqa: BLE001 - extra detail only
        return {}
    if not isinstance(newest, AssetVersion):
        return {}
    out = {"newest_version_id": str(newest.id), "newest_version_number": newest.version_number}
    if isinstance(mine, AssetVersion) and mine.deleted_at is None:
        out["version_id"] = str(mine.id)
        out["version_number"] = mine.version_number
        out["newer_video_without_aaf"] = mine.id != newest.id and mine.version_number < newest.version_number
    return out


def scene_hints(rows: list[dict], edits: dict, a: float, b: float) -> list[dict]:
    """The scenes of the cut's continuity a stretch of it (seconds) runs
    through, in order, with their summaries: what a cue sheet's scene
    description says."""
    out = []
    for r in rows or []:
        s, e = r.get("start"), r.get("end")
        if s is None or e is None or e <= a or s >= b:
            continue
        overlap = min(e, b) - max(s, a)
        if overlap < min(2.0, (b - a) / 3):
            continue  # just brushing it
        key = r.get("key") or ""
        summary = (edits.get(key) or {}).get("summary") or r.get("summary") or ""
        out.append({"number": r.get("number") or "", "heading": r.get("heading") or "", "summary": summary, "start": s})
    return sorted(out, key=lambda x: x["start"])[:4]


def scene_text(hints: list[dict]) -> str:
    """"Sc 12 INT. DINER - NIGHT: Maya waits for Jack. / Sc 13 …" """
    parts = []
    for h in hints:
        head = " ".join(x for x in (f"Sc {h['number']}" if h["number"] else "", h["heading"]) if x)
        parts.append(f"{head}: {h['summary']}" if h["summary"] else head)
    return " / ".join(p for p in parts if p)[:500]


def _cue_scenes(db: Session, asset: Asset, cues: list) -> dict:
    """{cue id: hint text}, from this cut's continuity, when it's been built."""
    from ..models.continuity import ContinuityDoc

    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if not isinstance(doc, ContinuityDoc) or not isinstance(imp, EditImport) or not doc.rows:
        return {}
    fps = imp.fps or 24
    off = imp.frame_offset or 0
    out = {}
    for c in cues:
        a = (c.record_in - imp.start_frame + off) / fps
        b = (c.record_out - imp.start_frame + off) / fps
        out[c.id] = scene_text(scene_hints(doc.rows, doc.edits or {}, a, b))
    return out


def _cue_rows(db: Session, asset: Asset) -> list[dict]:
    cues = db.query(MusicCue).filter(MusicCue.asset_id == asset.id).order_by(MusicCue.position).all()
    sources = _sources_for(db, asset.project_id, {c.source_name for c in cues})
    try:
        hints = _cue_scenes(db, asset, cues)
    except Exception:  # noqa: BLE001 - a hint is a nicety
        hints = {}
    out = []
    for c in cues:
        s = sources.get(c.source_name)
        out.append({
            "id": str(c.id),
            "cue_number": c.cue_number,
            "reel": c.reel,
            "source_name": c.source_name,
            "record_in": c.record_in,
            "record_out": c.record_out,
            "fade_in": int(getattr(c, "fade_in", 0) or 0),
            "fade_out": int(getattr(c, "fade_out", 0) or 0),
            "usage": c.usage,
            "scene": getattr(c, "scene", "") or "",
            "scene_hint": hints.get(c.id, ""),
            "thumb_t": getattr(c, "thumb_t", None),
            "notes": c.notes,
            "needs_review": c.needs_review,
            "hidden": c.hidden,
            **{f: (getattr(s, f) if s else "") for f in SOURCE_FIELDS},
            "files": music_files_out(getattr(s, "files", None) if s else None),
        })
    return out


MUSIC_SLOTS = ("temp", "master")


def music_files_out(files: Optional[dict]) -> dict:
    """A piece of music's temp and master (fork), as the cue sheet shows
    them: no storage keys, just whether each is a file here or a link."""
    out: dict = {}
    for slot in MUSIC_SLOTS:
        f = (files or {}).get(slot)
        if isinstance(f, dict) and (f.get("key") or f.get("url")):
            out[slot] = {"name": f.get("name") or "", "size": f.get("size"), "type": f.get("type") or "",
                         "at": f.get("at"), "by": f.get("by") or "", "link": f.get("url") or None}
    hist = [h for h in (files or {}).get("history") or [] if isinstance(h, dict)]
    if hist:
        out["history"] = [{"slot": h.get("slot"), "name": h.get("name") or "", "at": h.get("at"),
                           "link": h.get("url") or None} for h in hist[-20:]]
    return out


def _require_ready(db: Session, version_id: Optional[uuid.UUID]) -> None:
    """An AAF waits for its video (fork): until the upload and processing are
    done there's no whole file to check picture sync against, and a check
    that fails then isn't tried again on its own."""
    if version_id is None:
        return
    v = db.query(AssetVersion).filter(AssetVersion.id == version_id).first()
    status = getattr(v, "processing_status", None)
    status = getattr(status, "value", status)
    if status in ("uploading", "processing"):
        raise HTTPException(
            status_code=409,
            detail="This video is still uploading or processing. Import its AAF once it's ready.",
        )


@router.post("/assets/{asset_id}/edit-import")
async def import_aaf(
    asset_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    version_id: Optional[uuid.UUID] = Form(None),
    #: Read and save it after answering (fork): the answer is a job to
    #: follow, and the page can be left while the AAF is read.
    background: bool = Form(False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Read an AAF exported from Avid for this video. Replaces the last import;
    the music details typed so far stay, and so do the track choices for
    tracks with the same names.

    One AAF per video in the stack (fork): `version_id` says which video it
    goes with (the newest when not given). Its AAF is replaced; an older
    video's is kept as that cut in the history and the current cut is left
    alone. Picture sync is then found in the background."""
    asset = _asset(db, asset_id, current_user, editor=True)
    newest = _latest_version_id(db, asset.id)
    target = newest
    if version_id is not None and version_id != newest:
        v = (
            db.query(AssetVersion)
            .filter(AssetVersion.id == version_id, AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
            .first()
        )
        if v is None:
            raise HTTPException(status_code=400, detail="That version isn't in this cut's stack")
        target = v.id
    _require_ready(db, target)
    fd, path = tempfile.mkstemp(suffix=".aaf")
    try:
        size = 0
        with os.fdopen(fd, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_AAF_BYTES:
                    raise HTTPException(status_code=413, detail="That AAF is too large (200 MB at most). Export it without media.")
                out.write(chunk)
        if background:
            job = import_jobs.start(asset.id, file.filename, current_user.id)
            background_tasks.add_task(run_import_job, job, asset.id, path, target, newest, current_user.id, file.filename)
            path = None  # the job reads it, and removes it
            return {"job": job, "state": "queued"}
        try:
            data = aaf_import.read_aaf(path)
        except aaf_import.AafError as err:
            raise HTTPException(status_code=422, detail=str(err))
        # The AAF itself is kept (fork): a turnover export reuses its clips
        # and effects. Not keeping it never stops the import.
        aaf_key = keep_aaf(path, asset, file.filename)
    finally:
        if path:
            try:
                os.unlink(path)
            except OSError:
                pass

    # Cancelled in the browser while it was read (fork): nothing is saved.
    if await request.is_disconnected():
        raise HTTPException(status_code=499, detail="Import cancelled")
    return apply_import(db, asset, data, target, newest, current_user, file.filename, aaf_key)


def run_import_job(job: str, asset_id: uuid.UUID, path: str, target, newest, user_id: uuid.UUID, filename: Optional[str]) -> None:
    """An import read and saved after the upload was answered (fork): its
    state in import_jobs, for the page that started it, or any page."""
    from ..database import SessionLocal

    db = SessionLocal()
    try:
        import_jobs.update(job, state="reading")
        try:
            data = aaf_import.read_aaf(path)
        except aaf_import.AafError as err:
            import_jobs.update(job, state="failed", error=str(err)[:500])
            return
        if import_jobs.get(job).get("state") == "cancelled":
            return
        asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
        user = db.query(User).filter(User.id == user_id).first()
        if asset is None or user is None:
            import_jobs.update(job, state="failed", error="That cut isn't here any more")
            return
        import_jobs.update(job, state="saving")
        aaf_key = keep_aaf(path, asset, filename)
        out = apply_import(db, asset, data, target, newest, user, filename, aaf_key)
        import_jobs.update(job, state="done", replaced=bool(out.get("replaced")), older=out.get("older"),
                           sequence=(data.sequence_name or "")[:200])
    except Exception as exc:  # noqa: BLE001 - said on the job, not lost
        db.rollback()
        import_jobs.update(job, state="failed", error=f"Couldn't import that AAF: {exc}"[:500])
    finally:
        db.close()
        try:
            os.unlink(path)
        except OSError:
            pass


@router.get("/edit-import/jobs/{job}")
def import_job(job: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Where a background import is (fork): queued, reading, saving, done or failed."""
    st = import_jobs.get(job)
    if not st:
        raise HTTPException(status_code=404, detail="That import isn't known (it may have finished a while ago)")
    _asset(db, uuid.UUID(st["asset_id"]), current_user)
    return {"job": job, **st}


@router.delete("/edit-import/jobs/{job}", status_code=204)
def cancel_import_job(job: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Stop a background import before it's saved (fork)."""
    st = import_jobs.get(job)
    if not st:
        return
    _asset(db, uuid.UUID(st["asset_id"]), current_user, editor=True)
    if st.get("state") in ("queued", "reading"):
        import_jobs.update(job, state="cancelled")


def apply_import(db: Session, asset: Asset, data, target, newest, current_user: User, filename: Optional[str],
                 aaf_key: Optional[str]) -> dict:
    """Save an AAF that's been read (fork): the cut, its history entry, the
    trackers rebuilt. Shared by the import that waits and the one that runs
    in the background."""
    file = SimpleNamespace(filename=filename)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    previous = {t["name"]: t for t in (imp.tracks if imp else [])}
    music_default = set(aaf_import.default_music_tracks(data.tracks))
    vfx_default = set(aaf_import.default_vfx_tracks(data.tracks, data.shots))
    tracks = []
    for t in data.tracks:
        prev = previous.get(t["name"])
        tracks.append({
            **t,
            "music": prev["music"] if prev else t["name"] in music_default,
            "vfx": prev["vfx"] if prev else t["name"] in vfx_default,
            # Picture tracks VFX pulls read from: all but the label track,
            # until someone chooses.
            "pull": prev.get("pull", t["kind"] == "picture" and t["name"] not in vfx_default) if prev
            else (t["kind"] == "picture" and t["name"] not in vfx_default),
        })
    if target is not None and newest is not None and target != newest:
        return _import_older(db, asset, imp, data, tracks, target, current_user, file.filename, aaf_key)
    if imp is None:
        imp = EditImport(asset_id=asset.id, project_id=asset.project_id, created_by=current_user.id)
        db.add(imp)
    # The cut being replaced (fork): what was typed on its cues, and its
    # hidden VFX labels, follow each to what it became in the new cut,
    # traced through the picture edit between them.
    old_shots, old_hidden = list(imp.shots or []), list(getattr(imp, "hidden_shots", None) or [])
    edit = picture_edit(imp.picture or [], imp.tracks or [], data.picture or [], tracks) if imp.uses or imp.shots else None
    try:
        old_cues = aaf_import.build_cues(
            [u for u in (imp.uses or []) if u["source"] not in _hidden_sources(db, asset.project_id)],
            imp.reels or [], [t["name"] for t in imp.tracks or [] if t.get("music")])
    except Exception:  # noqa: BLE001
        old_cues = []
    # ADR lines remember their picture in the cut being replaced (fork).
    from ..services import adr_follow

    adr_follow.anchor_missing(db, asset.id, imp)
    imp.file_name = (file.filename or "edit.aaf")[:500]
    imp.sequence_name = data.sequence_name[:500]
    imp.fps = data.fps
    imp.start_frame = data.start_frame
    imp.reels = data.reels
    imp.tracks = tracks
    imp.uses = data.uses
    imp.picture = data.picture
    imp.opticals = getattr(data, "opticals", None) or []
    imp.aaf_key = aaf_key
    imp.shots = data.shots
    imp.hidden_shots = carry_hidden(old_shots, old_hidden, data.shots or [], edit, int(data.fps or 24))
    # A new export may sit differently: check the picture again.
    imp.frame_offset = None
    # …and they move to where that picture is in the new cut.
    adr_follow.follow(db, asset.id, imp)
    # Same version as the last import of this video: a correction (wrong
    # In/Out, wrong export), so it replaces that history entry. A new
    # version makes a new cut in the history.
    version_id = target
    last = _snapshot_for(db, asset.id, version_id)
    replaced = isinstance(last, EditImportSnapshot)
    now = datetime.now(timezone.utc)
    if replaced:
        last.imported_at = now
        last.file_name, last.sequence_name, last.fps, last.start_frame = imp.file_name, imp.sequence_name, imp.fps, imp.start_frame
        last.reels, last.tracks, last.uses, last.shots = imp.reels, tracks, imp.uses, imp.shots
        last.picture = imp.picture
        last.opticals = imp.opticals
        last.aaf_key = aaf_key
        last.frame_offset = None  # checked again, as on the import
        last.created_by = current_user.id
    else:
        db.add(EditImportSnapshot(
            project_id=asset.project_id, asset_id=asset.id, version_id=version_id,
            file_name=imp.file_name, sequence_name=imp.sequence_name, fps=imp.fps, start_frame=imp.start_frame,
            reels=imp.reels, tracks=tracks, uses=imp.uses, shots=imp.shots, picture=imp.picture,
            opticals=imp.opticals, aaf_key=aaf_key,
            created_by=current_user.id, imported_at=now,
        ))
    db.flush()
    _rebuild(db, asset, imp, before_cut={"cues": old_cues, "sync": edit})
    db.commit()
    db.refresh(imp)
    # A new export may sit differently: ready-made previews wait for the
    # sync to be confirmed again (their clips are cleared).
    vfx_previews.request(asset.id, confirm=False)
    snap = _snapshot_for(db, asset.id, version_id)
    if isinstance(snap, EditImportSnapshot):
        picture_sync.queue(snap.id)
        queue_picture_edit(snap.id)
    return {"import": _summary(imp), "cues": _cue_rows(db, asset), "hidden": _hidden_in(db, asset, imp),
            "replaced": replaced}


def _import_older(db: Session, asset: Asset, imp, data, tracks: list, version_id: uuid.UUID, user: User, file_name: Optional[str],
                  aaf_key: Optional[str] = None) -> dict:
    """An AAF for an older video in the stack (fork): it's that cut in the
    history, replacing any AAF it had; the current cut stays as it is."""
    now = datetime.now(timezone.utc)
    snap = _snapshot_for(db, asset.id, version_id)
    replaced = isinstance(snap, EditImportSnapshot)
    fields = dict(
        file_name=(file_name or "edit.aaf")[:500],
        sequence_name=data.sequence_name[:500], fps=data.fps, start_frame=data.start_frame,
        reels=data.reels, tracks=tracks, uses=data.uses, shots=data.shots, picture=data.picture,
        opticals=getattr(data, "opticals", None) or [], aaf_key=aaf_key,
    )
    if replaced:
        for k, val in fields.items():
            setattr(snap, k, val)
        snap.frame_offset = None
        snap.imported_at = now
        snap.created_by = user.id
    else:
        v = db.query(AssetVersion).filter(AssetVersion.id == version_id).first()
        # In the history where its video is, not after the current cut.
        snap = EditImportSnapshot(
            project_id=asset.project_id, asset_id=asset.id, version_id=version_id,
            created_by=user.id, imported_at=now, created_at=getattr(v, "created_at", None) or now, **fields,
        )
        db.add(snap)
    db.commit()
    picture_sync.queue(snap.id)
    queue_picture_edit(snap.id)
    v = db.query(AssetVersion).filter(AssetVersion.id == version_id).first()
    return {
        "import": _summary(imp), "cues": _cue_rows(db, asset) if imp else [],
        "hidden": _hidden_in(db, asset, imp) if imp else [], "replaced": replaced,
        "older": {"snapshot_id": str(snap.id), "version_id": str(version_id), "version_number": getattr(v, "version_number", None)},
    }


@router.get("/assets/{asset_id}/cue-sheet")
def get_cue_sheet(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    return big_json(cue_payload(db, _asset(db, asset_id, current_user)), request)


def cue_payload(db: Session, asset: Asset) -> dict:
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    latest = _latest_snapshot(db, asset.id) if imp else None
    return {
        "import": _summary(imp, latest),
        "cues": _cue_rows(db, asset) if imp else [],
        "hidden": _hidden_in(db, asset, imp) if imp else [],
        "changes": _changes(db, latest, "music") if imp else None,
        "compare": _compare_info(db, latest) if imp else None,
    }


class TrackChoice(BaseModel):
    music: list[str] = Field(default_factory=list)
    vfx: list[str] = Field(default_factory=list)
    #: Picture tracks VFX pulls read from (None: leave as they are).
    pull: Optional[list[str]] = None


@router.put("/assets/{asset_id}/edit-import/tracks")
def choose_tracks(
    asset_id: uuid.UUID,
    body: TrackChoice,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    music, vfx = set(body.music), set(body.vfx)
    pull = set(body.pull) if body.pull is not None else None
    imp.tracks = [{**t, "music": t["name"] in music, "vfx": t["name"] in vfx,
                   "pull": (t["name"] in pull) if pull is not None else t.get("pull", t.get("kind") == "picture" and not t.get("vfx"))}
                  for t in imp.tracks]
    snap = _latest_snapshot(db, asset.id)
    if snap is not None:
        snap.tracks = imp.tracks
    db.flush()
    _rebuild(db, asset, imp)
    db.commit()
    db.refresh(imp)
    vfx_previews.request(asset.id)
    return {"import": _summary(imp), "cues": _cue_rows(db, asset), "hidden": _hidden_in(db, asset, imp)}


class HideMusic(BaseModel):
    source_name: str = Field(min_length=1, max_length=500)
    hidden: bool = True


@router.put("/assets/{asset_id}/music-hidden")
def hide_music(
    asset_id: uuid.UUID,
    body: HideMusic,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Leave a piece of music off the cue sheet (or put it back), in this and
    every cut of the project. The cues are renumbered without it."""
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    src = _sources_for(db, asset.project_id, {body.source_name}).get(body.source_name)
    if src is None:
        src = MusicSource(project_id=asset.project_id, source_name=body.source_name, title=aaf_import.clean_title(body.source_name))
        db.add(src)
    src.hidden = body.hidden
    db.flush()
    _rebuild(db, asset, imp)
    db.commit()
    return {"import": _summary(imp), "cues": _cue_rows(db, asset), "hidden": _hidden_in(db, asset, imp)}


class CueEdit(BaseModel):
    #: Take the cue off the sheet (true) or put it back (false).
    hidden: Optional[bool] = None
    usage: Optional[str] = Field(default=None, max_length=50)
    scene: Optional[str] = Field(default=None, max_length=500)
    #: Thumbnail at these seconds of the cut; below 0 puts back the default.
    thumb_t: Optional[float] = None
    notes: Optional[str] = Field(default=None, max_length=5000)
    title: Optional[str] = Field(default=None, max_length=500)
    composer: Optional[str] = Field(default=None, max_length=500)
    publisher: Optional[str] = Field(default=None, max_length=500)
    pro: Optional[str] = Field(default=None, max_length=200)
    license_status: Optional[str] = Field(default=None, max_length=100)


def apply_cue_edit(db: Session, asset: Asset, cue_id: uuid.UUID, body: "CueEdit", who: "Who") -> dict:
    """Usage and notes belong to the cue; title, composer, publisher, PRO and
    licence to the music (every use of it). Each change is logged."""
    cue = db.query(MusicCue).filter(MusicCue.id == cue_id, MusicCue.asset_id == asset.id).first()
    if cue is None:
        raise HTTPException(status_code=404, detail="Cue not found")
    target = cue.source_name
    if body.usage is not None:
        log_change(db, asset.project_id, "music", target, f"usage ({cue.cue_number})", cue.usage or "", body.usage.strip(), who)
        cue.usage = body.usage.strip()
    if body.thumb_t is not None:
        cue.thumb_t = round(body.thumb_t, 3) if body.thumb_t >= 0 else None
    if body.scene is not None:
        log_change(db, asset.project_id, "music", target, f"scene ({cue.cue_number})", cue.scene or "", body.scene.strip(), who)
        cue.scene = body.scene.strip()
    if body.notes is not None:
        log_change(db, asset.project_id, "music", target, f"notes ({cue.cue_number})", cue.notes or "", body.notes, who)
        cue.notes = body.notes
    if body.hidden is not None and body.hidden != cue.hidden:
        log_change(db, asset.project_id, "music", target, f"hidden ({cue.cue_number})", str(bool(cue.hidden)), str(body.hidden), who)
        cue.hidden = body.hidden
        db.flush()
        _renumber(db, asset)
    changes = {f: getattr(body, f) for f in SOURCE_FIELDS if getattr(body, f) is not None}
    if changes:
        src = _sources_for(db, asset.project_id, {cue.source_name}).get(cue.source_name)
        if src is None:
            src = MusicSource(project_id=asset.project_id, source_name=cue.source_name)
            db.add(src)
        for f, v in changes.items():
            log_change(db, asset.project_id, "music", target, f, getattr(src, f, "") or "", v.strip(), who)
            setattr(src, f, v.strip())
    db.commit()
    return {"cues": _cue_rows(db, asset)}


@router.post("/assets/{asset_id}/cues/fill-scenes")
def fill_scenes(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Fill each cue's empty scene description from the cut's continuity.
    Nothing typed is changed."""
    asset = _asset(db, asset_id, current_user, editor=True)
    cues = db.query(MusicCue).filter(MusicCue.asset_id == asset.id).all()
    hints = _cue_scenes(db, asset, cues)
    who = Who.member(current_user)
    filled = 0
    for c in cues:
        hint = hints.get(c.id)
        if hint and not (c.scene or "").strip():
            log_change(db, asset.project_id, "music", c.source_name, f"scene ({c.cue_number})", "", hint, who)
            c.scene = hint
            filled += 1
    db.commit()
    return {"filled": filled, "cues": _cue_rows(db, asset)}


@router.patch("/assets/{asset_id}/cues/{cue_id}")
def edit_cue(
    asset_id: uuid.UUID,
    cue_id: uuid.UUID,
    body: CueEdit,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset = _asset(db, asset_id, current_user, editor=True)
    return apply_cue_edit(db, asset, cue_id, body, Who.member(current_user))


@router.get("/assets/{asset_id}/cue-sheet.csv")
def export_cue_sheet(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset = _asset(db, asset_id, current_user)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="No cue sheet yet")
    fps = imp.fps or 24
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Cue", "Reel", "Title", "Composer", "Publisher", "PRO", "Usage", "Scene", "In", "Out", "Reel TC in", "Reel TC out",
                "Duration", "Licence", "Source", "Notes"])
    rtc = lambda f: aaf_import.reel_timecode(f, imp.reels or [], imp.start_frame or 0, fps)  # noqa: E731
    for c in _cue_rows(db, asset):
        if c["hidden"]:
            continue
        secs = round((c["record_out"] - c["record_in"]) / fps)
        w.writerow([
            c["cue_number"], c["reel"], c["title"], c["composer"], c["publisher"], c["pro"], c["usage"],
            c["scene"] or c["scene_hint"], aaf_import.timecode(c["record_in"], fps), aaf_import.timecode(c["record_out"], fps),
            rtc(c["record_in"]), rtc(c["record_out"]),
            f"{secs // 60}:{secs % 60:02d}", c["license_status"], c["source_name"], c["notes"],
        ])
    name = (asset.name or "cue-sheet").rsplit(".", 1)[0]
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{name} cue sheet.csv"'},
    )


VFX_FIELDS = ("description", "status", "vendor", "due_date", "notes")


@router.get("/assets/{asset_id}/vfx")
def get_vfx(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """Where each VFX shot is in this cut (from the AAF's labels), with what
    the project knows about it."""
    return big_json(vfx_payload(db, _asset(db, asset_id, current_user)), request)


def tracker_rows(db: Session, asset: Asset, imp: EditImport) -> list[dict]:
    """The VFX tracker's rows: each place a shot is cut in, with what the
    project knows about it now. Without its pull (vfx_payload adds it)."""
    _version, shots = _shot_list(imp)
    hidden_here = {int(x) for x in (getattr(imp, "hidden_shots", None) or [])}
    ids = {s["shot_id"] for s in shots}
    info = {}
    if ids:
        info = {
            r.shot_id: r
            for r in db.query(VfxShotInfo).filter(
                VfxShotInfo.project_id == asset.project_id, VfxShotInfo.shot_id.in_(list(ids)),
            ).all()
        }
    rows = []
    for i, s in enumerate(shots):
        r = info.get(s["shot_id"])
        rows.append({
            "key": f"{i}",
            **s,
            **{f: (getattr(r, f) if r else "") for f in VFX_FIELDS},
            "hidden": (bool(r.hidden) if r else False) or s["record_in"] in hidden_here,
            # Hidden everywhere (the shot) or just here (this place).
            "hidden_everywhere": bool(r.hidden) if r else False,
            "handles": r.handles if r else None,
            "extra": dict(r.extra or {}) if r else {},
        })
    return rows


def vfx_payload(db: Session, asset: Asset) -> dict:
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    settings_row = db.query(VfxSettings).filter(VfxSettings.project_id == asset.project_id).first()
    columns = list(settings_row.columns or []) if settings_row else []
    handles = settings_row.handles if settings_row else 8
    if imp is None:
        return {"import": None, "shots": [], "columns": columns, "handles": handles}
    vfx = [t["name"] for t in imp.tracks if t.get("vfx")]
    lists = _picture_lists(imp)
    rows = tracker_rows(db, asset, imp)
    # What each shot's pull would be (fork), from the picture under it. Kept
    # while the AAF, the shots shown and their handles stay the same.
    has_picture = bool(lists["picture_clips"]) and isinstance(imp.tracks, list)
    if has_picture:
        try:
            from ..services import vfx_pulls
            seen = [{"key": r["key"], "shot_id": r["shot_id"], "record_in": r["record_in"], "record_out": r["record_out"],
                     "handles": r["handles"]} for r in rows if not r["hidden"]]

            def pulls_of(c) -> dict:
                events = vfx_pulls.join_plates(vfx_pulls.build_pulls(
                    seen, _pull_picture(c, list(c.picture or [])), c.tracks, vfx, int(handles or 8)))
                return vfx_pulls.summary(events, int(c.fps or 24))

            pulls = cut_cache.derived(imp, "pulls", ("picture", "tracks", "fps"), pulls_of,
                                      extra=(int(handles or 8), tuple(tuple(r.values()) for r in seen)))
            for r in rows:
                r["source"] = pulls.get(r["key"]) or ({"missing": True, "plates": 0} if not r["hidden"] else None)
        except Exception:  # noqa: BLE001 - the list still shows without it
            pass
    latest = _latest_snapshot(db, asset.id)
    return {"import": _summary(imp, latest), "shots": rows, "columns": columns, "handles": handles,
            "changes": _changes(db, latest, "vfx"),
            "compare": _compare_info(db, latest),
            "previews": vfx_previews.public_state(asset.id), "has_picture": has_picture}


def _pull_picture(imp, picture: list) -> list:
    """The picture clips on the tracks chosen for pulls (never the label track)."""
    chosen = {t["name"] for t in imp.tracks
              if t.get("pull", t.get("kind") == "picture" and not t.get("vfx")) and not t.get("vfx")}
    return [p for p in picture if p["track"] in chosen]


class VfxEdit(BaseModel):
    description: Optional[str] = Field(default=None, max_length=5000)
    status: Optional[str] = Field(default=None, max_length=50)
    vendor: Optional[str] = Field(default=None, max_length=200)
    due_date: Optional[str] = Field(default=None, pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    notes: Optional[str] = Field(default=None, max_length=5000)
    hidden: Optional[bool] = None
    #: Handle frames each side for this shot; -1 goes back to the project's default.
    handles: Optional[int] = Field(default=None, ge=-1, le=500)
    #: The project's own columns: key -> value; "" clears one.
    extra: Optional[dict[str, str]] = None


def apply_vfx_edit(db: Session, project_id: uuid.UUID, shot_id: str, body: "VfxEdit", who: "Who") -> dict:
    """Change a shot's details (app or tracker link), logging each change."""
    shot_id = shot_id.strip()[:200]
    if not shot_id:
        raise HTTPException(status_code=422, detail="Shot ID is empty")
    row = db.query(VfxShotInfo).filter(VfxShotInfo.project_id == project_id, VfxShotInfo.shot_id == shot_id).first()
    if row is None:
        row = VfxShotInfo(project_id=project_id, shot_id=shot_id, description="", status="", vendor="",
                          due_date="", notes="", hidden=False, extra={})
        db.add(row)
    for f in VFX_FIELDS:
        v = getattr(body, f)
        if v is not None:
            v = v.strip() if f != "notes" and f != "description" else v
            log_change(db, project_id, "vfx", shot_id, f, getattr(row, f, "") or "", v, who)
            setattr(row, f, v)
    if body.hidden is not None:
        log_change(db, project_id, "vfx", shot_id, "hidden", str(bool(row.hidden)), str(body.hidden), who)
        row.hidden = body.hidden
    if body.handles is not None:
        new = None if body.handles < 0 else body.handles
        log_change(db, project_id, "vfx", shot_id, "handles", "" if row.handles is None else str(row.handles),
                   "" if new is None else str(new), who)
        row.handles = new
    if body.extra:
        extra = dict(row.extra or {})
        for k, v in body.extra.items():
            k = str(k)[:40]
            v = (v or "")[:5000]
            log_change(db, project_id, "vfx", shot_id, f"extra:{k}", extra.get(k, ""), v, who)
            if v.strip():
                extra[k] = v
            else:
                extra.pop(k, None)
        row.extra = extra
    db.commit()
    if body.handles is not None or body.hidden is not None:
        vfx_previews.request_project(db, project_id)
    return {"shot_id": shot_id, **{f: getattr(row, f) for f in VFX_FIELDS},
            "hidden": bool(row.hidden), "handles": row.handles, "extra": dict(row.extra or {})}


@router.patch("/projects/{project_id}/vfx/{shot_id}")
def edit_vfx_shot(
    project_id: uuid.UUID,
    shot_id: str,
    body: VfxEdit,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """A shot's details, for every place it's cut in, in every cut."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    return apply_vfx_edit(db, project_id, shot_id, body, Who.member(current_user))


class VfxColumn(BaseModel):
    key: str = Field(min_length=1, max_length=40, pattern=r"^[a-z0-9_]+$")
    label: str = Field(min_length=1, max_length=60)


class VfxSettingsBody(BaseModel):
    columns: Optional[list[VfxColumn]] = Field(default=None, max_length=20)
    handles: Optional[int] = Field(default=None, ge=0, le=500)


@router.put("/projects/{project_id}/vfx-settings")
def set_vfx_settings(
    project_id: uuid.UUID,
    body: VfxSettingsBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The project's own tracker columns, in order, and its default handles
    (fork). Removing a column keeps its values on the shots, so adding it back
    by the same key restores them."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    row = db.query(VfxSettings).filter(VfxSettings.project_id == project_id).first()
    if row is None:
        row = VfxSettings(project_id=project_id, columns=[], handles=8)
        db.add(row)
    if body.columns is not None:
        seen: set[str] = set()
        cols = []
        for c in body.columns:
            if c.key in seen:
                continue
            seen.add(c.key)
            cols.append({"key": c.key, "label": c.label.strip() or c.key})
        row.columns = cols
    if body.handles is not None:
        row.handles = body.handles
    db.commit()
    if body.handles is not None:
        vfx_previews.request_project(db, project_id)
    return {"columns": list(row.columns or []), "handles": row.handles}



# ── Cut history (fork) ─────────────────────────────────────────────────────


@router.get("/projects/{project_id}/edit-history")
def edit_history(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Every AAF imported in the project, newest first, or in the order put
    by hand (fork). `current`: the cut its video's trackers show."""
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    rows = (
        db.query(EditImportSnapshot, Asset.name)
        .join(Asset, Asset.id == EditImportSnapshot.asset_id)
        .filter(EditImportSnapshot.project_id == project_id, Asset.deleted_at.is_(None))
        .order_by(func.coalesce(EditImportSnapshot.sort_at, EditImportSnapshot.created_at).desc())
        .limit(200)
        .all()
    )
    currents: dict = {}
    for snap, _ in rows:
        if snap.asset_id not in currents:
            try:
                latest = _latest_snapshot(db, snap.asset_id)
                currents[snap.asset_id] = latest.id if isinstance(latest, EditImportSnapshot) else None
            except Exception:  # noqa: BLE001 - the list still shows
                currents[snap.asset_id] = None
    labels = _version_labels(db, [snap for snap, _ in rows])
    out = []
    for snap, name in rows:
        out.append({
            **_snap_info(snap, name or "", labels.get(snap.id)),
            "current": currents.get(snap.asset_id) == snap.id,
            "shot_count": len(_snap_shots(snap)),
            "music_count": len(_music_names(snap)),
        })
    return out


@router.get("/projects/{project_id}/running-times")
def running_times(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Every cut's running time, whole and by reel (fork), oldest first, in
    the cut history's order. A reel runs from its break to the next; the cut
    from its first picture to its last."""
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    rows = (
        db.query(EditImportSnapshot, Asset.name)
        .join(Asset, Asset.id == EditImportSnapshot.asset_id)
        .filter(EditImportSnapshot.project_id == project_id, Asset.deleted_at.is_(None))
        .order_by(func.coalesce(EditImportSnapshot.sort_at, EditImportSnapshot.created_at).asc())
        .limit(200)
        .all()
    )
    out = []
    for snap, name in rows:
        pic, _tracks = _snap_picture(db, snap)
        ins = [int(p["in"]) for p in pic if p.get("in") is not None]
        outs = [int(p["out"]) for p in pic if p.get("out") is not None]
        if not ins:
            continue
        a, b = min(ins), max(outs)
        breaks = sorted((int(r["reel"]), int(r["frame"])) for r in (snap.reels or []))
        reels = []
        for i, (reel, f) in enumerate(breaks):
            nxt = breaks[i + 1][1] if i + 1 < len(breaks) else b
            lo, hi = max(a, f), min(b, nxt)
            if hi > lo:
                reels.append({"reel": reel, "frames": hi - lo})
        out.append({**_snap_info(snap, name or ""), "fps": snap.fps or 24, "start": a, "end": b,
                    "total": b - a, "reels": reels or [{"reel": 1, "frames": b - a}]})
    return out


def _snap_picture(db: Session, snap: EditImportSnapshot) -> tuple[list, list]:
    """(picture clips on the pull tracks, tracks) of a cut. Cuts imported
    before snapshots kept their picture fall back to the video's import when
    this is still the cut it holds."""
    picture = list(getattr(snap, "picture", None) or [])
    tracks = list(snap.tracks or [])
    if not picture:
        imp = db.query(EditImport).filter(EditImport.asset_id == snap.asset_id).first()
        latest = _latest_snapshot(db, snap.asset_id)
        if isinstance(imp, EditImport) and isinstance(latest, EditImportSnapshot) and latest.id == snap.id:
            picture, tracks = list(imp.picture or []), list(imp.tracks or [])
    chosen = {t["name"] for t in tracks if t.get("pull", t.get("kind") == "picture" and not t.get("vfx")) and not t.get("vfx")}
    return [p for p in picture if p.get("track") in chosen and not p.get("over")], tracks


@router.get("/assets/{asset_id}/cut-diff")
def cut_diff_list(
    asset_id: uuid.UUID,
    against: Optional[uuid.UUID] = None,
    to: Optional[uuid.UUID] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """The picture change list (fork): what's seen in this cut against an
    earlier one (by default the cut imported before it), event by event,
    with the VFX shots and music cues each change touches."""
    asset = _asset(db, asset_id, current_user)
    new_snap = _snapshot(db, to, current_user)[0] if to else _latest_snapshot(db, asset.id)
    if not isinstance(new_snap, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="Import this cut's AAF first")
    old_snap = _snapshot(db, against, current_user)[0] if against else _snapshot_before(db, new_snap)
    if not isinstance(old_snap, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="There's no earlier cut to compare with")
    if old_snap.project_id != new_snap.project_id:
        raise HTTPException(status_code=400, detail="Those cuts are in different projects")
    return big_json(cut_diff_body(db, old_snap, new_snap), request)


@router.get("/assets/{asset_id}/cut-diff/sound")
def cut_diff_sound(
    asset_id: uuid.UUID,
    against: Optional[uuid.UUID] = None,
    to: Optional[uuid.UUID] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Change lists for sound (fork): a zip of per-reel change lists and the
    old and new EDLs, for the same two cuts as the change list."""
    from fastapi.responses import Response

    from ..services import sound_changes

    asset = _asset(db, asset_id, current_user)
    new_snap = _snapshot(db, to, current_user)[0] if to else _latest_snapshot(db, asset.id)
    if not isinstance(new_snap, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="Import this cut's AAF first")
    old_snap = _snapshot(db, against, current_user)[0] if against else _snapshot_before(db, new_snap)
    if not isinstance(old_snap, EditImportSnapshot) or old_snap.project_id != new_snap.project_id:
        raise HTTPException(status_code=404, detail="There's no earlier cut to compare with")
    new_pic, new_tracks = _snap_picture(db, new_snap)
    old_pic, old_tracks = _snap_picture(db, old_snap)
    if not new_pic or not old_pic:
        raise HTTPException(status_code=404, detail="One of the cuts has no picture in its AAF")
    diff = cut_diff.compare_cuts(old_pic, old_tracks, new_pic, new_tracks)
    name = re.sub(r"[^A-Za-z0-9 _.-]", "", (new_snap.sequence_name or asset.name or "Cut"))[:60] or "Cut"
    data = sound_changes.package(
        name=name, diff=diff, old_pic=old_pic, old_tracks=old_tracks, new_pic=new_pic, new_tracks=new_tracks,
        fps_old=old_snap.fps or 24, fps_new=new_snap.fps or 24, reels_old=old_snap.reels or [], reels_new=new_snap.reels or [],
    )
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{name} sound change lists.zip"'})


def cut_diff_body(db: Session, old_snap: EditImportSnapshot, new_snap: EditImportSnapshot) -> dict:
    """The change list between two cuts (fork): for the page and for a
    tracker link."""
    names = {a.id: a.name for a in db.query(Asset).filter(Asset.id.in_([new_snap.asset_id, old_snap.asset_id])).all()}
    body = {
        "from": {**_snap_info(old_snap, names.get(old_snap.asset_id, "")), "fps": old_snap.fps, "start_frame": old_snap.start_frame,
                 "frame_offset": int(getattr(old_snap, "frame_offset", 0) or 0)},
        "to": {**_snap_info(new_snap, names.get(new_snap.asset_id, "")), "fps": new_snap.fps, "start_frame": new_snap.start_frame,
                 "frame_offset": int(getattr(new_snap, "frame_offset", 0) or 0)},
    }
    hidden = _hidden_sources(db, new_snap.project_id)
    # Kept until either cut changes or music is hidden (cut_cache). Not for a
    # cut imported before pictures were kept: it borrows the video's import.
    versions = tuple(cut_cache.version(x) for x in (old_snap, new_snap))
    if None not in versions and db.query(EditImportSnapshot.id).filter(
            EditImportSnapshot.id.in_([old_snap.id, new_snap.id]),
            func.jsonb_array_length(EditImportSnapshot.picture) == 0).first() is not None:
        versions = (None,)
    return {**body, **cut_cache.together("change list", versions, lambda: _cut_diff_lists(db, old_snap, new_snap, hidden),
                                         extra=frozenset(hidden))}


def _cut_diff_lists(db: Session, old_snap: EditImportSnapshot, new_snap: EditImportSnapshot, hidden: set[str]) -> dict:
    new_pic, new_tracks = _snap_picture(db, new_snap)
    old_pic, old_tracks = _snap_picture(db, old_snap)
    missing = [w for w, pic in (("from", old_pic), ("to", new_pic)) if not pic]
    if missing:
        return {"missing": missing, "changes": [], "counts": {}, "events": {"old": 0, "new": 0}}
    out = cut_diff.compare_cuts(old_pic, old_tracks, new_pic, new_tracks)
    cut_diff.affected(out["changes"], _snap_shots(new_snap), _snap_shots(old_snap), _snap_cues(new_snap, hidden))

    def shots_of(pic: list, tracks: list) -> list:
        """[record in, clip, source frame, source fps] per picture cut, for
        the players' clip and source timecode (fork)."""
        return [[c["frame"], c["clip"], c["src"], c["src_fps"]] for c in _picture_cut_list(
            [p for p in pic if p.get("src") is not None])][:4000]

    def span(pic: list) -> list[int]:
        ins = [int(p["in"]) for p in pic if p.get("in") is not None]
        outs = [int(p["out"]) for p in pic if p.get("out") is not None]
        return [min(ins), max(outs)] if ins and outs else [0, 0]

    # Each cut's length and where its picture cuts (fork): the change map
    # draws both cuts full width with their shots, and the changes on them.
    out["map"] = {
        "old": {"span": span(old_pic), "cuts": picture_cuts(old_pic, old_tracks, limit=4000), "shots": shots_of(old_pic, old_tracks)},
        "new": {"span": span(new_pic), "cuts": picture_cuts(new_pic, new_tracks, limit=4000), "shots": shots_of(new_pic, new_tracks)},
    }
    return {"missing": [], **out}


def _snapshot(db: Session, snapshot_id: uuid.UUID, user: User) -> tuple[EditImportSnapshot, Asset]:
    snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == snapshot_id).first()
    if snap is None:
        raise HTTPException(status_code=404, detail="That cut isn't here any more")
    asset = _asset(db, snap.asset_id, user)
    return snap, asset


def _snap_import(snap: EditImportSnapshot) -> dict:
    lists = {k: v for k, v in _picture_lists(snap).items() if k != "picture_clips"}
    return {
        **lists,
        "file_name": snap.file_name, "sequence_name": snap.sequence_name, "fps": snap.fps,
        "start_frame": snap.start_frame, "reels": snap.reels or [], "tracks": snap.tracks or [],
        "updated_at": (getattr(snap, "imported_at", None) or snap.created_at).isoformat() if (getattr(snap, "imported_at", None) or snap.created_at) else None,
        "frame_offset": getattr(snap, "frame_offset", None),
    }


@router.get("/edit-history/{snapshot_id}/vfx")
def history_vfx(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """An older cut's VFX list, read-only, with today's details for each shot."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    return big_json(history_vfx_payload(db, snap, asset), request)


def history_vfx_payload(db: Session, snap: EditImportSnapshot, asset: Asset) -> dict:
    shots = _snap_shots(snap)
    imp_here = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    hidden_here = {int(x) for x in (getattr(imp_here, "hidden_shots", None) or [])} if isinstance(imp_here, EditImport) else set()
    ids = {s["shot_id"] for s in shots}
    info = {}
    if ids:
        info = {
            r.shot_id: r
            for r in db.query(VfxShotInfo).filter(
                VfxShotInfo.project_id == snap.project_id, VfxShotInfo.shot_id.in_(list(ids)),
            ).all()
        }
    settings_row = db.query(VfxSettings).filter(VfxSettings.project_id == snap.project_id).first()
    rows = []
    for i, s in enumerate(shots):
        r = info.get(s["shot_id"])
        rows.append({
            "key": f"{i}", **s,
            **{f: (getattr(r, f) if r else "") for f in VFX_FIELDS},
            "hidden": (bool(r.hidden) if r else False) or s["record_in"] in hidden_here,
            "handles": r.handles if r else None,
            "extra": dict(r.extra or {}) if r else {},
        })
    return {
        "cut": _snap_info(snap, asset.name),
        "import": _snap_import(snap),
        "shots": rows,
        "columns": list(settings_row.columns or []) if settings_row else [],
        "handles": settings_row.handles if settings_row else 8,
        "changes": _changes(db, snap, "vfx"),
        "compare": _compare_info(db, snap),
    }


@router.get("/edit-history/{snapshot_id}/cues")
def history_cues(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    request: Request = None,
):
    """An older cut's cue sheet, read-only, with today's details for each
    piece of music."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    return big_json(history_cue_payload(db, snap, asset), request)


def history_cue_payload(db: Session, snap: EditImportSnapshot, asset: Asset) -> dict:
    hidden = _hidden_sources(db, snap.project_id)
    cues = _snap_cues(snap, hidden)
    sources = _sources_for(db, snap.project_id, {c["source_name"] for c in cues})
    rows = []
    for i, c in enumerate(cues):
        src = sources.get(c["source_name"])
        rows.append({
            "id": f"h{i}", **c, "usage": "", "scene": "", "scene_hint": "", "notes": "", "hidden": False,
            **{f: (getattr(src, f) if src else "") for f in SOURCE_FIELDS},
        })
    return {
        "cut": _snap_info(snap, asset.name),
        "import": _snap_import(snap),
        "cues": rows,
        "hidden": [],
        "changes": _changes(db, snap, "music"),
        "compare": _compare_info(db, snap),
    }



# ── On share pages (fork) ──────────────────────────────────────────────────


def shared_cue_rows(db: Session, asset: Asset) -> list[dict]:
    """The cue sheet as a share page shows it: no hidden cues, no notes, no
    licence status."""
    return [
        {k: c.get(k, "") for k in ("cue_number", "reel", "title", "composer", "publisher", "pro", "usage", "scene", "scene_hint",
                                   "record_in", "record_out")}
        for c in _cue_rows(db, asset) if not c["hidden"]
    ]


def shared_vfx_rows(db: Session, asset: Asset, imp: EditImport) -> list[dict]:
    """The VFX list as a share page shows it: no hidden shots, no notes, no
    project-only columns."""
    vfx = [t["name"] for t in imp.tracks if t.get("vfx")]
    shots = aaf_import.build_shots(imp.shots or [], imp.reels or [], vfx)
    ids = {s["shot_id"] for s in shots}
    info = {}
    if ids:
        info = {
            r.shot_id: r
            for r in db.query(VfxShotInfo).filter(
                VfxShotInfo.project_id == asset.project_id, VfxShotInfo.shot_id.in_(list(ids)),
            ).all()
        }
    out = []
    for s in shots:
        r = info.get(s["shot_id"])
        if (r is not None and r.hidden) or s["record_in"] in {int(x) for x in (getattr(imp, "hidden_shots", None) or [])}:
            continue
        out.append({
            "shot_id": s["shot_id"], "reel": s["reel"], "record_in": s["record_in"], "record_out": s["record_out"],
            "description": r.description if r else "", "status": r.status if r else "",
        })
    return out


@router.get("/share/{token}/editorial/{asset_id}")
def share_editorial(
    token: str,
    asset_id: uuid.UUID,
    share_session: Optional[str] = Query(None, alias="share_session"),
    version_id: Optional[uuid.UUID] = None,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_optional_user),
):
    """The cue sheet, VFX list and transcript a share link includes for one
    video, if the link's owner turned them on (appearance.include_cue_sheet /
    include_vfx / include_transcript). The lists need an AAF imported; the
    transcript, one made for the version shown (else the newest)."""
    link = validate_share_link_with_session(db, token, share_session=share_session, current_user=current_user)
    appearance = link.appearance or {}
    want_cues, want_vfx = bool(appearance.get("include_cue_sheet")), bool(appearance.get("include_vfx"))
    want_tx = bool(appearance.get("include_transcript"))
    if not (want_cues or want_vfx or want_tx):
        return {"import": None, "cues": None, "shots": None, "transcript": None}
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    validate_asset_in_share(db, link, asset)
    transcript = None
    if want_tx:
        from .transcripts import shared_segments
        vid = version_id
        if vid is not None:
            ok = db.query(AssetVersion).filter(AssetVersion.id == vid, AssetVersion.asset_id == asset.id,
                                               AssetVersion.deleted_at.is_(None)).first()
            vid = ok.id if isinstance(ok, AssetVersion) else None
        if vid is None:
            vid = _latest_version_id(db, asset.id)
        transcript = shared_segments(db, vid) or None
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None or not (want_cues or want_vfx):
        return {"import": None, "cues": None, "shots": None, "transcript": transcript}
    return {
        "transcript": transcript,
        "import": {"fps": imp.fps, "start_frame": imp.start_frame, "reels": imp.reels or [],
                   "sequence_name": imp.sequence_name},
        "cues": shared_cue_rows(db, asset) if want_cues else None,
        "shots": shared_vfx_rows(db, asset, imp) if want_vfx else None,
    }



class HideShot(BaseModel):
    record_in: int
    hidden: bool = True


@router.put("/assets/{asset_id}/vfx-hidden")
def hide_shot_here(
    asset_id: uuid.UUID,
    body: HideShot,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Hide (or show) one place a VFX shot is cut in, in this cut only (fork).
    Other places the same shot ID is cut in stay as they are."""
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    here = [int(x) for x in (imp.hidden_shots or [])]
    label = next((s for s in (imp.shots or []) if int(s.get("in", -1)) == body.record_in), None)
    shot_id = ((label or {}).get("text") or "").strip().split("\n", 1)[0] or str(body.record_in)
    if body.hidden and body.record_in not in here:
        here.append(body.record_in)
    elif not body.hidden:
        here = [x for x in here if x != body.record_in]
    log_change(db, asset.project_id, "vfx", shot_id, f"hidden at {aaf_import.timecode(body.record_in, imp.fps or 24)}",
               str(not body.hidden), str(body.hidden), Who.member(current_user))
    imp.hidden_shots = here
    db.commit()
    vfx_previews.request(asset.id)
    return {"hidden_shots": here}



class FrameOffset(BaseModel):
    #: Frames the picture runs late against the AAF; null: check again.
    frames: Optional[int] = Field(default=None, ge=-12, le=12)
    #: True: the sync is right; make tracker links' VFX clips now (and keep
    #: them up to date). False: stop and clear them.
    confirm: Optional[bool] = None


@router.put("/assets/{asset_id}/frame-offset")
def set_frame_offset(
    asset_id: uuid.UUID,
    body: FrameOffset,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """How many frames this cut's picture is off the AAF (fork), for every
    preview, the VFX tab and the music previews."""
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    imp.frame_offset = body.frames
    # The newest cut in the history is this one: it keeps the sync too.
    last = _latest_snapshot(db, asset.id)
    if isinstance(last, EditImportSnapshot):
        last.frame_offset = body.frames
    db.commit()
    if body.confirm is not None:
        vfx_previews.request(asset.id, confirm=body.confirm)
    else:
        vfx_previews.request(asset.id)
        vfx_previews.auto(db, asset)
    return {"frame_offset": imp.frame_offset, "previews": vfx_previews.public_state(asset.id)}



@router.put("/edit-history/{snapshot_id}/frame-offset")
def set_history_frame_offset(
    snapshot_id: uuid.UUID,
    body: FrameOffset,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Picture sync for one cut in the history (fork). The newest cut's is
    also the import's, so the VFX tab and previews follow it."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    _asset(db, asset.id, current_user, editor=True)
    snap.frame_offset = body.frames
    latest = _latest_snapshot(db, snap.asset_id)
    imp = db.query(EditImport).filter(EditImport.asset_id == snap.asset_id).first()
    if isinstance(latest, EditImportSnapshot) and latest.id == snap.id and isinstance(imp, EditImport):
        imp.frame_offset = body.frames
    db.commit()
    return {"frame_offset": snap.frame_offset}


def _sync_payload(snap: Optional[EditImportSnapshot]) -> dict:
    if snap is None:
        return {"state": "idle", "frame_offset": None}
    return {**picture_sync.status(snap.id), "frame_offset": snap.frame_offset, "snapshot_id": str(snap.id)}


@router.get("/assets/{asset_id}/picture-sync")
def current_picture_sync(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """How the background picture sync check is getting on for the current cut (fork)."""
    asset = _asset(db, asset_id, current_user)
    return _sync_payload(_latest_snapshot(db, asset.id))


@router.post("/assets/{asset_id}/picture-sync")
def check_current_picture_sync(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Check the current cut's picture sync again, on the worker (fork)."""
    asset = _asset(db, asset_id, current_user, editor=True)
    snap = _latest_snapshot(db, asset.id)
    if snap is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    picture_sync.queue(snap.id, force=True)
    return _sync_payload(snap)


@router.get("/edit-history/{snapshot_id}/picture-sync")
def history_picture_sync(snapshot_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    snap, _asset_row = _snapshot(db, snapshot_id, current_user)
    return _sync_payload(snap)


@router.post("/edit-history/{snapshot_id}/picture-sync")
def check_history_picture_sync(snapshot_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    snap, asset = _snapshot(db, snapshot_id, current_user)
    _asset(db, asset.id, current_user, editor=True)
    picture_sync.queue(snap.id, force=True)
    return _sync_payload(snap)


class SnapshotCompare(BaseModel):
    #: Another cut's snapshot id; "none" for no comparison; null for the
    #: default (the version below in its stack).
    to: Optional[str] = None


@router.put("/edit-history/{snapshot_id}/compare")
def set_history_compare(
    snapshot_id: uuid.UUID,
    body: SnapshotCompare,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """What this cut is compared with (fork), for its changes and picture
    change list."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    _asset(db, asset.id, current_user, editor=True)
    to = (body.to or "").strip()
    if to and to != "none":
        try:
            other_id = uuid.UUID(to)
        except ValueError:
            raise HTTPException(status_code=422, detail="Not a cut")
        other = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == other_id).first()
        if not isinstance(other, EditImportSnapshot) or other.project_id != snap.project_id or other.id == snap.id:
            raise HTTPException(status_code=400, detail="Pick another cut of this project")
    snap.compare_to = to or None
    db.commit()
    queue_picture_edit(snap.id)
    return _compare_info(db, snap)


class UsePair(BaseModel):
    #: The use in this cut ("name@record in"), as the changes list it.
    use: str = Field(..., max_length=600)
    #: The old use it came from ("name@record in"), "new", or null to let
    #: it be matched on its own again.
    match: Optional[str] = Field(None, max_length=600)


@router.put("/edit-history/{snapshot_id}/pair")
def set_history_pair(
    snapshot_id: uuid.UUID,
    body: UsePair,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Pair a music cue or VFX shot with the one it came from in the cut it's
    compared with, by hand (fork), when the matching got it wrong."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    _asset(db, asset.id, current_user, editor=True)
    prev = _snapshot_before(db, snap)
    if not isinstance(prev, EditImportSnapshot):
        raise HTTPException(status_code=400, detail="This cut isn't compared with another")
    every = dict(getattr(snap, "use_pairs", None) or {})
    mine = dict(every.get(str(prev.id)) or {})
    if body.match:
        mine[body.use] = body.match
        # One old use pairs with one new use.
        for k, v in list(mine.items()):
            if k != body.use and v == body.match and v != "new":
                del mine[k]
    else:
        mine.pop(body.use, None)
    every[str(prev.id)] = mine
    snap.use_pairs = every
    db.commit()
    return {"pairs": mine}


class SnapshotVersion(BaseModel):
    version_id: uuid.UUID


@router.put("/edit-history/{snapshot_id}/version")
def set_history_version(
    snapshot_id: uuid.UUID,
    body: SnapshotVersion,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Which video in the cut's stack an older import goes with (fork).
    Imports from before this was recorded have none, so they played the
    newest video. Picking another video means picture sync has to be found
    again, so the cut's saved offset is cleared."""
    snap, asset = _snapshot(db, snapshot_id, current_user)
    _asset(db, asset.id, current_user, editor=True)
    v = (
        db.query(AssetVersion)
        .filter(AssetVersion.id == body.version_id, AssetVersion.asset_id == snap.asset_id, AssetVersion.deleted_at.is_(None))
        .first()
    )
    if v is None:
        raise HTTPException(status_code=400, detail="That version isn't in this cut's stack")
    _require_ready(db, v.id)
    other = _snapshot_for(db, snap.asset_id, v.id)
    if isinstance(other, EditImportSnapshot) and other.id != snap.id:
        raise HTTPException(status_code=409, detail=f"v{v.version_number} already has an AAF. Import this one onto it to replace that.")
    if snap.version_id != v.id:
        snap.version_id = v.id
        snap.frame_offset = None
        latest = _latest_snapshot(db, snap.asset_id)
        imp = db.query(EditImport).filter(EditImport.asset_id == snap.asset_id).first()
        if isinstance(latest, EditImportSnapshot) and latest.id == snap.id and isinstance(imp, EditImport):
            imp.frame_offset = None
    db.commit()
    if snap.frame_offset is None:
        picture_sync.queue(snap.id)
    return {"version_id": str(v.id), "version_number": v.version_number, "frame_offset": snap.frame_offset}


class HistoryOrder(BaseModel):
    #: Every cut in the history, as it should read, top (newest) first.
    ids: list[uuid.UUID]


@router.put("/projects/{project_id}/edit-history/order", status_code=204)
def order_edit_history(
    project_id: uuid.UUID,
    body: HistoryOrder,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Put the cut history in order by hand (fork): when cuts were imported
    out of order. Each gets a place a second apart, so cuts imported from
    now on still go on top. Which cut a video's trackers show doesn't
    change: that's its newest video's AAF."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    snaps = {s.id: s for s in db.query(EditImportSnapshot).filter(EditImportSnapshot.project_id == project_id,
                                                                    EditImportSnapshot.id.in_(body.ids)).all()}
    now = datetime.now(timezone.utc)
    for i, sid in enumerate(body.ids):
        s = snaps.get(sid)
        if isinstance(s, EditImportSnapshot):
            s.sort_at = now - timedelta(seconds=i)
    db.commit()


@router.delete("/edit-history/{snapshot_id}", status_code=204)
def delete_history_entry(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Take a wrong import out of the cut history (fork). The video's
    current lists stay; only the history entry goes. Saved title versions
    that pointed at it keep their text and lose the link."""
    snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == snapshot_id).first()
    if snap is None:
        raise HTTPException(status_code=404, detail="That cut isn't in the history")
    require_project_role(db, snap.project_id, current_user, ProjectRole.editor)
    db.delete(snap)
    db.commit()


class PreviewsIn(BaseModel):
    #: True: the picture sync is right, make the clips now and keep them up
    #: to date. False: stop and clear them.
    confirm: bool


@router.get("/assets/{asset_id}/vfx-previews")
def get_vfx_previews(asset_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Tracker links' ready-made VFX clips for this cut (fork)."""
    asset = _asset(db, asset_id, current_user)
    return vfx_previews.public_state(asset.id)


@router.post("/assets/{asset_id}/vfx-previews")
def set_vfx_previews(
    asset_id: uuid.UUID, body: PreviewsIn,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    asset = _asset(db, asset_id, current_user, editor=True)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    if body.confirm and not vfx_previews.request(asset.id, confirm=True):
        raise HTTPException(status_code=503, detail="Couldn't start them (is Redis up?)")
    if not body.confirm:
        vfx_previews.request(asset.id, confirm=False)
    try:
        # Remember a hand "Turn off", so links don't switch them back on.
        vfx_previews.set_state(asset.id, off_by_user=not body.confirm)
    except Exception:  # noqa: BLE001
        pass
    return vfx_previews.public_state(asset.id)


@router.get("/assets/{asset_id}/vfx/pulls")
def vfx_pulls(
    asset_id: uuid.UUID,
    format: str = Query("json", pattern="^(json|edl|xlsx)$"),
    sort: str = Query("record", pattern="^(record|source)$"),
    keys: Optional[str] = Query(None, max_length=20000),
    vendor: Optional[str] = Query(None, max_length=200),
    join: bool = Query(True),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """VFX pulls (fork): the source frames each shot needs, from the picture
    under its VFX ID in the AAF. `keys`: only these rows (comma-separated);
    `vendor`: only that vendor's shots; `join`: a shot's pieces of the same
    clip (a recut temp) become one pull. Hidden shots are left out."""
    from fastapi.responses import Response
    from ..services import tracker_export, vfx_pulls as vp
    from ..services.s3_service import build_content_disposition

    asset = _asset(db, asset_id, current_user)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None:
        raise HTTPException(status_code=404, detail="Import an AAF first")
    payload = vfx_payload(db, asset)
    fps = int(imp.fps or 24)
    picture = list(getattr(imp, "picture", None) or [])
    shots = [s for s in payload["shots"] if not s.get("hidden")]
    if keys:
        want = set(keys.split(","))
        shots = [s for s in shots if s["key"] in want]
    if vendor:
        shots = [s for s in shots if (s.get("vendor") or "").strip().lower() == vendor.strip().lower()]
    vfx_tracks = [t["name"] for t in imp.tracks if t.get("vfx")]
    in_aaf = bool(picture)
    picture = _pull_picture(imp, picture)
    events = vp.build_pulls(shots, picture, imp.tracks or [], vfx_tracks, int(payload.get("handles") or 8))
    if join:
        events = vp.join_plates(events)
    missing = sorted({s["shot_id"] for s in shots} - {e.shot_id for e in events if e.src_in is not None})
    base = f"{asset.name} VFX pulls" + (f" {vendor}" if vendor else "")
    if format == "json":
        cols, rows = vp.pull_rows(events, fps)
        return {"has_picture": bool(picture), "picture_in_aaf": in_aaf, "shots": len(shots), "events": len(events),
                "missing": missing, "columns": cols, "rows": rows}
    if not picture:
        raise HTTPException(status_code=409, detail=(
            "No picture tracks are chosen for pulls (Tracks)." if in_aaf else
            "This AAF has no picture tracks. Export it again with the video tracks on (Link to media is fine)."))
    if format == "edl":
        text = vp.to_edl(base, events, fps, sort)
        return Response(content=text.encode("ascii", "replace"), media_type="text/plain",
                        headers={"Content-Disposition": build_content_disposition(f"{tracker_export.safe_name(base)}.edl")})
    cols, rows = vp.pull_rows(sorted(events, key=lambda e: (e.tape, e.src_in or 0)) if sort == "source" else events, fps)
    table = tracker_export.Table(base, cols, rows)
    return Response(content=tracker_export.to_xlsx(table, f"{len(events)} events · {len(shots)} shots"),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": build_content_disposition(f"{tracker_export.safe_name(base)}.xlsx")})


# ── the project's current cut (fork) ──────────────────────────────────────


class CurrentCut(BaseModel):
    asset_id: Optional[uuid.UUID] = None


def _cuts(db: Session, project_id: uuid.UUID) -> list[dict]:
    """The project's cuts with an AAF imported, newest version first."""
    newest = (
        db.query(AssetVersion.asset_id, func.max(AssetVersion.created_at).label("at"),
                 func.max(AssetVersion.version_number).label("n"))
        .filter(AssetVersion.deleted_at.is_(None))
        .group_by(AssetVersion.asset_id)
        .subquery()
    )
    rows = (
        db.query(Asset.id, Asset.name, newest.c.at, newest.c.n)
        .join(EditImport, EditImport.asset_id == Asset.id)
        .join(newest, newest.c.asset_id == Asset.id)
        .filter(Asset.project_id == project_id, Asset.deleted_at.is_(None))
        .all()
    )
    cuts = [{"asset_id": str(i), "asset_name": n or "", "newest_version_at": at.isoformat() if at else None,
             # "v2" says the stack has more than one; a cut on its own has no number.
             "version_number": v if v and v > 1 else None} for i, n, at, v in rows]
    cuts.sort(key=lambda c: c["newest_version_at"] or "", reverse=True)
    return cuts


def current_cut_id(db: Session, project_id: uuid.UUID) -> Optional[str]:
    """The current cut's asset id (as current_cut answers), or None."""
    cuts = _cuts(db, project_id)
    row = db.query(VfxSettings).filter(VfxSettings.project_id == project_id).first()
    pin = str(row.current_cut_asset_id) if isinstance(row, VfxSettings) and row.current_cut_asset_id else None
    chosen = next((c for c in cuts if c["asset_id"] == pin), None) or (cuts[0] if cuts else None)
    return chosen["asset_id"] if chosen else None


@router.get("/projects/{project_id}/current-cut")
def current_cut(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """The cut the trackers open: the one set by hand, else the one whose
    newest version is newest (a stack's top), so importing an AAF on an old
    cut doesn't take over. {asset_id, asset_name, pinned, cuts}."""
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    cuts = _cuts(db, project_id)
    row = db.query(VfxSettings).filter(VfxSettings.project_id == project_id).first()
    pin = str(row.current_cut_asset_id) if isinstance(row, VfxSettings) and row.current_cut_asset_id else None
    chosen = next((c for c in cuts if c["asset_id"] == pin), None) or (cuts[0] if cuts else None)
    return {"asset_id": chosen["asset_id"] if chosen else None, "asset_name": chosen["asset_name"] if chosen else None,
            "pinned": bool(pin and chosen and chosen["asset_id"] == pin), "cuts": cuts}


@router.put("/projects/{project_id}/current-cut")
def set_current_cut(project_id: uuid.UUID, body: CurrentCut, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    """Set the cut by hand, or `null` to follow the newest one again."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    if body.asset_id is not None:
        a = db.query(Asset).filter(Asset.id == body.asset_id, Asset.project_id == project_id,
                                   Asset.deleted_at.is_(None)).first()
        if a is None:
            raise HTTPException(status_code=404, detail="That cut isn't in this project")
    row = db.query(VfxSettings).filter(VfxSettings.project_id == project_id).first()
    if row is None:
        row = VfxSettings(project_id=project_id, columns=[], handles=8)
        db.add(row)
    row.current_cut_asset_id = body.asset_id
    db.commit()
    return current_cut(project_id, db=db, current_user=current_user)



# ── the music itself: temp and master (fork) ────────────────────────────────

class MusicFileStart(BaseModel):
    source_name: str = Field(..., max_length=500)
    slot: str = Field(..., pattern="^(temp|master)$")
    file_name: str = Field(..., max_length=300)
    content_type: str = Field("application/octet-stream", max_length=200)
    file_size: int = Field(0, ge=0)


class MusicFileSet(BaseModel):
    source_name: str = Field(..., max_length=500)
    slot: str = Field(..., pattern="^(temp|master)$")
    #: The key the upload went to (from music-file/upload), or a link.
    key: Optional[str] = Field(None, max_length=1000)
    url: Optional[str] = Field(None, max_length=2000)
    name: str = Field("", max_length=300)
    size: Optional[int] = None
    type: str = Field("", max_length=200)


def with_music_file(files: Optional[dict], body, user) -> dict:
    """A piece of music's files with `body`'s file (or link) as its temp or
    master; the one it replaces goes into the history (fork)."""
    files = dict(files or {})
    old = files.get(body.slot)
    history = list(files.get("history") or [])
    if isinstance(old, dict):
        history.append({**old, "slot": body.slot})
    name = body.name or (body.key or body.url or "").rstrip("/").rsplit("/", 1)[-1]
    files[body.slot] = {"slot": body.slot, "name": name[:300], "key": body.key, "url": body.url,
                        "size": body.size, "type": body.type, "at": datetime.now(timezone.utc).isoformat(),
                        "by": getattr(user, "name", "") or getattr(user, "email", "") or ""}
    files["history"] = history[-50:]
    return files


def music_upload_key(project_id, file_name: str) -> str:
    """Where a temp or master is uploaded to (fork)."""
    import re as _re

    safe = _re.sub(r"[^A-Za-z0-9._-]+", "_", file_name or "music").strip("._") or "music"
    return f"music-files/{project_id}/{uuid.uuid4()}/{safe}"


def _music_source(db: Session, asset: Asset, source_name: str) -> MusicSource:
    src = _sources_for(db, asset.project_id, {source_name}).get(source_name)
    if src is None:
        src = MusicSource(project_id=asset.project_id, source_name=source_name, title=aaf_import.clean_title(source_name))
        db.add(src)
        db.flush()
    return src


@router.post("/assets/{asset_id}/cue-sheet/music-file/upload")
def start_music_file(
    asset_id: uuid.UUID,
    body: MusicFileStart,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Somewhere to upload a piece of music's temp or master (fork): the
    browser puts the file there, then sets it with PUT music-file."""
    asset = _asset(db, asset_id, current_user, editor=True)
    from ..services import s3_service

    key = music_upload_key(asset.project_id, body.file_name)
    return {"upload_url": s3_service.generate_presigned_put_url(key, content_type=body.content_type, expires_in=3600),
            "key": key}


@router.put("/assets/{asset_id}/cue-sheet/music-file")
def set_music_file(
    asset_id: uuid.UUID,
    body: MusicFileSet,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Set a piece of music's temp or master (fork): a file uploaded here, or
    a link. The one it replaces stays in the music's history."""
    asset = _asset(db, asset_id, current_user, editor=True)
    if bool(body.key) == bool(body.url):
        raise HTTPException(status_code=400, detail="Give a file or a link")
    if body.key and not body.key.startswith(f"music-files/{asset.project_id}/"):
        raise HTTPException(status_code=400, detail="That file wasn't uploaded for this project")
    if body.url and not body.url.lower().startswith(("https://", "http://")):
        raise HTTPException(status_code=400, detail="Links start with https://")
    src = _music_source(db, asset, body.source_name)
    files = with_music_file(getattr(src, "files", None), body, current_user)
    src.files = files
    # Kept with the music in your library too (fork), so it comes along to
    # the next project.
    try:
        from .music_library import keep_in_library

        keep_in_library(db, src=src, user=current_user)
    except Exception:  # noqa: BLE001 - the library is a convenience; the upload stands
        pass
    db.commit()
    return music_files_out(files)


@router.delete("/assets/{asset_id}/cue-sheet/music-file")
def clear_music_file(
    asset_id: uuid.UUID,
    source_name: str,
    slot: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Take a piece of music's temp or master off (fork); it stays in the
    history, and its file stays on the server."""
    if slot not in MUSIC_SLOTS:
        raise HTTPException(status_code=400, detail="Temp or master")
    asset = _asset(db, asset_id, current_user, editor=True)
    src = _music_source(db, asset, source_name)
    files = dict(getattr(src, "files", None) or {})
    old = files.pop(slot, None)
    if isinstance(old, dict):
        files["history"] = (list(files.get("history") or []) + [{**old, "slot": slot}])[-50:]
    src.files = files
    db.commit()
    return music_files_out(files)


@router.get("/assets/{asset_id}/cue-sheet/cues/{cue_id}/play")
def cue_play(
    asset_id: uuid.UUID,
    cue_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """How a cue plays in the cut (fork): its pieces, each where it plays,
    where in its music file it starts, its fades and its level; what the
    AAF says about the music, to check an uploaded file against; and which
    files there are to play."""
    from ..services import music_play

    asset = _asset(db, asset_id, current_user)
    cue = db.query(MusicCue).filter(MusicCue.id == cue_id, MusicCue.asset_id == asset.id).first()
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if not isinstance(cue, MusicCue) or not isinstance(imp, EditImport):
        raise HTTPException(status_code=404, detail="That cue isn't in this cut any more")
    music = {t["name"] for t in (imp.tracks or []) if t.get("music")}
    ps = music_play.pieces(imp.uses or [], music, cue.source_name, int(cue.record_in), int(cue.record_out), int(imp.fps or 24))
    src = _sources_for(db, asset.project_id, {cue.source_name}).get(cue.source_name)
    return {
        "cue_id": str(cue.id),
        "source_name": cue.source_name,
        "record_in": int(cue.record_in),
        "record_out": int(cue.record_out),
        "fps": int(imp.fps or 24),
        "pieces": ps,
        "placed": music_play.placed(ps),
        "source": music_play.source_info(imp.uses or [], cue.source_name),
        "files": music_files_out(getattr(src, "files", None) if src is not None else None),
    }


@router.get("/assets/{asset_id}/cue-sheet/music-file")
def get_music_file(
    asset_id: uuid.UUID,
    source_name: str,
    slot: str,
    download: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Where to play or download a piece of music's temp or master (fork)."""
    if slot not in MUSIC_SLOTS:
        raise HTTPException(status_code=400, detail="Temp or master")
    asset = _asset(db, asset_id, current_user)
    src = _sources_for(db, asset.project_id, {source_name}).get(source_name)
    f = ((getattr(src, "files", None) or {}) if src is not None else {}).get(slot)
    if not isinstance(f, dict):
        raise HTTPException(status_code=404, detail="No file")
    if f.get("url"):
        return {"url": f["url"], "link": True}
    from ..services import s3_service

    return {"url": s3_service.generate_presigned_get_url(
        f["key"], expires_in=3600, download_filename=(f.get("name") or None) if download else None,
        response_content_type=(f.get("type") or None)), "link": False}



@router.get("/edit-history/{snapshot_id}/aaf")
def download_cut_aaf(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Download the AAF a cut was imported from (fork), when it was kept."""
    snap, _asset_row = _snapshot(db, snapshot_id, current_user)
    key = getattr(snap, "aaf_key", None)
    if not key:
        raise HTTPException(status_code=404, detail="This cut's AAF wasn't kept: import it again to keep it")
    from ..services import s3_service

    return {"url": s3_service.generate_presigned_get_url(key, expires_in=900, download_filename=snap.file_name or "edit.aaf")}


@router.get("/assets/{asset_id}/edit-import/aaf")
def download_current_aaf(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Download the current cut's AAF (fork), when it was kept."""
    asset = _asset(db, asset_id, current_user)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    key = getattr(imp, "aaf_key", None) if imp is not None else None
    if not key:
        raise HTTPException(status_code=404, detail="This cut's AAF wasn't kept: import it again to keep it")
    from ..services import s3_service

    return {"url": s3_service.generate_presigned_get_url(key, expires_in=900, download_filename=imp.file_name or "edit.aaf")}



# ── turnover: the picture collapsed, as EDLs or an AAF (fork) ───────────────

def _turnover_layout(imp: EditImport) -> dict:
    from ..services import turnover

    return turnover.layout(imp.picture or [], getattr(imp, "opticals", None) or [], imp.tracks or [],
                           imp.shots or [], int(imp.fps or 24))


@router.get("/assets/{asset_id}/turnover/edl")
def turnover_edl(
    asset_id: uuid.UUID,
    reel: str = "tape",
    short: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The cut's picture collapsed for a turnover, one CMX3600 EDL per video
    track, zipped (fork). `reel`: tape (tape or camera roll), clip or file
    names; `short`: reel names cut to 8 characters."""
    from fastapi.responses import Response

    from ..services import turnover

    if reel not in ("tape", "clip", "file"):
        raise HTTPException(status_code=400, detail="Reel names: tape, clip or file")
    asset = _asset(db, asset_id, current_user)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None or not imp.picture:
        raise HTTPException(status_code=404, detail="Import an AAF with picture tracks first")
    title = imp.sequence_name or asset.name or "Turnover"
    body = turnover.edl_zip(_turnover_layout(imp), title, reel, short)
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", title).strip("_") or "Turnover"
    return Response(body, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{safe}_turnover_EDLs.zip"'})


@router.post("/assets/{asset_id}/turnover/aaf")
def start_turnover_aaf(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Make the turnover AAF in the background (fork): reading and writing a
    feature's AAF takes a few minutes."""
    from ..services import turnover
    from ..tasks.celery_app import send_task_safe
    from ..tasks.conform_tasks import turnover_aaf

    asset = _asset(db, asset_id, current_user)
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if imp is None or not getattr(imp, "aaf_key", None):
        raise HTTPException(status_code=400, detail="This cut's AAF wasn't kept: import it again to make the turnover AAF")
    turnover.set_aaf_status(asset.id, state="queued")
    send_task_safe(turnover_aaf, str(asset.id))
    return turnover.aaf_status(asset.id)


@router.get("/assets/{asset_id}/turnover/aaf")
def turnover_aaf_status(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Where the turnover AAF is (fork): {state, url when done}. A turnover
    made from an AAF that has since been replaced is said to be out of date."""
    from ..services import s3_service, turnover

    asset = _asset(db, asset_id, current_user)
    st = turnover.aaf_status(asset.id)
    if st.get("state") == "done" and st.get("key"):
        imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
        st["stale"] = getattr(imp, "aaf_key", None) != st.get("aaf_key")
        st["url"] = s3_service.generate_presigned_get_url(st["key"], expires_in=900, download_filename=st.get("file") or "Turnover.aaf")
    st.pop("key", None)
    st.pop("aaf_key", None)
    return st
