"""Ready-made VFX shot previews for tracker links (fork). See
services/vfx_previews.py."""
from __future__ import annotations

import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

from .celery_app import celery_app

log = logging.getLogger(__name__)


@celery_app.task(name="prepare_vfx_previews")
def prepare_vfx_previews(asset_id: str, gen: int) -> None:
    from ..database import SessionLocal
    from ..models.asset import Asset
    from ..services import vfx_previews as vp
    from ..services.s3_service import delete_object, list_keys

    if int(vp.get_state(asset_id).get("gen") or 0) != gen:
        return  # a newer request will do it
    db = SessionLocal()
    try:
        asset = db.query(Asset).filter(Asset.id == vp.asset_uuid(asset_id), Asset.deleted_at.is_(None)).first()
        if asset is None:
            return
        state = vp.get_state(asset_id)
        if state.get("confirmed"):
            media_file, ranges = vp.wanted_clips(db, asset)
            keep = {vp.clip_key(asset, media_file, a, b) for a, b in ranges} if media_file else set()
        else:
            media_file, ranges, keep = None, [], set()
        existing = [k for k, _m, _s in list_keys(vp.clip_prefix(asset))]
        for k in vp.stale_keys(existing, keep):
            try:
                delete_object(k)
            except Exception:  # noqa: BLE001 - the orphan sweep gets it later
                pass
        if not state.get("confirmed"):
            vp.set_state(asset_id, status="off", done=0, total=0)
            return
        if media_file is None:
            vp.set_state(asset_id, status="failed", error="This cut has no ready video yet.", done=0, total=0)
            return
        have = set(existing) & keep
        todo = [(a, b) for a, b in ranges if vp.clip_key(asset, media_file, a, b) not in have]
        vp.set_state(asset_id, status="rendering", total=len(ranges), done=len(ranges) - len(todo),
                     version_id=str(media_file.version_id), error=None)
        done = len(ranges) - len(todo)
        failed = 0
        for a, b in todo:
            if int(vp.get_state(asset_id).get("gen") or 0) != gen:
                return  # superseded: the newer job carries on
            try:
                vp.render_clip(asset, media_file, a, b)
                done += 1
            except RuntimeError as exc:
                failed += 1
                log.warning("VFX preview clip %.2f-%.2f of %s failed: %s", a, b, asset_id, exc)
            vp.set_state(asset_id, done=done)
        vp.set_state(asset_id, status="ready" if not failed else "failed",
                     error=None if not failed else f"{failed} clip{'s' if failed != 1 else ''} couldn't be made (they'll be tried when played).")
    finally:
        db.close()
