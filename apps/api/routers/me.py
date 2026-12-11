from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import String, cast, exists, or_, select
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.user import User
from ..models.asset import Asset
from ..models.folder import Folder
from ..models.project import Project, ProjectMember
from ..models.share import AssetShare
from ..models.activity import Mention, Notification
from ..models.comment import Comment
from ..schemas.asset import AssetResponse, NotificationResponse
from ..routers.assets import _build_asset_response, _build_asset_responses_bulk
from ..routers.comments import _comment_is_listed
from ..services.search import escape_like
from ..services.permissions import accessible_asset_clause

router = APIRouter(prefix="/me", tags=["me"])


def _apply_search_filters(
    query, user: User, *, status=None, asset_type=None, assignee=None, uploaded_by=None,
    after=None, before=None, min_duration=None, max_duration=None, transcript=None,
):
    """The search page's filters on top of whatever /me/assets has already
    narrowed to. Duration and transcript look at any live version."""
    from fastapi import HTTPException as _H

    from ..models.asset import AssetStatus, AssetType, AssetVersion, MediaFile
    from ..models.transcript import Transcript

    if status:
        try:
            query = query.filter(Asset.status == AssetStatus(status))
        except ValueError:
            raise _H(status_code=422, detail="Unknown status")
    if asset_type:
        try:
            types = [AssetType(t.strip()) for t in asset_type.split(",") if t.strip()]
        except ValueError:
            raise _H(status_code=422, detail="Unknown asset type")
        if types:
            query = query.filter(Asset.asset_type.in_(types))
    if assignee:
        if assignee == "me":
            query = query.filter(Asset.assignee_id == user.id)
        else:
            try:
                query = query.filter(Asset.assignee_id == uuid.UUID(assignee))
            except ValueError:
                raise _H(status_code=422, detail="Unknown assignee")
    if uploaded_by:
        query = query.filter(Asset.created_by == uploaded_by)
    if after:
        query = query.filter(Asset.created_at >= after)
    if before:
        query = query.filter(Asset.created_at < before)
    if min_duration is not None or max_duration is not None:
        dur = (
            select(MediaFile.id)
            .join(AssetVersion, AssetVersion.id == MediaFile.version_id)
            .where(AssetVersion.asset_id == Asset.id, AssetVersion.deleted_at.is_(None))
        )
        if min_duration is not None:
            dur = dur.where(MediaFile.duration_seconds >= min_duration)
        if max_duration is not None:
            dur = dur.where(MediaFile.duration_seconds <= max_duration)
        query = query.filter(exists(dur))
    if transcript and transcript.strip():
        said = (
            select(Transcript.id)
            .join(AssetVersion, AssetVersion.id == Transcript.version_id)
            .where(
                AssetVersion.asset_id == Asset.id,
                AssetVersion.deleted_at.is_(None),
                Transcript.text.ilike(f"%{escape_like(transcript.strip())}%"),
            )
        )
        query = query.filter(exists(said))
    return query


