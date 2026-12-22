"""Editorial data read from an Avid AAF (fork): music cues and VFX shots.

`EditImport` keeps what the last AAF said about one video (its reel breaks,
tracks, every music use and every VFX label), so choosing other tracks
rebuilds the cue sheet without uploading the file again. `MusicCue` rows are
the cue sheet itself. `MusicSource` holds what someone typed about a piece of
music (title, composer, publisher…) once per project, so every use of it, in
this cut and the next, shows the same details.
"""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import Float, Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

try:
    from ..database import Base
except ImportError:
    from database import Base


#: `deferred` below: the columns that hold a whole cut's clips, a megabyte or
#: more a row, are read when something looks at them, not with every row
#: (fork). Finding a stack's newest AAF read every cut's in full.
class EditImport(Base):
    __tablename__ = "edit_imports"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, unique=True,
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    file_name: Mapped[str] = mapped_column(String(500), nullable=False)
    sequence_name: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    fps: Mapped[int] = mapped_column(Integer, nullable=False, default=24)
    #: The sequence's first frame as a frame count (01:00:00:00 at 24 fps is 86400).
    start_frame: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: [{"reel": 2, "frame": 108259}], from locators named R1, R2…
    reels: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    #: [{"name": "MX 01", "kind": "sound", "muted": false, "clips": 12, "music": true, "vfx": false}]
    tracks: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    #: [{"track": "MX 01", "source": "…", "in": 86400, "out": 87600}]
    uses: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list)
    #: Picture clips with their sources (master clip, tape, source TC), for
    #: VFX pulls. Empty when the AAF had no picture tracks exported.
    picture: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list, server_default="[]")
    #: Opticals (fork, services/aaf_import EditData.opticals).
    opticals: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list, server_default="[]")
    #: The AAF file itself, kept on the server (fork): for a turnover export
    #: that reuses its clips and effects. None for imports before it was kept.
    aaf_key: Mapped[Optional[str]] = mapped_column(String(1000), nullable=True)
    #: [{"track": "VFX ID", "text": "DDD_001_010", "in": …, "out": …}]
    shots: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list)
    #: VFX labels hidden one by one in this cut (fork), by where they start
    #: (record in, frames); other places the same shot is cut in stay.
    hidden_shots: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    #: Frames the picture runs late (+) or early (-) against the AAF (fork):
    #: measured by finding the cuts in the picture, or set by hand. None:
    #: not checked yet.
    frame_offset: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class EditImportSnapshot(Base):
    """Every AAF import as it was (fork), so the trackers can show older cuts
    and what changed since the one before. The track choices follow the last
    ones made for that import. `version_id` is the version that was current
    when it was imported, for stills and playback of that cut."""
    __tablename__ = "edit_import_snapshots"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    version_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("asset_versions.id", ondelete="SET NULL"), nullable=True,
    )
    file_name: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    sequence_name: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    fps: Mapped[int] = mapped_column(Integer, nullable=False, default=24)
    start_frame: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reels: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    tracks: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    uses: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list)
    shots: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list)
    #: The picture clips, as edit_imports.picture: for the picture change list.
    picture: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list, server_default="[]")
    #: Opticals, as edit_imports.opticals (fork).
    opticals: Mapped[list] = mapped_column(JSONB, deferred=True, nullable=False, default=list, server_default="[]")
    #: The AAF file itself, as edit_imports.aaf_key (fork).
    aaf_key: Mapped[Optional[str]] = mapped_column(String(1000), nullable=True)
    #: Frames this cut's picture runs late against its AAF (fork): each cut
    #: keeps its own, so an older one still lines up when looked at again.
    frame_offset: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
    #: When its AAF was last imported (fork); created_at keeps its place.
    imported_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    #: Its place in the cut history when put in order by hand (fork): the
    #: list goes by this, else by created_at.
    sort_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    #: What this cut is compared with (fork): another cut's snapshot id, or
    #: "none"; empty means the version below it in its stack, if any. A plain
    #: id, not a foreign key: a cut deleted later just stops being compared.
    compare_to: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    #: Uses paired by hand with their old selves (fork), per cut compared
    #: with: {other cut's id: {"name@record in": old "name@record in" or "new"}}.
    use_pairs: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    #: The picture edit from another cut to this one, worked out once (fork):
    #: {other cut's id: {"stamp": both cuts' import times, "sync": [[new in,
    #: new out, old frame at new in]] or null}}.
    picture_edits: Mapped[dict] = mapped_column(JSONB, deferred=True, nullable=False, default=dict, server_default="{}")


