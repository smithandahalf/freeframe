"""Ready-made VFX shot previews (fork).

Tracker links can play each VFX shot as a short clip (its handles each
side), never the cut. Clips used to be made the first time someone pressed
play. Once the editor confirms the picture sync on the master tracker, the
worker now renders every visible shot ahead of time. When anything that
moves a clip changes (the sync, a shot's handles, a shot hidden or shown),
only the clips that changed are made again, and ones no longer needed are
deleted. A new AAF import or a new cut turns it off and clears the clips
until the sync is confirmed again. A clip asked for before it's ready is
still made on the spot.

State lives in Redis (`vfx_previews:<asset id>`):
{confirmed, status: off|queued|rendering|ready|failed, done, total, gen,
 version_id, error}. `gen` goes up on every request, so a newer request
supersedes a job that's still running.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import tempfile
import uuid
from typing import Optional

from packages.transcoder.input_policy import upload_input_args

log = logging.getLogger(__name__)

STATE_TTL = 60 * 86_400
#: Wait a little before rendering, so a burst of edits makes one job.
DEBOUNCE_S = 20


def _key(asset_id) -> str:
    return f"vfx_previews:{asset_id}"


def get_state(asset_id) -> dict:
    try:
        from .redis_service import get_redis
        raw = get_redis().get(_key(asset_id))
        return json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001 - no Redis: no ready-made previews
        return {}


def set_state(asset_id, **changes) -> dict:
    from .redis_service import get_redis
    cur = get_state(asset_id)
    cur.update(changes)
    get_redis().set(_key(asset_id), json.dumps(cur), ex=STATE_TTL)
    return cur


def public_state(asset_id) -> dict:
    s = get_state(asset_id)
    return {
        "confirmed": bool(s.get("confirmed")),
        "status": s.get("status") or "off",
        "done": int(s.get("done") or 0),
        "total": int(s.get("total") or 0),
        "error": s.get("error"),
    }


def request(asset_id, confirm: Optional[bool] = None) -> dict:
    """Something that moves the clips changed (or the editor confirmed or
    turned off the sync). Renders again when confirmed; clears the clips
    when turned off. Never raises: previews are a convenience."""
    try:
        s = get_state(asset_id)
        if confirm is None and not s:
            return {}
        confirmed = bool(s.get("confirmed")) if confirm is None else confirm
        if not confirmed and not s.get("confirmed") and not s.get("total"):
            # Nothing was made and nothing should be.
            return set_state(asset_id, confirmed=False, status="off") if s else {}
        gen = int(s.get("gen") or 0) + 1
        s = set_state(asset_id, confirmed=confirmed, gen=gen, status="queued" if confirmed else "off",
                      error=None, **({} if confirmed else {"done": 0, "total": 0}))
        from ..tasks.vfx_preview_tasks import prepare_vfx_previews
        prepare_vfx_previews.apply_async(args=[str(asset_id), gen], countdown=DEBOUNCE_S if confirm is None else 2,
                                         queue="transcoding")
        return s
    except Exception as exc:  # noqa: BLE001
        log.warning("VFX previews request for %s failed: %s", asset_id, exc)
        return {}


def shared_with_previews(db, asset) -> bool:
    """A live tracker link plays this cut's VFX shots."""
    from datetime import datetime, timezone
    from ..models.tracker_link import TrackerLink
    from ..routers.tracker_links import _cut_asset

    now = datetime.now(timezone.utc)
    for link in db.query(TrackerLink).filter(TrackerLink.project_id == asset.project_id).all():
        if not (link.enabled and link.include_vfx and getattr(link, "allow_previews", False)):
            continue
        if link.expires_at is not None and link.expires_at <= now:
            continue
        if link.asset_id == asset.id or (link.asset_id is None and getattr(_cut_asset(db, link), "id", None) == asset.id):
            return True
    return False


def auto(db, asset) -> None:
    """Get the clips ready without anyone asking: when a tracker link plays
    this cut's shots and its picture sync has been checked (by the tracker's
    own check or by hand). Not if the editor turned them off."""
    try:
        from ..models.editorial import EditImport
        s = get_state(asset.id)
        if s.get("confirmed") or s.get("off_by_user"):
            return
        imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
        if imp is None or getattr(imp, "frame_offset", None) is None:
            return
        if shared_with_previews(db, asset):
            request(asset.id, confirm=True)
    except Exception as exc:  # noqa: BLE001
        log.warning("Auto VFX previews for %s failed: %s", getattr(asset, "id", "?"), exc)