@router.get("/assets", response_model=list[AssetResponse])
def list_my_assets(
    filter: Optional[str] = Query(default=None, description="owned|shared|mentioned|assigned|due_soon"),
    q: Optional[str] = Query(default=None, description="Search by asset name"),
    # The search page's filters (fork). All optional and combined with AND.
    status: Optional[str] = Query(default=None, description="draft|in_review|approved|rejected|archived"),
    asset_type: Optional[str] = Query(default=None, description="Comma-separated asset types"),
    assignee: Optional[str] = Query(default=None, description="'me' or a user id"),
    uploaded_by: Optional[uuid.UUID] = Query(default=None),
    after: Optional[datetime] = Query(default=None, description="Uploaded on or after"),
    before: Optional[datetime] = Query(default=None, description="Uploaded before"),
    min_duration: Optional[float] = Query(default=None, ge=0),
    max_duration: Optional[float] = Query(default=None, ge=0),
    transcript: Optional[str] = Query(default=None, description="Words said in the latest transcript"),
    in_text: bool = Query(default=False, description="Also match description and keywords"),
    sort: str = Query(default="newest", description="newest|oldest|name"),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Called directly (tests, other routes), unset filters arrive as their
    # Query() markers; read those as "not given".
    from fastapi import params as _params

    def _given(v, default=None):
        return default if isinstance(v, _params.Param) else v

    status, asset_type, assignee = _given(status), _given(asset_type), _given(assignee)
    uploaded_by, after, before = _given(uploaded_by), _given(after), _given(before)
    min_duration, max_duration = _given(min_duration), _given(max_duration)
    transcript, in_text, sort = _given(transcript), _given(in_text, False), _given(sort, "newest")

    if filter == "owned":
        query = db.query(Asset).filter(
            Asset.created_by == current_user.id,
            Asset.deleted_at.is_(None),
        )

    elif filter == "shared":
        shared_ids = db.query(AssetShare.asset_id).filter(
            AssetShare.shared_with_user_id == current_user.id,
            AssetShare.deleted_at.is_(None),
        ).subquery()
        query = db.query(Asset).filter(
            Asset.id.in_(shared_ids),
            Asset.deleted_at.is_(None),
        )

    elif filter == "mentioned":
        mentioned = (
            db.query(Comment)
            .join(Asset, Comment.asset_id == Asset.id)
            .join(Mention, Mention.comment_id == Comment.id)
            .filter(
                Mention.mentioned_user_id == current_user.id,
                Asset.deleted_at.is_(None),
                Comment.deleted_at.is_(None),
            )
            .all()
        )
        # Only a mention in a comment the asset's listing still shows, as the
        # bell does: not one in a thread that begins on a deleted version (#419)
        # or under a deleted comment. SQL cannot see that, so each comment is
        # walked up its thread, until its asset is already in.
        ids: set[uuid.UUID] = set()
        for comment in mentioned:
            if comment.asset_id not in ids and _comment_is_listed(db, comment):
                ids.add(comment.asset_id)
        query = db.query(Asset).filter(Asset.id.in_(ids), Asset.deleted_at.is_(None))

    elif filter == "assigned":
        query = db.query(Asset).filter(
            Asset.assignee_id == current_user.id,
            Asset.deleted_at.is_(None),
        )

    elif filter == "due_soon":
        now = datetime.now(timezone.utc)
        query = db.query(Asset).filter(
            Asset.assignee_id == current_user.id,
            Asset.due_date.isnot(None),
            Asset.due_date <= now + timedelta(days=7),
            Asset.deleted_at.is_(None),
        )

    else:
        # All accessible: member of project OR directly shared OR assigned
        project_ids = db.query(ProjectMember.project_id).filter(
            ProjectMember.user_id == current_user.id,
            ProjectMember.deleted_at.is_(None),
        ).subquery()
        shared_ids = db.query(AssetShare.asset_id).filter(
            AssetShare.shared_with_user_id == current_user.id,
            AssetShare.deleted_at.is_(None),
        ).subquery()
        query = db.query(Asset).filter(
            Asset.deleted_at.is_(None),
        ).filter(
            or_(
                Asset.project_id.in_(project_ids),
                Asset.id.in_(shared_ids),
                Asset.assignee_id == current_user.id,
            )
        )

    # Nothing from a project in the trash, whichever filter found it.
    query = query.join(Project, Project.id == Asset.project_id).filter(Project.deleted_at.is_(None))
    # And nothing the user can no longer open, whichever filter found it. Being
    # mentioned on an asset, or assigned to it, is a record of the past and not a
    # way in: once someone has left the project or their share has ended, the
    # asset leaves these lists with it, as it does GET /assets/{id}.
    query = query.filter(accessible_asset_clause(current_user))

    # Apply search filter
    if q and q.strip():
        like = f"%{escape_like(q.strip())}%"
        if in_text:
            query = query.filter(or_(
                Asset.name.ilike(like),
                Asset.description.ilike(like),
                cast(Asset.keywords, String).ilike(like),
            ))
        else:
            query = query.filter(Asset.name.ilike(like))
    query = _apply_search_filters(
        query, current_user,
        status=status, asset_type=asset_type, assignee=assignee, uploaded_by=uploaded_by,
        after=after, before=before, min_duration=min_duration, max_duration=max_duration,
        transcript=transcript,
    )

    order = {
        "oldest": Asset.created_at.asc(),
        "name": Asset.name.asc(),
    }.get(sort, Asset.created_at.desc())
    assets = query.order_by(order).offset(skip).limit(limit).all()
    return _build_asset_responses_bulk(assets, db)


@router.get("/folders")
def search_my_folders(
    q: Optional[str] = Query(default=None, description="Search by folder name"),
    limit: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Search folders across all projects the user has access to."""
    project_ids = db.query(ProjectMember.project_id).filter(
        ProjectMember.user_id == current_user.id,
        ProjectMember.deleted_at.is_(None),
    ).subquery()

    query = db.query(Folder).join(Project, Project.id == Folder.project_id).filter(
        Folder.project_id.in_(project_ids),
        Folder.deleted_at.is_(None),
        Project.deleted_at.is_(None),
    )
    if q and q.strip():
        query = query.filter(Folder.name.ilike(f"%{escape_like(q.strip())}%"))

    folders = query.order_by(Folder.name).limit(limit).all()

    # Include project name for context
    results = []
    for f in folders:
        project = db.query(Project).filter(Project.id == f.project_id).first()
        results.append({
            "id": str(f.id),
            "name": f.name,
            "project_id": str(f.project_id),
            "project_name": project.name if project else None,
            "item_count": f.item_count if hasattr(f, 'item_count') else 0,
        })
    return results


## Notification endpoints moved to routers/notifications.py (enriched responses)
