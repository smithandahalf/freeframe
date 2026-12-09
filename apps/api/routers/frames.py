"""Still frames of a video version at a given time (fork).

Used by the printable comment report for each comment's thumbnail. A frame is
grabbed once with FFmpeg from the version's single-file MP4 (or the master
when there is none), stored under the version's output prefix so the
retention purge takes it with the version, and served as a presigned link.
"""
import logging
import os
import subprocess
import tempfile
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import AssetType
from ..models.user import User
from ..services.s3_service import (
    generate_internal_presigned_get_url, generate_presigned_get_url, head_object_size, put_object,
)
from .assets import _ready_media_file

log = logging.getLogger(__name__)
router = APIRouter(tags=["frames"])

FRAME_WIDTH = 480


@router.get("/assets/{asset_id}/versions/{version_id}/frame")
def get_frame(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    t: float = Query(..., ge=0, le=7 * 24 * 3600),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """{"url": presigned JPEG} of the frame at `t` seconds."""
    asset, media_file = _ready_media_file(db, asset_id, version_id, current_user)
    if asset.asset_type != AssetType.video:
        raise HTTPException(status_code=400, detail="Frames exist only for video")
    if media_file.duration_seconds:
        t = min(t, max(0.0, media_file.duration_seconds - 0.05))
    # Tenth-of-a-second steps: close enough for a thumbnail, and repeat
    # requests for nearby comments share one file.
    tenths = int(round(t * 10))
    key = f"processed/{asset.project_id}/{asset.id}/{media_file.version_id}/frames/{tenths:08d}.jpg"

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
                     "-ss", f"{tenths / 10:.1f}", "-i", source, "-frames:v", "1",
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
    return {"url": generate_presigned_get_url(key)}
