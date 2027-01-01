"""Speech-to-text: hand versions to the Whisper worker and store what comes back.

The Whisper worker (workers/transcriber) runs outside this stack, on the Mac
Studio, so it can use Apple's GPU. It is deliberately given nothing but a
presigned download link and a model name, never database or storage
credentials, and it answers by returning a plain dict:

    {"language": "en", "model": "...", "segments": [{"start": 0.0, "end": 2.5, "text": "..."}]}
    {"error": "what went wrong"}

The NAS side sends the job by name with a `link` callback, `save_transcript`,
pinned to the `transcoding` queue, so the worker's own Celery app needs no
knowledge of this one: after its task returns, it publishes the callback with
the result as the first argument and the NAS worker writes the row.

Versions are picked up by a sweep (`dispatch_pending_transcriptions`, every two
minutes on the maintenance worker) rather than at the end of `process_asset`,
because the Mac's transcode worker may run a different build of that task. The
sweep also marks a job failed once it has gone unanswered past
TRANSCRIPTION_TIMEOUT_MINUTES, so a worker that was off or crashed leaves a
"Transcribe" button behind rather than a spinner forever.
"""
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy.exc import IntegrityError

from .celery_app import celery_app
from ..config import settings
from ..database import SessionLocal
from ..models.asset import Asset, AssetType, AssetVersion, MediaFile, ProcessingStatus
from ..models.transcript import Transcript, TranscriptStatus

logger = logging.getLogger(__name__)

REMOTE_TASK = "freeframe.transcribe_audio"
TRANSCRIBABLE_TYPES = (AssetType.video, AssetType.audio)
# Only versions this recent are picked up automatically; older ones wait for
# someone to press Transcribe, so turning the feature on does not queue the
# whole library at once.
AUTO_WINDOW = timedelta(days=1)
SWEEP_BATCH = 20
# S3 (SigV4) refuses a presigned URL valid for more than seven days.
MAX_LINK_SECONDS = 7 * 24 * 3600
MAX_SEGMENTS = 20000
MAX_ERROR_CHARS = 2000


_DEFAULT = object()


def resolve_language(language) -> str | None:
    """The code to send the worker: None means let Whisper detect it.

    `language` is what a person picked ("auto", "en", ...), or _DEFAULT for an
    automatic job, which uses WHISPER_LANGUAGE.
    """
    if language is _DEFAULT:
        language = settings.whisper_language
    code = (language or "").strip().lower()
    if code in ("", "auto"):
        return None
    if not re.fullmatch(r"[a-z]{2,3}", code):
        raise ValueError(f"Not a language code: {language!r}")
    return code


class NotTranscribable(Exception):
    """The version has nothing a transcription could be made from."""


def audio_source_key(asset: Asset, media_file: MediaFile | None) -> str | None:
    """The object the worker should read audio from.

    The single-file rendition (MP4/MP3) when there is one: much smaller than a
    camera master and always a format FFmpeg reads. The master otherwise.
    """
    if asset.asset_type not in TRANSCRIBABLE_TYPES or media_file is None:
        return None
    return media_file.s3_key_download or media_file.s3_key_raw


def _link_seconds() -> int:
    return max(600, min(settings.transcription_timeout_minutes * 60, MAX_LINK_SECONDS))


def dispatch_transcription(db, version: AssetVersion, requested_by=None, language=_DEFAULT) -> Transcript:
    """Queue (or re-queue) a transcription of one version. Commits.

    Raises NotTranscribable for an image, a version that is not ready, or one
    with no media file, and ValueError for a malformed language code.
    """
    language_code = resolve_language(language)
    from ..services.s3_service import generate_presigned_get_url

    asset = db.query(Asset).filter(Asset.id == version.asset_id).first()
    media_file = db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
    if asset is None or version.processing_status != ProcessingStatus.ready:
        raise NotTranscribable("Only a version that has finished processing can be transcribed")
    key = audio_source_key(asset, media_file)
    if key is None:
        raise NotTranscribable("Only video and audio can be transcribed")

    transcript = db.query(Transcript).filter(Transcript.version_id == version.id).first()
    if transcript is None:
        transcript = Transcript(version_id=version.id)
        db.add(transcript)
    transcript.status = TranscriptStatus.queued
    transcript.error = None
    transcript.requested_by = requested_by
    # A re-run starts from nothing; the old lines would mix with the new.
    transcript.segments = []
    transcript.text = None
    transcript.progress = 0.0
    # Bumped by hand as well as by onupdate, so the sweep's timeout counts
    # from this request even when nothing else on the row changed.
    transcript.updated_at = datetime.now(timezone.utc)
    try:
        db.commit()
    except IntegrityError:
        # Another request created the row first; take that one.
        db.rollback()
        transcript = db.query(Transcript).filter(Transcript.version_id == version.id).first()
        transcript.status = TranscriptStatus.queued
        transcript.error = None
        transcript.segments = []
        transcript.text = None
        transcript.progress = 0.0
        transcript.updated_at = datetime.now(timezone.utc)
        db.commit()

    audio_url = generate_presigned_get_url(key, expires_in=_link_seconds())
    callback = save_transcript.s(str(version.id)).set(queue="transcoding")
    try:
        celery_app.send_task(
            REMOTE_TASK,
            kwargs={
                "audio_url": audio_url,
                "model": settings.whisper_model,
                "language": language_code,
                # Ask for lines window by window (append_transcript_segments).
                "progress": {"version_id": str(version.id), "queue": "transcoding"},
            },
            queue=settings.transcription_queue,
            link=callback,
        )
    except Exception as exc:  # noqa: BLE001 - broker down: say so on the row
        logger.warning("Could not queue transcription for %s: %s", version.id, exc)
        transcript.status = TranscriptStatus.failed
        transcript.error = "Could not reach the job queue"
        db.commit()
    return transcript


