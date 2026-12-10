"""Upload links: let anyone with a link send files into one folder.

Members manage links under /projects/{id}/upload-links. The public side,
/upload-links/public/{token}/..., runs the ordinary multipart upload (initiate,
presign each part, complete) on behalf of the link's creator, so files land
exactly as if they had uploaded them, then says in the asset's description who
actually sent them.
"""
import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset, AssetVersion, MediaFile
from ..models.folder import Folder
from ..models.project import Project, ProjectRole
from ..models.upload_link import UploadLink
from ..models.user import User
from ..schemas.upload import (
    AbortUploadRequest, CompleteUploadRequest, CompleteUploadResponse,
    InitiateUploadRequest, InitiateUploadResponse, PresignPartRequest, PresignPartResponse,
    MAX_MULTIPART_BYTES,
)
from ..services.permissions import require_project_role
from . import upload as upload_routes

router = APIRouter(tags=["upload-links"])


# ── Schemas ──────────────────────────────────────────────────────────────────

class UploadLinkCreate(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    message: Optional[str] = Field(default=None, max_length=4000)
    folder_id: Optional[uuid.UUID] = None
    expires_at: Optional[datetime] = None


class UploadLinkUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    message: Optional[str] = Field(default=None, max_length=4000)
    is_enabled: Optional[bool] = None
    expires_at: Optional[datetime] = None
    clear_expiry: bool = False


class UploadLinkResponse(BaseModel):
    id: uuid.UUID
    token: str
    title: str
    message: Optional[str] = None
    folder_id: Optional[uuid.UUID] = None
    folder_name: Optional[str] = None
    is_enabled: bool
    is_expired: bool
    expires_at: Optional[datetime] = None
    upload_count: int
    last_upload_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    created_by_name: Optional[str] = None


class PublicUploadLink(BaseModel):
    title: str
    message: Optional[str] = None
    project_name: str
    folder_name: Optional[str] = None
    created_by_name: Optional[str] = None


class PublicInitiate(BaseModel):
    original_filename: str = Field(min_length=1, max_length=500)
    mime_type: str = Field(max_length=255)
    file_size_bytes: int = Field(gt=0, le=MAX_MULTIPART_BYTES)
    uploader_name: str = Field(min_length=1, max_length=255)
    uploader_email: Optional[str] = Field(default=None, max_length=255)


# ── Helpers ──────────────────────────────────────────────────────────────────

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _expired(link: UploadLink) -> bool:
    exp = link.expires_at
    if exp is None:
        return False
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    return exp < _now()


def _response(db: Session, link: UploadLink) -> UploadLinkResponse:
    folder_name = None
    if link.folder_id:
        folder = db.query(Folder).filter(Folder.id == link.folder_id).first()
        folder_name = folder.name if folder else None
    creator = db.query(User).filter(User.id == link.created_by).first()
    return UploadLinkResponse(
        id=link.id,
        token=link.token,
        title=link.title,
        message=link.message,
        folder_id=link.folder_id,
        folder_name=folder_name,
        is_enabled=link.is_enabled,
        is_expired=_expired(link),
        expires_at=link.expires_at,
        upload_count=link.upload_count or 0,
        last_upload_at=link.last_upload_at,
        created_at=link.created_at,
        created_by_name=creator.name if creator else None,
    )


def _managed_link(db: Session, link_id: uuid.UUID, user: User) -> UploadLink:
    link = db.query(UploadLink).filter(UploadLink.id == link_id, UploadLink.deleted_at.is_(None)).first()
    if not link:
        raise HTTPException(status_code=404, detail="Upload link not found")
    require_project_role(db, link.project_id, user, ProjectRole.editor)
    return link


def _live_link(db: Session, token: str) -> tuple[UploadLink, User]:
    """The link behind a public request, and the person uploads go in as.
    One answer for every way a link can be unusable, so a guess learns nothing."""
    gone = HTTPException(status_code=404, detail="This upload link isn't active")
    link = db.query(UploadLink).filter(UploadLink.token == token, UploadLink.deleted_at.is_(None)).first()
    if not link or not link.is_enabled or _expired(link):
        raise gone
    project = db.query(Project).filter(Project.id == link.project_id, Project.deleted_at.is_(None)).first()
    if not project:
        raise gone
    if link.folder_id:
        folder = db.query(Folder).filter(Folder.id == link.folder_id, Folder.deleted_at.is_(None)).first()
        if not folder:
            raise gone
    creator = db.query(User).filter(User.id == link.created_by, User.deleted_at.is_(None)).first()
    if not creator:
        raise gone
    try:
        require_project_role(db, link.project_id, creator, ProjectRole.editor)
    except HTTPException:
        raise gone
    return link, creator


def _require_link_upload(db: Session, link: UploadLink, version: Optional[AssetVersion]) -> AssetVersion:
    """The upload must be one this link started: its creator's, in its folder."""
    if not version or version.created_by != link.created_by:
        raise HTTPException(status_code=403, detail="Not part of this upload link")
    asset = db.query(Asset).filter(Asset.id == version.asset_id).first()
    if not asset or asset.project_id != link.project_id or asset.folder_id != link.folder_id:
        raise HTTPException(status_code=403, detail="Not part of this upload link")
    return version


# ── Members ──────────────────────────────────────────────────────────────────

@router.get("/projects/{project_id}/upload-links", response_model=list[UploadLinkResponse])
def list_upload_links(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    links = (
        db.query(UploadLink)
        .filter(UploadLink.project_id == project_id, UploadLink.deleted_at.is_(None))
        .order_by(UploadLink.created_at.desc())
        .all()
    )
    return [_response(db, link) for link in links]


@router.post("/projects/{project_id}/upload-links", response_model=UploadLinkResponse, status_code=status.HTTP_201_CREATED)
def create_upload_link(
    project_id: uuid.UUID,
    body: UploadLinkCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    if body.folder_id is not None:
        folder = db.query(Folder).filter(
            Folder.id == body.folder_id, Folder.project_id == project_id, Folder.deleted_at.is_(None),
        ).first()
        if not folder:
            raise HTTPException(status_code=404, detail="Folder not found")
    link = UploadLink(
        project_id=project_id,
        folder_id=body.folder_id,
        token=secrets.token_urlsafe(24),
        title=body.title.strip(),
        message=(body.message or "").strip() or None,
        created_by=current_user.id,
        is_enabled=True,
        expires_at=body.expires_at,
        upload_count=0,
    )
    db.add(link)
    db.commit()
    db.refresh(link)
    return _response(db, link)


@router.patch("/upload-links/{link_id}", response_model=UploadLinkResponse)
def update_upload_link(
    link_id: uuid.UUID,
    body: UploadLinkUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    link = _managed_link(db, link_id, current_user)
    if body.title is not None:
        link.title = body.title.strip()
    if body.message is not None:
        link.message = body.message.strip() or None
    if body.is_enabled is not None:
        link.is_enabled = body.is_enabled
    if body.clear_expiry:
        link.expires_at = None
    elif body.expires_at is not None:
        link.expires_at = body.expires_at
    db.commit()
    db.refresh(link)
    return _response(db, link)


@router.delete("/upload-links/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_upload_link(
    link_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    link = _managed_link(db, link_id, current_user)
    link.deleted_at = _now()
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ── Public ───────────────────────────────────────────────────────────────────

@router.get(
    "/upload-links/public/{token}",
    response_model=PublicUploadLink,
    dependencies=[Depends(rate_limit("upload_link_open", 60, 60))],
)
def open_upload_link(token: str, db: Session = Depends(get_db)):
    link, creator = _live_link(db, token)
    project = db.query(Project).filter(Project.id == link.project_id).first()
    folder = db.query(Folder).filter(Folder.id == link.folder_id).first() if link.folder_id else None
    return PublicUploadLink(
        title=link.title,
        message=link.message,
        project_name=project.name if project else "",
        folder_name=folder.name if folder else None,
        created_by_name=creator.name,
    )


@router.post(
    "/upload-links/public/{token}/initiate",
    response_model=InitiateUploadResponse,
    dependencies=[Depends(rate_limit("upload_link_initiate", 60, 60))],
)
def public_initiate(token: str, body: PublicInitiate, db: Session = Depends(get_db)):
    link, creator = _live_link(db, token)
    name = body.original_filename.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    resp = upload_routes.initiate_upload(
        InitiateUploadRequest(
            project_id=link.project_id,
            folder_id=link.folder_id,
            asset_name=name[:255],
            original_filename=name,
            mime_type=body.mime_type,
            file_size_bytes=body.file_size_bytes,
        ),
        db=db,
        current_user=creator,
    )
    asset = db.query(Asset).filter(Asset.id == resp.asset_id).first()
    if asset is not None:
        who = body.uploader_name.strip()
        if body.uploader_email:
            who = f"{who} <{body.uploader_email.strip()}>"
        asset.description = f"Sent by {who} through the upload link “{link.title}”"[:2000]
        db.commit()
    return resp


@router.post(
    "/upload-links/public/{token}/presign-part",
    response_model=PresignPartResponse,
    dependencies=[Depends(rate_limit("upload_link_parts", 2000, 60))],
)
def public_presign_part(token: str, body: PresignPartRequest, db: Session = Depends(get_db)):
    link, creator = _live_link(db, token)
    media_file = db.query(MediaFile).filter(MediaFile.s3_key_raw == body.s3_key).first()
    version = (
        db.query(AssetVersion).filter(AssetVersion.id == media_file.version_id).first() if media_file else None
    )
    _require_link_upload(db, link, version)
    return upload_routes.presign_part(body, db=db, current_user=creator)


@router.post(
    "/upload-links/public/{token}/complete",
    response_model=CompleteUploadResponse,
    dependencies=[Depends(rate_limit("upload_link_complete", 60, 60))],
)
def public_complete(
    token: str,
    body: CompleteUploadRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    link, creator = _live_link(db, token)
    version = db.query(AssetVersion).filter(AssetVersion.id == body.version_id).first()
    _require_link_upload(db, link, version)
    resp = upload_routes.complete_upload(body, background_tasks, db=db, current_user=creator)
    link.upload_count = (link.upload_count or 0) + 1
    link.last_upload_at = _now()
    db.commit()
    return resp


@router.post(
    "/upload-links/public/{token}/abort",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit("upload_link_abort", 60, 60))],
)
def public_abort(
    token: str,
    body: AbortUploadRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    link, creator = _live_link(db, token)
    version = db.query(AssetVersion).filter(AssetVersion.id == body.version_id).first()
    _require_link_upload(db, link, version)
    upload_routes.abort_upload(body, background_tasks, db=db, current_user=creator)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
