"""ADR list (fork): the lines to re-record for a cut, each with its stretch
of the cut (marked on the picture), who says it, and where it stands."""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class AdrLine(Base):
    __tablename__ = "adr_lines"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: The cut (video) the line was marked on.
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: "ADR 012"; numbered on creation, editable.
    number: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    #: Seconds into the cut's video (its own timecode is added for display).
    t_in: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    t_out: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    character: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    actor: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    #: The line as it should be said (or the walla to get).
    line: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: technical / performance / added / changed / walla / other
    reason: Mapped[str] = mapped_column(String(20), nullable=False, default="")
    scene: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    #: to_record / scheduled / recorded / approved / omit
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="to_record")
    #: high / normal / low
    priority: Mapped[str] = mapped_column(String(10), nullable=False, default="normal")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: The clip and source frame under its In and Out, from the cut's AAF:
    #: how it's found again after a recut (services/adr_follow.py).
    anchor: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    #: Set when a recut couldn't place it ("Not found in the new cut").
    check: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    #: The thumbnail's time when one was picked.
    thumb_t: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
