"""Who has watched what: one row per person per asset version.

"Seen by" in a file's details. Members are keyed by their user id; people on a
share link by the email they gave when commenting, or else by a random id their
browser keeps (shown as "Someone with the link"). `furthest_seconds` is the
furthest point they reached, so "watched 80%" means they got that far, not
that they sat through 80% of the running time.

Keyed by version only, like transcripts: the fork's stack/unstack moves
versions between assets, and who watched a cut goes wherever the cut goes.
`version_id` cascades on delete, so the retention purge's bulk DELETE of a
version takes its views with it.
"""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class AssetView(Base):
    __tablename__ = "asset_views"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    # "u:<user id>", "g:<email>" or "a:<browser id>": one row per person per version.
    viewer_key: Mapped[str] = mapped_column(String(320), nullable=False)
    user_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    viewer_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    viewer_email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    via_share: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    furthest_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default="0")
    duration_seconds: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    sessions: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (UniqueConstraint("version_id", "viewer_key", name="uq_asset_views_version_viewer"),)


class AssetViewSession(Base):
    """One sitting (fork): when someone started watching a version, what they
    played and for how long, where they jumped, on what device. Reports from
    the player every few seconds extend the latest sitting; a gap of half an
    hour starts the next. Goes with its AssetView."""
    __tablename__ = "asset_view_sessions"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    view_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_views.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    start_position: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default="0")
    last_position: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default="0")
    #: Seconds of the video actually played in this sitting.
    played_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default="0")
    #: What was played: [[from, to], ...] seconds, merged.
    ranges: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    seeks: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    reports: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    device: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
