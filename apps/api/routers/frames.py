"""Still frames of a video version at a given time (fork).

Used by the printable comment report for each comment's thumbnail. A frame is
grabbed once with FFmpeg from the version's single-file MP4 (or the master
when there is none), stored under the version's output prefix so the
retention purge takes it with the version, and served as a presigned link.

Each version keeps at most MAX_FRAMES_PER_VERSION of them: past that, the
oldest are deleted as new ones are made, so a long-running report or a caller
asking for every tenth of a second can't grow a version's folder without end.
Grabs are also rate limited per caller, since each one runs FFmpeg.
"""
import json
import logging
import os
import subprocess
import tempfile
import uuid
from types import SimpleNamespace

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from packages.transcoder.input_policy import upload_input_args

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import AssetType
from ..models.user import User
from ..services import frame_rate
from ..services.s3_service import (
    delete_object, generate_internal_presigned_get_url, generate_presigned_get_url, head_object_size,
    _get_listing_client, list_keys, put_object,
)
from .assets import _ready_media_file

log = logging.getLogger(__name__)
router = APIRouter(tags=["frames"])

FRAME_WIDTH = 480
# Enough for a feature's cut list and continuity thumbnails at once (fork):
# at 300 the oldest were deleted while a long list still showed them, and
# its thumbnails broke. About 30 KB each.
MAX_FRAMES_PER_VERSION = 4000


def _trim_frames(prefix: str, keep: int = MAX_FRAMES_PER_VERSION) -> int:
    """Delete the oldest frames under `prefix` beyond `keep`. Best effort."""
    try:
        # The listing client has short timeouts: a slow store must not hold
        # up the request that just made a frame.
        frames = sorted(list_keys(prefix, client=_get_listing_client()), key=lambda o: o[1])
    except Exception:  # noqa: BLE001 - a full folder is not worth failing a request over
        log.debug("could not list %s", prefix, exc_info=True)
        return 0
    extra = frames[: max(0, len(frames) - keep)]
    for key, _modified, _size in extra:
        try:
            delete_object(key)
        except Exception:  # noqa: BLE001
            log.debug("could not delete %s", key, exc_info=True)
    return len(extra)


