"""Review copies with burn-ins (fork): start one, then poll for the link.

POST /assets/{asset_id}/versions/{version_id}/review-copy
GET  /review-copies/{job_id}
"""
import json
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset, AssetType, AssetVersion, MediaFile
from ..models.user import User
from ..services.permissions import require_asset_access

router = APIRouter(tags=["review-copy"])


class ReviewCopyRequest(BaseModel):
    timecode: bool = True
    name: bool = True
    notes: bool = True
    include_resolved: bool = False
    include_internal: bool = False
    watermark: Optional[str] = Field(default=None, max_length=80)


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
    get_redis().set(job_key(job_id), json.dumps({"status": "queued", "user_id": str(current_user.id)}), ex=86_400)
    render_review_copy.delay(job_id, str(version.id), options)
    return {"job_id": job_id, "status": "queued"}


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
    out = {"status": state.get("status"), "error": state.get("error")}
    if state.get("status") == "ready" and state.get("key"):
        out["url"] = generate_presigned_get_url(
            state["key"], expires_in=3600, download_filename=state.get("filename") or "review.mp4",
        )
        out["filename"] = state.get("filename")
    return out