def _norm(text: str) -> str:
    return " ".join("".join(c for c in text.lower() if c.isalnum() or c.isspace()).split())


def _clean_segments(raw) -> list[dict]:
    """Well-formed lines only, without Whisper's repeat loops (a line identical
    to the one before it, or said a third time within 30 seconds)."""
    segments = []
    for seg in (raw or [])[:MAX_SEGMENTS]:
        try:
            start = round(float(seg["start"]), 3)
            end = round(float(seg["end"]), 3)
        except (KeyError, TypeError, ValueError):
            continue
        text = str(seg.get("text") or "").strip()
        if not text or end < start or start < 0:
            continue
        n = _norm(text)
        if segments and _norm(segments[-1]["text"]) == n:
            continue
        repeats = 0
        for s in reversed(segments):  # only the last 30 seconds matter
            if start - s["start"] > 30:
                break
            if _norm(s["text"]) == n:
                repeats += 1
        if repeats >= 2:
            continue
        segments.append({"start": start, "end": end, "text": text})
    return segments


@celery_app.task(name="save_transcript")
def save_transcript(result, version_id: str):
    """The Whisper worker's answer for one version."""
    db = SessionLocal()
    try:
        transcript = db.query(Transcript).filter(Transcript.version_id == uuid.UUID(version_id)).first()
        if transcript is None:
            return  # the version was purged while the job ran
        result = result if isinstance(result, dict) else {"error": "The worker returned nothing usable"}

        transcript.progress = None
        if result.get("error"):
            transcript.status = TranscriptStatus.failed
            transcript.error = str(result["error"])[:MAX_ERROR_CHARS]
        else:
            segments = _clean_segments(result.get("segments"))
            # People's work on the last transcript of this cut carries over (fork).
            segments = _carry_over(db, transcript, segments)
            transcript.segments = segments
            transcript.text = " ".join(s["text"] for s in segments)
            transcript.language = (str(result.get("language") or "")[:16]) or None
            transcript.model = (str(result.get("model") or "")[:255]) or None
            transcript.status = TranscriptStatus.ready
            transcript.error = None
        db.commit()

        version = db.query(AssetVersion).filter(AssetVersion.id == transcript.version_id).first()
        asset = version and db.query(Asset).filter(Asset.id == version.asset_id).first()
        if asset is not None:
            from .transcode_tasks import _publish_event
            _publish_event(str(asset.project_id), "transcript_updated", {
                "asset_id": str(asset.id),
                "version_id": version_id,
                "status": transcript.status.value,
            })
    finally:
        db.close()


@celery_app.task(name="append_transcript_segments")
def append_transcript_segments(version_id: str, segments, progress=None):
    """Lines the worker finished so far, sent while the job is still running.

    Only a transcript still waiting takes them: once the final answer has been
    saved (or the job was re-requested, which empties the lines), a late batch
    is dropped rather than mixed in. Lines that start before the last stored
    line ends are duplicates of what is there and are skipped.
    """
    db = SessionLocal()
    try:
        transcript = db.query(Transcript).filter(Transcript.version_id == uuid.UUID(version_id)).first()
        if transcript is None or transcript.status != TranscriptStatus.queued:
            return
        existing = list(transcript.segments or [])
        last_end = existing[-1]["end"] if existing else -1.0
        fresh = [s for s in _clean_segments(segments) if s["start"] >= last_end - 0.25]
        if len(existing) + len(fresh) > MAX_SEGMENTS:
            fresh = fresh[: max(0, MAX_SEGMENTS - len(existing))]
        transcript.segments = existing + fresh
        transcript.text = " ".join(s["text"] for s in transcript.segments)
        try:
            transcript.progress = max(0.0, min(1.0, float(progress)))
        except (TypeError, ValueError):
            pass
        # Fresh lines are a sign of life: the timeout counts from the last one.
        transcript.updated_at = datetime.now(timezone.utc)
        db.commit()
    finally:
        db.close()


