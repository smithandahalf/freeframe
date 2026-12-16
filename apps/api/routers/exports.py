"""Tracker exports (fork): the VFX list, music cue sheet and continuity as
Excel (with a thumbnail per row) or a FileMaker package.

GET /assets/{id}/export/{vfx|music|continuity}?format=xlsx|filemaker&thumbs=1
GET /tl/{token}/export/{vfx|music|continuity}?format=...   (tracker links)
"""
from __future__ import annotations

import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset
from ..models.continuity import ContinuityDoc
from ..models.user import User
from ..services import tracker_export as tx
from ..services.permissions import require_asset_access
from ..services.s3_service import build_content_disposition
from . import continuity as continuity_router
from . import editorial
from . import tracker_links as tl

router = APIRouter(tags=["exports"])

Kind = Literal["vfx", "music", "continuity"]
Fmt = Literal["xlsx", "filemaker"]
#: Thumbnails are grabbed (or read from the frame cache) for at most this long.
THUMB_BUDGET_S = 75
MAX_THUMBS = 600
NAMES = {"vfx": "VFX list", "music": "Music cue sheet", "continuity": "Continuity"}


def _thumbs(asset: Asset, media_file, times: list[Optional[float]]) -> list[Optional[bytes]]:
    from .frames import frame_bytes

    if media_file is None or getattr(asset.asset_type, "value", asset.asset_type) != "video":
        return [None] * len(times)
    deadline = time.monotonic() + THUMB_BUDGET_S

    def grab(t):
        if t is None or time.monotonic() > deadline:
            return None
        try:
            return frame_bytes(asset, media_file, float(t))
        except Exception:  # noqa: BLE001 - a missing still leaves the cell empty
            return None

    with ThreadPoolExecutor(max_workers=4) as pool:
        out = list(pool.map(grab, times[:MAX_THUMBS]))
    return out + [None] * (len(times) - len(out))


def _reel_at(body: dict):
    imp = body.get("import") or {}
    reels = sorted(imp.get("reels") or [], key=lambda r: r.get("frame", 0))
    if not reels:
        return None
    fps = float(imp.get("fps") or 24)

    def at(t: float):
        frame = int(imp.get("start_frame") or 0) + round(t * fps) - int(imp.get("frame_offset") or 0)
        reel = reels[0].get("reel")
        for r in reels:
            if frame >= r.get("frame", 0):
                reel = r.get("reel")
        return reel
    return at


def build_table(db: Session, asset: Asset, kind: str, *, vfx=None, cues=None, cont=None) -> tuple[tx.Table, object]:
    """The table for `kind`, from the given payload (a link's stripped one)
    or the asset's own."""
    media_file = tl._ready_media(db, asset)
    title = f"{asset.name} - {NAMES[kind]}"
    if kind == "vfx":
        payload = vfx if vfx is not None else editorial.vfx_payload(db, asset)
        payload = tl._with_times(payload, tl.shot_clock(db, asset, media_file, payload.get("import")))
        return tx.vfx_table(payload, title), media_file
    if kind == "music":
        payload = cues if cues is not None else editorial.cue_payload(db, asset)
        clock = tl.shot_clock(db, asset, media_file, payload.get("import")) if payload.get("import") else None
        return tx.cue_table(payload, title, clock), media_file
    if cont is None:
        doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
        cont = continuity_router._body(db, asset, doc if isinstance(doc, ContinuityDoc) else None)
    from ..services import continuity as _cont

    rows = _cont.combine(tx.order_continuity(cont.get("rows") or []), cont.get("groups") or [])
    return tx.continuity_table(cont, title, rows, _reel_at(cont)), media_file


def export_response(db: Session, asset: Asset, kind: str, fmt: str, thumbs: bool, **payloads) -> Response:
    table, media_file = build_table(db, asset, kind, **payloads)
    if not table.rows:
        raise HTTPException(status_code=404, detail="Nothing to export yet")
    if thumbs:
        table.thumbs = _thumbs(asset, media_file, table.thumb_times)
    subtitle = f"{len(table.rows)} rows · exported from FreeFrame"
    name = tx.safe_name(table.title)
    if fmt == "xlsx":
        data, filename, mime = tx.to_xlsx(table, subtitle), f"{name}.xlsx", \
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        data, filename, mime = tx.to_filemaker_zip(table, subtitle), f"{name} (FileMaker).zip", "application/zip"
    return Response(content=data, media_type=mime, headers={"Content-Disposition": build_content_disposition(filename)})


@router.get("/assets/{asset_id}/export/{kind}", dependencies=[Depends(rate_limit("tracker_export", 20, 60))])
def export_asset(
    asset_id: uuid.UUID, kind: Kind, format: Fmt = "xlsx", thumbs: bool = True,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    require_asset_access(db, asset, current_user)
    return export_response(db, asset, kind, format, thumbs)


@router.get("/tl/{token}/export/{kind}", dependencies=[Depends(rate_limit("tracker_link_export", 10, 60))])
def export_link(
    token: str, kind: Kind, format: Fmt = "xlsx", thumbs: bool = True,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    """What the link shows, exported (notes only where the link shows them)."""
    link, me = tl._viewer(db, token, x_tracker_session)
    on = {"vfx": link.include_vfx, "music": link.include_music,
          "continuity": bool(getattr(link, "include_continuity", False))}[kind]
    if not on:
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = tl._cut_asset(db, link)
    if asset is None:
        raise HTTPException(status_code=404, detail="No cut yet")
    private = tl._private(link, me)
    if kind == "vfx":
        return export_response(db, asset, kind, format, thumbs, vfx=tl._strip_vfx(editorial.vfx_payload(db, asset), private))
    if kind == "music":
        return export_response(db, asset, kind, format, thumbs, cues=tl._strip_cues(editorial.cue_payload(db, asset), private))
    return export_response(db, asset, kind, format, thumbs, cont=tl.link_continuity_body(db, asset, private))
