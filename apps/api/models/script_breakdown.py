"""A script's breakdown (fork): its scenes, with what people add to each
(a one-line summary, the story day, notes), before there's any footage.

The scenes themselves come from the script each time it's read, so they
follow the script as it's rewritten; only the additions are kept here, by
scene. When the film's cut continuity is built from the same script, the
additions carry into it."""
import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class ScriptBreakdown(Base):
    __tablename__ = "script_breakdowns"
    __table_args__ = (UniqueConstraint("project_id", "script_id", name="uq_script_breakdowns_project_script"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: A screenplay's id or a script PDF's asset id.
    script_id: Mapped[str] = mapped_column(String(64), nullable=False)
    #: {scene key: {"summary", "story_day", "notes"}}
    edits: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
