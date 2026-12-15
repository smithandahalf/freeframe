"""The sound effects library (fork): an index of the sound files in a folder
on the server (SFX_LIBRARY_PATH, a NAS share mounted read-only), searchable by
what the files say about themselves. The files are never copied or changed.

Each top-level folder under the library is a "library" (e.g. "Boom Library",
"Sound Ideas 6000"). A file's description comes from its own metadata (a
BWF description, iXML, RIFF INFO, tags) and its UCS-style name.
"""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import BigInteger, Boolean, Computed, DateTime, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base

SEARCH_EXPR = (
    "to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(description,'') || ' ' || coalesce(category,'') || ' ' "
    "|| coalesce(subcategory,'') || ' ' || coalesce(keywords,'') || ' ' || coalesce(library,'') || ' ' || coalesce(folder,''))"
)


class SfxFile(Base):
    __tablename__ = "sfx_files"
    __table_args__ = (
        UniqueConstraint("rel_path", name="uq_sfx_files_rel_path"),
        Index("ix_sfx_files_search", "search", postgresql_using="gin"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    #: Path under the library folder, "/"-separated.
    rel_path: Mapped[str] = mapped_column(String(2000), nullable=False)
    library: Mapped[str] = mapped_column(String(300), nullable=False, default="", index=True)
    #: The folders between the library and the file.
    folder: Mapped[str] = mapped_column(String(1500), nullable=False, default="")
    name: Mapped[str] = mapped_column(String(500), nullable=False)
    ext: Mapped[str] = mapped_column(String(10), nullable=False, default="")
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    mtime: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    duration: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    sample_rate: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    channels: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    bits: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(String(100), nullable=False, default="", index=True)
    subcategory: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    keywords: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: Waveform peaks (0..1), made the first time it's previewed.
    peaks: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)
    #: "claude" when the description and keywords were written by Claude
    #: (from the file's name and folders) rather than read from the file.
    tagged_by: Mapped[str] = mapped_column(String(20), nullable=False, default="", server_default="")
    search = mapped_column(TSVECTOR, Computed(SEARCH_EXPR, persisted=True))
    indexed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SfxFavorite(Base):
    __tablename__ = "sfx_favorites"
    __table_args__ = (UniqueConstraint("user_id", "file_id", name="uq_sfx_favorites_user_file"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("sfx_files.id", ondelete="CASCADE"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SfxCollection(Base):
    """A named set of sounds (fork): a playlist for a scene or a reel. Yours,
    or shared with everyone who uses the library."""
    __tablename__ = "sfx_collections"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    shared: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SfxCollectionItem(Base):
    __tablename__ = "sfx_collection_items"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    collection_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sfx_collections.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("sfx_files.id", ondelete="CASCADE"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