@celery_app.task(name="dispatch_pending_transcriptions")
def dispatch_pending_transcriptions():
    """Time out unanswered jobs, then queue new versions that have none."""
    if not settings.transcription_enabled:
        return {"enabled": False}
    db = SessionLocal()
    try:
        now = datetime.now(timezone.utc)
        cutoff = now - timedelta(minutes=max(1, settings.transcription_timeout_minutes))
        timed_out = (
            db.query(Transcript)
            .filter(Transcript.status == TranscriptStatus.queued, Transcript.updated_at < cutoff)
            .all()
        )
        for t in timed_out:
            t.status = TranscriptStatus.failed
            t.error = "The transcription worker did not answer in time. Is it running?"
        if timed_out:
            db.commit()

        queued = 0
        if settings.transcription_auto:
            candidates = (
                db.query(AssetVersion)
                .join(Asset, Asset.id == AssetVersion.asset_id)
                .outerjoin(Transcript, Transcript.version_id == AssetVersion.id)
                .filter(
                    Transcript.id.is_(None),
                    AssetVersion.processing_status == ProcessingStatus.ready,
                    AssetVersion.deleted_at.is_(None),
                    AssetVersion.created_at >= now - AUTO_WINDOW,
                    Asset.deleted_at.is_(None),
                    Asset.asset_type.in_(TRANSCRIBABLE_TYPES),
                )
                .order_by(AssetVersion.created_at.asc())
                .limit(SWEEP_BATCH)
                .all()
            )
            for version in candidates:
                try:
                    dispatch_transcription(db, version)
                    queued += 1
                except NotTranscribable:
                    continue
        return {"enabled": True, "timed_out": len(timed_out), "queued": queued}
    finally:
        db.close()



def _carry_over(db, transcript: Transcript, segments: list) -> list:
    """Hand-set speakers, corrected words, deleted lines and removed speakers
    from before: this transcript's own (re-transcribed) or, for a new
    version of the cut, the latest transcript of an earlier version. Then
    match speakers against the same scripts. Unless asked to start fresh."""
    from ..services import transcript_memory as tm

    if not isinstance(transcript.memory, dict):
        return segments  # a row not loaded from the database (no memory column yet)
    try:
        memory = transcript.memory
        if memory.get("fresh"):
            transcript.memory = {}
            return segments
        positions = memory.get("script_positions") or {}
        own = transcript.script_asset_ids
        script_ids = list(own) if isinstance(own, list) else []
        # Its own session: the job's session is left exactly as it was.
        side = SessionLocal()
        try:
            if not (positions or memory.get("carry") or memory.get("removed") or memory.get("excluded")):
                version = side.query(AssetVersion).filter(AssetVersion.id == transcript.version_id).first()
                if version is not None:
                    prev = (
                        side.query(Transcript).join(AssetVersion, AssetVersion.id == Transcript.version_id)
                        .filter(AssetVersion.asset_id == version.asset_id, Transcript.version_id != transcript.version_id,
                                Transcript.status == TranscriptStatus.ready)
                        .order_by(Transcript.updated_at.desc()).first()
                    )
                    if isinstance(prev, Transcript):
                        memory = prev.memory if isinstance(prev.memory, dict) else {}
                        if not memory.get("carry"):
                            memory = tm.remember(memory, list(prev.segments or []))
                        script_ids = script_ids or list(prev.script_asset_ids or [])
            out, counts = tm.carry_over(segments, memory)
            if script_ids:
                out = _label(side, transcript, out, script_ids, memory)
        finally:
            side.close()
        if not any(counts.values()) and not memory and not script_ids:
            return segments
        if script_ids:
            transcript.script_asset_ids = [str(x) for x in script_ids]
        kept = {k: v for k, v in memory.items() if k in ("removed", "excluded")}
        if positions:
            kept["script_positions"] = tm.remap_positions(positions, out)
        transcript.memory = {**tm.remember(kept, out), "carried": counts if any(counts.values()) else None}
        return out
    except Exception:  # noqa: BLE001 - a plain transcript is better than none
        logger.exception("Carrying transcript work over failed")
        return segments


def _label(db, transcript: Transcript, segments: list, script_ids: list, memory: dict) -> list:
    """Speakers from the scripts this cut was matched with before."""
    from ..models.asset import Asset as _Asset
    from ..routers.transcripts import script_blocks
    from ..services.script_match import label_segments

    try:
        version = db.query(AssetVersion).filter(AssetVersion.id == transcript.version_id).first()
        asset = version and db.query(_Asset).filter(_Asset.id == version.asset_id).first()
        if asset is None:
            return segments
        blocks = script_blocks(db, asset, [uuid.UUID(str(x)) for x in script_ids], {})
        excluded = {n.lower() for n in (memory.get("excluded") or [])}
        blocks = [b for b in blocks if str(b.get("character", "")).lower() not in excluded]
        return label_segments(segments, blocks) if blocks else segments
    except Exception:  # noqa: BLE001
        return segments
