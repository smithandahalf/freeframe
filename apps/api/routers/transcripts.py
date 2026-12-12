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
from ..services.script_match import label_segments, parse_script, speakers_of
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
                "error": None, "progress": None, "script_asset_id": None, "script_asset_ids": [], "speakers": [], "edited": False,
                "updated_at": None}
    return {
        **base,
        "status": transcript.status.value,
        "segments": transcript.segments or [],
        "language": transcript.language,
        "model": transcript.model,
        "error": transcript.error,
        "progress": transcript.progress,
        "script_asset_id": str(transcript.script_asset_id) if transcript.script_asset_id else None,
        "script_asset_ids": [str(x) for x in (transcript.script_asset_ids or [])]
        or ([str(transcript.script_asset_id)] if transcript.script_asset_id else []),
        "speakers": speakers_of(transcript.segments or []),
        "edited": any(seg.get("edited") for seg in (transcript.segments or [])),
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


class SpeakersRequest(BaseModel):
    #: One script (older clients) or several (fork): matched against all of
    #: their dialogue together.
    script_asset_id: uuid.UUID | None = None
    script_asset_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)

    def ids(self) -> list[uuid.UUID]:
        out = list(self.script_asset_ids)
        if self.script_asset_id and self.script_asset_id not in out:
            out.insert(0, self.script_asset_id)
        return out


def _ready_transcript(db: Session, version) -> Transcript:
    transcript = db.query(Transcript).filter(Transcript.version_id == version.id).first()
    if transcript is None or transcript.status.value != "ready":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Transcribe this version first")
    return transcript


def _script_pages(db: Session, script: Asset) -> list[str]:
    """The text of a document asset's newest ready version, page by page."""
    import json
    from ..models.asset import AssetType, MediaFile, ProcessingStatus
    from ..services.s3_service import _get_probe_client

    if script.asset_type != AssetType.document:
        raise HTTPException(status_code=400, detail="Pick a PDF document as the script")
    row = (
        db.query(MediaFile)
        .join(AssetVersion, AssetVersion.id == MediaFile.version_id)
        .filter(
            AssetVersion.asset_id == script.id,
            AssetVersion.deleted_at.is_(None),
            AssetVersion.processing_status == ProcessingStatus.ready,
        )
        .order_by(AssetVersion.version_number.desc())
        .first()
    )
    prefix = row.s3_key_processed if row else None
    if not prefix or not prefix.endswith("/pages/"):
        raise HTTPException(status_code=409, detail="That script has not finished processing")
    try:
        body = _get_probe_client().get_object(Bucket=settings.s3_bucket, Key=f"{prefix}text.json")["Body"].read()
        pages = json.loads(body)
    except Exception:
        raise HTTPException(status_code=409, detail="Could not read that script's text")
    return [p if isinstance(p, str) else "" for p in pages]


