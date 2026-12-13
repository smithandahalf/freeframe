"""Speech-to-text transcripts, one per asset version.

Written by `tasks.transcription_tasks.save_transcript` with what the Whisper
worker (workers/transcriber, on the Mac Studio) sends back. Keyed by version
only, not asset: the fork's stack/unstack moves versions between assets, and a
version's words go wherever the version goes.

`version_id` cascades on delete, so the retention purge's bulk DELETE of a
version takes its transcript with it.
"""
import uuid
from datetime import datetime
from enum import Enum as PyEnum
from typing import Optional

from sqlalchemy import DateTime, Enum, Float, ForeignKey, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class TranscriptStatus(str, PyEnum):
    queued = "queued"
    ready = "ready"
    failed = "failed"


class Transcript(Base):
    __tablename__ = "transcripts"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="CASCADE"),
        nullable=False, unique=True, index=True,
    )
    status: Mapped[TranscriptStatus] = mapped_column(
        Enum(TranscriptStatus, name="transcriptstatus"), nullable=False, default=TranscriptStatus.queued,
    )
    # ISO 639-1 code Whisper detected (or was told), e.g. "en".
    language: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    model: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    # [{"start": seconds, "end": seconds, "text": "..."}], in order.
    segments: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)
    # The segments joined, for search.
    text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # The script (a document asset) speakers were matched against, if any.
    # Segments then carry "speaker" and "speaker_confidence".
    script_asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="SET NULL"), nullable=True,
    )
    # Every script matched against, in the order picked (fork): the first
    # script, then a reshoot or pickup script, say. script_asset_id is the
    # first of them, kept for older readers.
    script_asset_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    #: People's work, kept for the next transcript of this cut (fork):
    #: services/transcript_memory.py.
    memory: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # 0..1 while the worker sends lines back window by window; NULL otherwise.
    progress: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    requested_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(),
    )
