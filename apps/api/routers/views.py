"""Seen by: members' viewing reports, and the list on a file's details."""
import uuid
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion
from ..models.user import User
from ..models.view import AssetView, AssetViewSession
from ..services.avatar_keys import sign_avatar
from ..services.permissions import require_asset_access
from ..services.views import device_of, merge_ranges, record_view, viewer_key, watched_fraction

router = APIRouter(tags=["views"])


class ViewReport(BaseModel):
    version_id: uuid.UUID
    position: float = Field(ge=0, le=1_000_000)
    duration: Optional[float] = Field(default=None, ge=0, le=1_000_000)


class SeenByItem(BaseModel):
    version_id: uuid.UUID
    version_number: int
    user_id: Optional[uuid.UUID] = None
    name: Optional[str] = None
    email: Optional[str] = None
    avatar_url: Optional[str] = None
    avatar_color: Optional[str] = None
    via_share: bool
    furthest_seconds: float
    duration_seconds: Optional[float] = None
    watched: Optional[float] = None
    sessions: int
    last_seen_at: Optional[datetime] = None
    first_seen_at: Optional[datetime] = None
    #: (fork) watch history: the row's id (for its sittings), the latest
    #: sitting, everything played across sittings, and time spent.
    view_id: Optional[uuid.UUID] = None
    last_session: Optional[dict] = None
    played_ranges: list = []
    watched_seconds: float = 0.0
    coverage: Optional[float] = None


def _live_asset(db: Session, asset_id: uuid.UUID) -> Asset:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if not asset:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    return asset


@router.post("/assets/{asset_id}/views", status_code=status.HTTP_204_NO_CONTENT)
def report_view(
    asset_id: uuid.UUID,
    body: ViewReport,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    user_agent: Optional[str] = Header(default=None),
):
    asset = _live_asset(db, asset_id)
    require_asset_access(db, asset, current_user)
    version = db.query(AssetVersion).filter(
        AssetVersion.id == body.version_id,
        AssetVersion.asset_id == asset.id,
        AssetVersion.deleted_at.is_(None),
    ).first()
    if not version:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    record_view(
        db, version.id, viewer_key(user_id=current_user.id),
        position=body.position, duration=body.duration,
        user_id=current_user.id, name=current_user.name, email=current_user.email,
        device=device_of(user_agent),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/assets/{asset_id}/views", response_model=list[SeenByItem])
def list_views(
    asset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Everyone who has watched any version of this file, latest first."""
    asset = _live_asset(db, asset_id)
    require_asset_access(db, asset, current_user)
    rows = (
        db.query(AssetView, AssetVersion.version_number, User)
        .join(AssetVersion, AssetVersion.id == AssetView.version_id)
        .outerjoin(User, User.id == AssetView.user_id)
        .filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
        .order_by(AssetView.last_seen_at.desc())
        .limit(500)
        .all()
    )
    ids = [v.id for v, _n, _u in rows]
    sittings: dict = {}
    if ids:
        try:
            for s in (db.query(AssetViewSession).filter(AssetViewSession.view_id.in_(ids))
                      .order_by(AssetViewSession.started_at.asc()).all()):
                if isinstance(s, AssetViewSession):
                    sittings.setdefault(s.view_id, []).append(s)
        except Exception:  # noqa: BLE001 - before the migration ran
            sittings = {}
    out = []
    for view, version_number, user in rows:
        mine = sittings.get(view.id, [])
        ranges: list = []
        for s in mine:
            for a, b in s.ranges or []:
                ranges = merge_ranges(ranges, a, b)
        covered = sum(b - a for a, b in ranges)
        latest = mine[-1] if mine else None
        out.append(SeenByItem(
            version_id=view.version_id,
            version_number=version_number,
            user_id=view.user_id,
            name=(user.name if user else None) or view.viewer_name,
            email=(user.email if user else None) or view.viewer_email,
            avatar_url=sign_avatar(user.id, user.avatar_url) if user else None,
            avatar_color=user.avatar_color if user else None,
            via_share=view.via_share,
            furthest_seconds=view.furthest_seconds or 0.0,
            duration_seconds=view.duration_seconds,
            watched=watched_fraction(view.furthest_seconds or 0.0, view.duration_seconds),
            sessions=view.sessions or 1,
            last_seen_at=view.last_seen_at,
            first_seen_at=view.first_seen_at,
            view_id=view.id,
            last_session=_sitting_body(latest) if latest else None,
            played_ranges=ranges,
            watched_seconds=round(sum(s.played_seconds or 0 for s in mine), 1),
            coverage=(min(1.0, covered / view.duration_seconds) if view.duration_seconds and mine else None),
        ))
    return out



def _sitting_body(s: AssetViewSession) -> dict:
    return {
        "id": str(s.id),
        "started_at": s.started_at.isoformat() if s.started_at else None,
        "last_at": s.last_at.isoformat() if s.last_at else None,
        "start_position": s.start_position, "last_position": s.last_position,
        "played_seconds": round(s.played_seconds or 0.0, 1), "ranges": s.ranges or [],
        "seeks": s.seeks or 0, "device": s.device,
    }


@router.get("/assets/{asset_id}/views/{view_id}/sessions")
def view_sessions(
    asset_id: uuid.UUID,
    view_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Every sitting of one person on one version, newest first (fork)."""
    asset = _live_asset(db, asset_id)
    require_asset_access(db, asset, current_user)
    view = (
        db.query(AssetView).join(AssetVersion, AssetVersion.id == AssetView.version_id)
        .filter(AssetView.id == view_id, AssetVersion.asset_id == asset.id).first()
    )
    if view is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    rows = (db.query(AssetViewSession).filter(AssetViewSession.view_id == view.id)
            .order_by(AssetViewSession.started_at.desc()).limit(200).all())
    return [_sitting_body(s) for s in rows]