class MusicSource(Base):
    __tablename__ = "music_sources"
    __table_args__ = (UniqueConstraint("project_id", "source_name", name="uq_music_sources_project_source"),)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: The name the AAF gives the music (the clip's source), the key.
    source_name: Mapped[str] = mapped_column(String(500), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    composer: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    publisher: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    pro: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    license_status: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: Left off the cue sheet (a temp track, a sound effect on a music
    #: track…), in every cut of the project, until shown again.
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: The music itself (fork): {"temp": file, "master": file, "history":
    #: [file, ...]}, a file being {"slot", "name", "key" (on the server) or
    #: "url" (a link), "size", "type", "at", "by"}. Every use of this music,
    #: in every cut, shares them.
    files: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class MusicCue(Base):
    __tablename__ = "music_cues"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    cue_number: Mapped[str] = mapped_column(String(20), nullable=False)
    reel: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    source_name: Mapped[str] = mapped_column(String(500), nullable=False)
    record_in: Mapped[int] = mapped_column(Integer, nullable=False)
    record_out: Mapped[int] = mapped_column(Integer, nullable=False)
    #: BI (background instrumental), BV, VI, VV, MT, ET… free text.
    usage: Mapped[str] = mapped_column(String(50), nullable=False, default="")
    #: What's happening on screen while it plays (fork), for the cue sheet's
    #: scene description: typed, or filled from the cut's continuity.
    scene: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    #: Where its thumbnail is taken, seconds into the cut (fork); None: a
    #: second into the cue.
    thumb_t: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: The AAF gave no real music name (a mixdown or a sub-sequence).
    needs_review: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    #: Taken off the sheet by hand (fork). Kept, so it can be put back, and
    #: carried to the same use in the next import; gets no cue number.
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Fades at its start and end from the AAF's dissolves, frames (fork).
    fade_in: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    fade_out: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class VfxShotInfo(Base):
    """What is known about one VFX shot (fork), by its ID (the SubCap's text),
    once per project: so every place it's cut in, and every later cut, shows
    the same status, vendor and notes. Where the shot is comes from the AAF."""
    __tablename__ = "vfx_shot_info"
    __table_args__ = (UniqueConstraint("project_id", "shot_id", name="uq_vfx_shot_info_project_shot"),)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    shot_id: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(50), nullable=False, default="")
    vendor: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    #: YYYY-MM-DD, or empty.
    due_date: Mapped[str] = mapped_column(String(10), nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: Left off the tracker and its exports (a stray label, an omitted shot).
    hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: Handle frames each side for this shot; None: the project's default.
    handles: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    #: Values of the project's own columns, by column key.
    extra: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class VfxSettings(Base):
    """A project's own VFX tracker columns (fork): [{"key", "label"}]."""
    __tablename__ = "vfx_settings"
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True,
    )
    columns: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    #: Handle frames each side of every shot, unless a shot says otherwise.
    handles: Mapped[int] = mapped_column(Integer, nullable=False, default=8, server_default="8")
    #: The cut the project's trackers open (fork), set by hand. None: the cut
    #: with the newest version (a stack's top). A plain id: a deleted cut
    #: just falls back.
    current_cut_asset_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)


class VfxVersion(Base):
    """A comp delivered for a VFX shot (fork): a video in the project's
    "VFX deliveries" folder, matched to its shot by its name (or by hand),
    with its version number and where its review stands."""
    __tablename__ = "vfx_versions"
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True,
    )
    #: The delivered video, an asset of the project.
    media_asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, unique=True,
    )
    #: The shot's ID as in the tracker; empty: not matched yet.
    shot_id: Mapped[str] = mapped_column(String(200), nullable=False, default="", index=True)
    version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    #: review | notes | approved | final
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="review")
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    #: From the file's own header, once read: its frame count (None: it
    #: doesn't state one, so the length is estimated) and start timecode.
    frame_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    start_tc: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    probed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    #: Frames before the shot's first, set by hand when it can't be told.
    head_frames: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
