"""Transcripts of asset versions: read, (re)request, and export as captions.

Reading goes through the same gate as the asset itself; asking for a new
transcription is an editor's, like the other actions that start work.
"""
import uuid

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset, AssetVersion
from ..models.project import ProjectRole
from ..models.transcript import Transcript
from ..models.user import User
from ..services.captions import to_srt, to_vtt
from ..services.s3_service import build_content_disposition
from ..services.permissions import require_asset_access, require_project_role

router = APIRouter(tags=["transcripts"])


def _asset_and_version(db: Session, asset_id: uuid.UUID, version_id: uuid.UUID):
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if not asset:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    version = (
        db.query(AssetVersion)
        .filter(
            AssetVersion.id == version_id,
            AssetVersion.asset_id == asset_id,
            AssetVersion.deleted_at.is_(None),
        )
        .first()
    )
    if not version:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    return asset, version


def _body(transcript: Transcript | None) -> dict:
    base = {"enabled": settings.transcription_enabled,
            "default_language": (settings.whisper_language or "auto").lower()}
    if transcript is None:
        return {**base, "status": "none", "segments": [], "language": None, "model": None,
                "error": None, "progress": None, "updated_at": None}
    return {
        **base,
        "status": transcript.status.value,
        "segments": transcript.segments or [],
        "language": transcript.language,
        "model": transcript.model,
        "error": transcript.error,
        "progress": transcript.progress,
        "updated_at": transcript.updated_at.isoformat() if transcript.updated_at else None,
    }


@router.get("/assets/{asset_id}/versions/{version_id}/transcript")
def get_transcript(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_asset_access(db, asset, current_user)
    transcript = db.query(Transcript).filter(Transcript.version_id == version.id).first()
    return _body(transcript)


class TranscriptRequest(BaseModel):
    # "auto" lets Whisper detect it; omitted uses WHISPER_LANGUAGE.
    language: str | None = Field(default=None, max_length=8)


@router.post("/assets/{asset_id}/versions/{version_id}/transcript", status_code=status.HTTP_202_ACCEPTED)
def request_transcript(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: TranscriptRequest | None = Body(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Queue a transcription, or a fresh one in place of what is there."""
    from ..tasks.transcription_tasks import NotTranscribable, dispatch_transcription

    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, current_user, ProjectRole.editor)
    if not settings.transcription_enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Transcription is not set up on this server (TRANSCRIPTION_ENABLED)",
        )
    kwargs = {}
    if body is not None and body.language is not None:
        kwargs["language"] = body.language
    try:
        transcript = dispatch_transcription(db, version, requested_by=current_user.id, **kwargs)
    except (NotTranscribable, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    return _body(transcript)


@router.get("/assets/{asset_id}/versions/{version_id}/captions")
def export_captions(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    format: str = Query("srt", pattern="^(srt|vtt)$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The transcript as an SRT or WebVTT file."""
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_asset_access(db, asset, current_user)
    transcript = db.query(Transcript).filter(Transcript.version_id == version.id).first()
    if transcript is None or transcript.status.value != "ready":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No transcript for this version yet")

    segments = transcript.segments or []
    body = to_srt(segments) if format == "srt" else to_vtt(segments)
    media_type = "application/x-subrip" if format == "srt" else "text/vtt"
    filename = f"{asset.name} v{version.version_number}.{format}"
    return Response(
        content=body,
        media_type=f"{media_type}; charset=utf-8",
        headers={"Content-Disposition": build_content_disposition(filename)},
    )