@router.get("/assets/{asset_id}/versions/{version_id}/timecode")
def get_source_timecode(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The source's own start timecode, so the player can show the editor's
    timeline timecode (01:00:00:00...) instead of counting from zero.

    {"start_tc": "01:00:00:00" | null, "fps": 23.976 | null, "drop_frame": bool}.
    Read once from the master's tags with ffprobe and kept in Redis for 30 days
    (an empty string remembers "none"), so only the first viewer waits.
    """
    asset, media_file = _ready_media_file(db, asset_id, version_id, current_user)
    return source_timecode(db, asset, media_file)


def source_timecode(db, asset, media_file) -> dict:
    """The answer for get_source_timecode, shared with share links."""
    from ..services import comment_export
    from ..services.redis_service import get_redis
    from .comments import _probe_source_timecode

    fps = media_file.fps
    # The rate as an exact fraction (fork): 24/1 and 24000/1001 are not the
    # same rate, whatever a rounded float suggests.
    rate = frame_rate.exact_rate(fps)
    exact = {"fps_num": rate[0], "fps_den": rate[1]} if rate else {"fps_num": None, "fps_den": None}
    if asset.asset_type != AssetType.video:
        return {"start_tc": None, "fps": fps, "drop_frame": False, **exact}
    # v2: answers cached under the old key could be a failed read remembered
    # as "no timecode" (fork); everything is read again once.
    key = f"start_tc2:{media_file.version_id}"
    try:
        r = get_redis()
        cached = r.get(key)
    except Exception:  # noqa: BLE001 - no cache: probe every time
        r, cached = None, None
    if cached is None:
        spec = comment_export.snap_fps(fps or 24) or comment_export.snap_fps(24)
        probe = SimpleNamespace(id=media_file.id, s3_key_raw=media_file.s3_key_raw)
        db.commit()  # don't hold the read transaction across the probe
        status: dict = {"rate_wanted": True}
        # A big master (an 8 GB longplay) can take a while to open over the
        # network: give it a minute. A read that failed is tried again in five
        # minutes rather than remembered as "no timecode" for a month.
        tc = _probe_source_timecode(probe, spec, status, timeout=60) or ""
        if r is not None:
            try:
                r.set(key, tc, ex=300 if status.get("failed") else 30 * 86400)
                # Whether the frame rate varies, from the same look (fork).
                if "rate" in status:
                    r.set(f"rate1:{media_file.version_id}", json.dumps(status["rate"]), ex=30 * 86400)
            except Exception:  # noqa: BLE001
                pass
    else:
        tc = cached.decode() if isinstance(cached, bytes) else cached
    # Variable frame rate (fork): known once the file has been looked at
    # (new versions on their first view); null for one cached before that.
    variable = {"vfr": None, "avg_fps": None, "frame_rate_mode": "unknown"}
    if r is not None:
        try:
            raw = r.get(f"rate1:{media_file.version_id}")
            if raw:
                info = json.loads(raw.decode() if isinstance(raw, bytes) else raw)
                variable = {"vfr": info.get("vfr"), "avg_fps": info.get("avg_fps"),
                            "frame_rate_mode": info.get("frame_rate_mode", "unknown")}
        except Exception:  # noqa: BLE001 - unknown, not wrong
            pass
    from .editorial import sync_offset_for

    # The AAF's picture sync for this video (fork): a player shows the Avid
    # timeline's timecode by taking it off (the trackers apply it themselves).
    return {"start_tc": tc or None, "fps": fps, "drop_frame": ";" in (tc or ""),
            "sync_offset": sync_offset_for(db, asset.id, media_file.version_id),
            **exact, **variable}


@router.get(
    "/assets/{asset_id}/versions/{version_id}/frame",
    dependencies=[Depends(rate_limit("frame_grab", 600, 60))],
)
def get_frame(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    t: float = Query(..., ge=0, le=7 * 24 * 3600),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """{"url": presigned JPEG} of the frame at `t` seconds."""
    asset, media_file = _ready_media_file(db, asset_id, version_id, current_user)
    return frame_url(asset, media_file, t)


def frame_url(asset, media_file, t: float) -> dict:
    """{"url"} of a JPEG of the frame at `t` (grabbed once, then cached).
    Shared with tracker links (fork)."""
    return {"url": generate_presigned_get_url(frame_key(asset, media_file, t))}


def frame_bytes(asset, media_file, t: float) -> bytes:
    """The JPEG itself, for exports (fork)."""
    from ..config import settings
    from ..services.s3_service import get_s3_client
    key = frame_key(asset, media_file, t)
    return get_s3_client().get_object(Bucket=settings.s3_bucket, Key=key)["Body"].read()


def frame_key(asset, media_file, t: float) -> str:
    """The storage key of the frame at `t`, grabbing it first if needed."""
    if asset.asset_type != AssetType.video:
        raise HTTPException(status_code=400, detail="Frames exist only for video")
    if media_file.duration_seconds:
        t = min(t, max(0.0, media_file.duration_seconds - 0.05))
    # Tenth-of-a-second steps: close enough for a thumbnail, and repeat
    # requests for nearby comments share one file.
    tenths = int(round(t * 10))
    prefix = f"processed/{asset.project_id}/{asset.id}/{media_file.version_id}/frames/"
    key = f"{prefix}{tenths:08d}.jpg"

    try:
        cached = head_object_size(key)
    except Exception:  # noqa: BLE001 - treat as not cached
        cached = None
    if not cached:
        source = generate_internal_presigned_get_url(media_file.s3_key_download or media_file.s3_key_raw, expires_in=600)
        with tempfile.TemporaryDirectory(prefix="ff-frame-") as tmp:
            out = os.path.join(tmp, "frame.jpg")
            try:
                subprocess.run(
                    ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                     "-ss", f"{tenths / 10:.1f}", *upload_input_args(), "-i", source, "-frames:v", "1",
                     "-vf", f"scale={FRAME_WIDTH}:-2", "-q:v", "4", out],
                    check=True, capture_output=True, timeout=60,
                )
                with open(out, "rb") as f:
                    data = f.read()
            except (subprocess.SubprocessError, OSError) as exc:
                log.warning("Frame grab failed for %s at %.1fs: %s", media_file.version_id, tenths / 10, exc)
                raise HTTPException(status_code=502, detail="Could not grab that frame")
        if not data:
            raise HTTPException(status_code=502, detail="Could not grab that frame")
        put_object(key, data, content_type="image/jpeg")
        _trim_frames(prefix)
    return key
