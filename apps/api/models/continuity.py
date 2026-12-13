"""Continuity (fork): a cut's scene-by-scene list, built from its scripts
and transcript (services/continuity.py), with what people typed kept
apart so a rebuild for the next cut keeps it."""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class ContinuityDoc(Base):
    __tablename__ = "continuity_docs"
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), primary_key=True,
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    version_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="SET NULL"), nullable=True,
    )
    #: Built rows (services/continuity.build), plus "summary" from Claude.
    rows: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    #: By scene key: {"summary", "story_day", "notes", "status"} typed by people.
    edits: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    #: The scripts it was built from, in order: [{"id", "name"}].
    scripts: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    built_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ContinuityVersion(Base):
    """An earlier continuity of the cut, kept when it was rebuilt for a new
    version of the video."""
    __tablename__ = "continuity_versions"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False,
    )
    version_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="SET NULL"), nullable=True,
    )
    version_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    rows: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    edits: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    scripts: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    built_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
