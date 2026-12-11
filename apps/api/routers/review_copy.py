"""Review copies with burn-ins (fork): start one, then poll for the link.

POST /assets/{asset_id}/versions/{version_id}/review-copy
GET  /review-copies/{job_id}
"""
import json
import time
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset, AssetType, AssetVersion, MediaFile
from ..models.user import User
from ..services.permissions import require_asset_access

router = APIRouter(tags=["review-copy"])


Corner = Literal["top_left", "top_right", "bottom_left", "bottom_right"]


class ReviewCopyRequest(BaseModel):
    # What is written on the picture.
    timecode: bool = True
    timecode_corner: Corner = "top_right"
    name: bool = True
    show_version: bool = True
    show_project: bool = False
    show_date: bool = False
    title_corner: Corner = "top_left"
    notes: bool = True
    note_authors: bool = True
    include_resolved: bool = False
    include_internal: bool = False
    # The watermark: who the copy is for, their company, any other text.
    watermark_name: Optional[str] = Field(default=None, max_length=60)
    watermark_company: Optional[str] = Field(default=None, max_length=60)
    watermark: Optional[str] = Field(default=None, max_length=60)
    watermark_date: bool = False
    watermark_position: Literal["center", "lower_third", "tiled", "top_left", "top_right", "bottom_left", "bottom_right"] = "center"
    watermark_opacity: float = Field(default=0.22, ge=0.05, le=0.8)
    watermark_size: Literal["small", "medium", "large"] = "medium"


@router.post(
    "/assets/{asset_id}/versions/{version_id}/review-copy",
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(rate_limit("review_copy", 10, 600))],
)
def start_review_copy(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: ReviewCopyRequest,
    db=Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from ..services.redis_service import get_redis
    from ..tasks.review_copy_tasks import job_key, render_review_copy

    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    require_asset_access(db, asset, current_user)
    if asset.asset_type != AssetType.video:
        raise HTTPException(status_code=422, detail="Review copies are for video")
    version = db.query(AssetVersion).filter(
        AssetVersion.id == version_id, AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None),
    ).first()
    media = version and db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
    if not version or not media:
        raise HTTPException(status_code=404, detail="Version not found")
    if body.include_internal and not _is_member(db, asset, current_user):
        raise HTTPException(status_code=403, detail="Internal notes are for project members")

    options = body.model_dump()
    if body.timecode:
        # The start the player shows (frames.py caches it); zero when none.
        try:
            cached = get_redis().get(f"start_tc:{version.id}")
            cached = cached.decode() if isinstance(cached, bytes) else cached
        except Exception:  # noqa: BLE001
            cached = None
        options["start_tc"] = cached or None

    job_id = uuid.uuid4().hex
    queue = _pick_queue()
    get_redis().set(job_key(job_id), json.dumps({
        "status": "queued",
        "user_id": str(current_user.id),
        "queue": queue,
        "version_id": str(version.id),
        "options": options,
        "queued_at": time.time(),
    }), ex=86_400)
    render_review_copy.apply_async(args=[job_id, str(version.id), options], queue=queue)
    return {"job_id": job_id, "status": "queued", "worker": WORKER_LABELS.get(queue, queue)}


WORKER_LABELS = {"transcoding_b": "Mac Studio", "transcoding": "NAS"}
#: A job the Mac has not started after this long is sent to the NAS instead.
MAC_CLAIM_SECONDS = 90


def _pick_queue() -> str:
    """The Mac Studio when its worker is up (it is much faster), else the NAS."""
    try:
        from ..services.worker_fallback import MAC_QUEUE, NAS_QUEUE, worker_status

        mac = (worker_status() or {}).get(MAC_QUEUE) or {}
        return MAC_QUEUE if mac.get("online") else NAS_QUEUE
    except Exception:  # noqa: BLE001 - no answer: the NAS is always there
        return "transcoding"


def _is_member(db, asset: Asset, user: User) -> bool:
    from ..models.project import ProjectMember

    return db.query(ProjectMember).filter(
        ProjectMember.project_id == asset.project_id,
        ProjectMember.user_id == user.id,
        ProjectMember.deleted_at.is_(None),
    ).first() is not None


@router.get("/review-copies/{job_id}")
def review_copy_status(job_id: str, current_user: User = Depends(get_current_user)):
    from ..services.redis_service import get_redis
    from ..services.s3_service import generate_presigned_get_url
    from ..tasks.review_copy_tasks import job_key

    raw = get_redis().get(job_key(job_id))
    if not raw:
        raise HTTPException(status_code=404, detail="That review copy has expired")
    state = json.loads(raw)
    if state.get("user_id") != str(current_user.id):
        raise HTTPException(status_code=404, detail="That review copy has expired")
    if (
        state.get("status") == "queued"
        and state.get("queue") == "transcoding_b"
        and time.time() - float(state.get("queued_at") or 0) > MAC_CLAIM_SECONDS
        and state.get("version_id")
    ):
        # The Mac never started it (asleep, or an older worker without this
        # task): the NAS does it instead.
        from ..tasks.review_copy_tasks import render_review_copy

        state.update(queue="transcoding", queued_at=time.time())
        get_redis().set(job_key(job_id), json.dumps(state), ex=86_400)
        render_review_copy.apply_async(args=[job_id, state["version_id"], state.get("options") or {}], queue="transcoding")
    out = {
        "status": state.get("status"),
        "error": state.get("error"),
        "worker": WORKER_LABELS.get(state.get("queue") or "", None),
    }
    if state.get("status") == "ready" and state.get("key"):
        out["url"] = generate_presigned_get_url(
            state["key"], expires_in=3600, download_filename=state.get("filename") or "review.mp4",
        )
        out["filename"] = state.get("filename")
    return out