def script_blocks(db: Session, asset: Asset, ids: list, kinds: dict | None = None) -> list[dict]:
    """Dialogue of several scripts in the project, in the order given, each
    block tagged with the script it came from (fork)."""
    from ..services.project_scripts import load_script

    blocks: list[dict] = []
    for sid in ids:
        name, pages = load_script(db, asset.project_id, sid, _script_pages, kinds)
        for b in parse_script(pages):
            blocks.append({**b, "script": name})
    return blocks


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/speakers")
def match_speakers(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: SpeakersRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Label each transcript line with the script character it best matches."""
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, current_user, ProjectRole.editor)
    transcript = _ready_transcript(db, version)

    ids = body.ids()
    if not ids:
        raise HTTPException(status_code=422, detail="Pick a script")
    kinds: dict = {}
    blocks = script_blocks(db, asset, ids, kinds)
    if not blocks:
        raise HTTPException(
            status_code=422,
            detail="No dialogue found in those PDFs. Character names need to be in capitals "
                   "above their lines, or written as NAME: line.",
        )
    transcript.segments = label_segments(transcript.segments or [], blocks)
    # script_asset_id points at assets only; a screenplay is in the list.
    transcript.script_asset_id = next((i for i in ids if kinds.get(str(i)) == "pdf"), None)
    transcript.script_asset_ids = [str(x) for x in ids]
    db.commit()
    return _body(transcript)


MAX_LINE_CHARS = 2000


class SegmentUpdate(BaseModel):
    """Fields to change on one line; only the fields sent are changed."""
    speaker: str | None = Field(default=None, max_length=80)
    text: str | None = Field(default=None, max_length=MAX_LINE_CHARS)
    # The number of lines the client was looking at. A mismatch means someone
    # else deleted lines meanwhile, so the index may name another line.
    expect_count: int | None = None


class SegmentsBulk(BaseModel):
    indexes: list[int] = Field(min_length=1, max_length=20000)
    expect_count: int | None = None


class SegmentsBulkSpeaker(SegmentsBulk):
    speaker: str | None = Field(default=None, max_length=80)


def _editable(db: Session, asset_id: uuid.UUID, version_id: uuid.UUID, user: User, expect_count):
    asset, version = _asset_and_version(db, asset_id, version_id)
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    transcript = _ready_transcript(db, version)
    segments = [dict(s) for s in (transcript.segments or [])]
    if expect_count is not None and expect_count != len(segments):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This transcript changed since you loaded it. Reload and try again.",
        )
    return transcript, segments


def _apply_speaker(seg: dict, name: str | None) -> None:
    """Set or clear by hand. `speaker_manual` keeps it through a re-match."""
    name = (name or "").strip()
    if name:
        seg["speaker"] = name
        seg["speaker_confidence"] = 1.0  # set by a person: certain
    else:
        seg.pop("speaker", None)
        seg.pop("speaker_confidence", None)
    seg["speaker_manual"] = True


def _save(db: Session, transcript: Transcript, segments: list[dict]) -> dict:
    transcript.segments = segments  # a new list, so SQLAlchemy sees the change
    transcript.text = " ".join(s.get("text", "") for s in segments)
    db.commit()
    return _body(transcript)


@router.patch("/assets/{asset_id}/versions/{version_id}/transcript/segments/{index}")
def update_segment(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    index: int,
    body: SegmentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Correct one line's words and/or speaker. Sent fields only."""
    transcript, segments = _editable(db, asset_id, version_id, current_user, body.expect_count)
    if not 0 <= index < len(segments):
        raise HTTPException(status_code=404, detail="No such line")
    sent = body.model_fields_set
    if "text" in sent:
        text = " ".join((body.text or "").split())
        if not text:
            raise HTTPException(status_code=400, detail="A line cannot be empty; delete it instead")
        if text != segments[index].get("text"):
            segments[index]["text"] = text
            segments[index]["edited"] = True
    if "speaker" in sent:
        _apply_speaker(segments[index], body.speaker)
    return _save(db, transcript, segments)


def _checked_indexes(indexes: list[int], count: int) -> set[int]:
    chosen = set(indexes)
    if any(i < 0 or i >= count for i in chosen):
        raise HTTPException(status_code=404, detail="No such line")
    return chosen


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/segments/delete")
def delete_segments(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: SegmentsBulk,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Remove lines (one or many). Transcribing again brings them back."""
    transcript, segments = _editable(db, asset_id, version_id, current_user, body.expect_count)
    chosen = _checked_indexes(body.indexes, len(segments))
    return _save(db, transcript, [s for i, s in enumerate(segments) if i not in chosen])


@router.post("/assets/{asset_id}/versions/{version_id}/transcript/segments/speaker")
def set_segments_speaker(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    body: SegmentsBulkSpeaker,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Give many lines the same speaker, or clear it (speaker null)."""
    transcript, segments = _editable(db, asset_id, version_id, current_user, body.expect_count)
    for i in _checked_indexes(body.indexes, len(segments)):
        _apply_speaker(segments[i], body.speaker)
    return _save(db, transcript, segments)


@router.get("/assets/{asset_id}/versions/{version_id}/captions")
def export_captions(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    format: str = Query("srt", pattern="^(srt|vtt)$"),
    speakers: bool = Query(False, description="Prefix each line with its speaker"),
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
    if speakers:
        segments = [
            {**s, "text": f"{s['speaker']}: {s['text']}"} if s.get("speaker") else s
            for s in segments
        ]
    body = to_srt(segments) if format == "srt" else to_vtt(segments)
    media_type = "application/x-subrip" if format == "srt" else "text/vtt"
    filename = f"{asset.name} v{version.version_number}.{format}"
    return Response(
        content=body,
        media_type=f"{media_type}; charset=utf-8",
        headers={"Content-Disposition": build_content_disposition(filename)},
    )
