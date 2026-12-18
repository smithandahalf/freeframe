"""Tracker links (fork): one link to a project's VFX list, music cue sheet
and titles, in tabs, for people outside the project. Guests can ask to
edit with a name and the link's edit password; every edit, from the app or
a link, goes in the change log. See routers/tracker_links.py."""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


class TrackerLink(Base):
    __tablename__ = "tracker_links"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: The cut whose lists it shows; None: always the newest AAF import.
    asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=True,
    )
    token: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    include_vfx: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    include_music: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    include_titles: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: The cut's continuity (read only on the link).
    include_continuity: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: The ADR list (fork).
    include_adr: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: The picture change list and the cut list (fork); both play the cut.
    include_changes: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    include_cutlist: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: The cut's transcript, read only, with the cut to play (fork).
    include_transcript: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: Notes, licence status and the project's own columns, for everyone.
    #: (Editors always see them.)
    show_notes: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: Older cuts from the cut history can be opened.
    allow_history: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: Each VFX shot can be played: a short clip of it (with handles) is
    #: made on request; the cut itself is never sent.
    allow_previews: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: The music tab can play the cut at each cue (fork): the whole cut, for
    #: people who need to hear the music in place.
    allow_cut: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: The titles tab opens the title designer (fork): people try looks and
    #: send them to the team as a saved version; nothing they try is live.
    allow_design: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    view_password_hash: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    edit_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: The tabs people with edit access may change (fork): None, every tab
    #: that can be edited; else a list of "vfx", "music", "titles", "adr".
    edit_tabs: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)
    edit_password_hash: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TrackerCollaborator(Base):
    """Someone who joined a tracker link with their name."""
    __tablename__ = "tracker_collaborators"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    link_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tracker_links.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    #: sha256 of the session token their browser keeps.
    session_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    can_edit: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    revoked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    edits: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TrackerChange(Base):
    """One edit to a tracker: who, what, before and after."""
    __tablename__ = "tracker_changes"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: vfx, music or titles
    area: Mapped[str] = mapped_column(String(20), nullable=False)
    #: The shot ID, the music's source name, or "titles".
    target: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    field: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    old: Mapped[str] = mapped_column(Text, nullable=False, default="")
    new: Mapped[str] = mapped_column(Text, nullable=False, default="")
    user_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    collaborator_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tracker_collaborators.id", ondelete="SET NULL"), nullable=True,
    )
    #: Who, as shown (a member's name, or a guest's name and their link).
    who: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