def request_project(db, project_id) -> None:
    """A change that can move clips in any of the project's cuts (a shot's
    handles or hiding it everywhere, the default handles)."""
    try:
        from ..models.editorial import EditImport
        for (aid,) in db.query(EditImport.asset_id).filter(EditImport.project_id == project_id).all():
            if get_state(aid):
                request(aid)
    except Exception as exc:  # noqa: BLE001
        log.warning("VFX previews request for project %s failed: %s", project_id, exc)


def clip_prefix(asset) -> str:
    return f"processed/{asset.project_id}/{asset.id}/"


def clip_key(asset, media_file, a: float, b: float) -> str:
    return (f"{clip_prefix(asset)}{media_file.version_id}/clips/"
            f"{int(round(a * 1000)):010d}_{int(round((b - a) * 1000)):07d}.mp4")


def shot_range(shot: dict, payload: dict, media_file) -> tuple[float, float, int, float]:
    """(a, b, handles, fps): the seconds of a shot's clip, its handles each
    side plus half a second. `shot` needs start_t and end_t."""
    fps = float(getattr(media_file, "fps", None) or (payload.get("import") or {}).get("fps") or 24)
    handles = shot.get("handles")
    handles = int(payload.get("handles") or 8) if handles is None else int(handles)
    pad = handles / fps + 0.5
    a = max(0.0, shot["start_t"] - 0.5 / fps - pad)
    return round(a, 4), round(shot["end_t"] + pad, 4), handles, fps


def render_clip(asset, media_file, a: float, b: float) -> str:
    """A 720p H.264 clip of [a, b] seconds, made once and kept in storage.
    Raises RuntimeError if ffmpeg can't make it."""
    from .s3_service import generate_internal_presigned_get_url, head_object_size, put_object

    key = clip_key(asset, media_file, a, b)
    try:
        if head_object_size(key):
            return key
    except Exception:  # noqa: BLE001 - make it
        pass
    source = generate_internal_presigned_get_url(media_file.s3_key_download or media_file.s3_key_raw, expires_in=900)
    with tempfile.TemporaryDirectory(prefix="ff-clip-") as tmp:
        out = os.path.join(tmp, "clip.mp4")
        try:
            subprocess.run(
                ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                 "-ss", f"{a:.3f}", *upload_input_args(), "-i", source, "-t", f"{b - a:.3f}",
                 "-vf", "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                 "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out],
                check=True, capture_output=True, timeout=180,
            )
            with open(out, "rb") as f:
                data = f.read()
        except (subprocess.SubprocessError, OSError) as exc:
            raise RuntimeError(f"ffmpeg couldn't make the clip: {exc}") from exc
    put_object(key, data, content_type="video/mp4")
    return key


def wanted_clips(db, asset) -> tuple[object, list[tuple[float, float]]]:
    """(media file, [(a, b)]) for every visible shot of the cut's newest
    ready version."""
    from ..routers import editorial
    from ..routers.tracker_links import _ready_media, _with_times, shot_clock

    media_file = _ready_media(db, asset)
    if media_file is None:
        return None, []
    payload = editorial.vfx_payload(db, asset)
    shots = [s for s in payload.get("shots") or [] if not s.get("hidden")]
    _with_times({"shots": shots}, shot_clock(db, asset, media_file, payload.get("import")))
    ranges = []
    seen = set()
    for s in shots:
        a, b, _h, _f = shot_range(s, payload, media_file)
        if (a, b) not in seen:
            seen.add((a, b))
            ranges.append((a, b))
    return media_file, ranges


def stale_keys(existing: list[str], keep: set[str]) -> list[str]:
    return [k for k in existing if "/clips/" in k and k.endswith(".mp4") and k not in keep]


def asset_uuid(v) -> uuid.UUID:
    return v if isinstance(v, uuid.UUID) else uuid.UUID(str(v))
