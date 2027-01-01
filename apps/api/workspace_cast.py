"""Editor-only character decisions, kept in a dedicated preview volume."""
import base64
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from threading import BoundedSemaphore
from typing import Literal
from uuid import UUID

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.project import ProjectRole
from apps.api.models.user import User
from apps.api.services.crypto_service import decrypt_password, encrypt_password
from apps.api.services.permissions import require_project_role


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Link(Strict):
    kind: Literal["voice", "face"]
    id: str = Field(pattern="^[0-9a-f]{32}$")
    name: str = Field(max_length=80)
    paused: bool = False


class Change(Link):
    expected: int = Field(ge=0)


class Decision(Strict):
    id: str = Field(pattern="^[FV][0-9]+$")
    action: Literal["reject", "mixed", "ignore", "later", "audit", "omit"]
    sample: tuple[float, float] | None = None
    name: str = Field(max_length=256)
    answer: str | None = Field(default=None, max_length=80)
    at: int = Field(ge=0)


class Snapshot(Strict):
    asset: UUID
    version: UUID
    analysis: str = Field(pattern="^[0-9a-f]{64}$")
    labels: dict[str, str]
    decisions: list[Decision] = Field(max_length=100000)
    # Group ID -> time ranges. No crops, audio, script text or pairing keys.
    moments: dict[str, list[tuple[float, float]]]
    references: dict[str, str]
    expected: int = Field(ge=0)


class Request(Strict):
    project: UUID
    owner: UUID
    changes: list[Change] = Field(default_factory=list, max_length=20000)
    snapshot: Snapshot | None = None
    version: UUID | None = None


def connect():
    if os.getenv("FF_CAST_REQUIRE_EXISTING") == "1":
        # A cutover must never initialize a blank library on the wrong mount.
        uri = Path(os.environ["FF_CAST_DB"]).resolve().as_uri()
        return sqlite3.connect(uri + "?mode=rw", uri=True, timeout=10)
    db = sqlite3.connect(os.environ["FF_CAST_DB"], timeout=10)
    db.execute("CREATE TABLE IF NOT EXISTS library (project TEXT, item TEXT, rev INTEGER, payload TEXT, PRIMARY KEY(project,item))")
    return db


def verify_existing():
    if os.getenv("FF_CAST_REQUIRE_EXISTING") != "1":
        return
    try:
        with closing(connect()) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("BEGIN IMMEDIATE")
            db.rollback()
            db.execute("BEGIN")
            if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise ValueError
            count = 0
            for project, item, rev, payload in db.execute("SELECT project,item,rev,payload FROM library"):
                record = json.loads(decrypt_password(payload))
                if not project or not isinstance(rev, int) or rev < 1:
                    raise ValueError
                if item.startswith("cut:"):
                    if (item != f"cut:{record['version']}:{record['analysis']}"
                            or not isinstance(record['labels'], dict) or not isinstance(record['decisions'], list)):
                        raise ValueError
                elif record["kind"] not in ("face", "voice") or item != record["kind"] + record["id"]:
                    raise ValueError
                count += 1
            if not count:
                raise ValueError
            db.rollback()
    except Exception:
        raise RuntimeError("Cannot verify existing Character Lab library. Check the volume, backup and encryption settings.") from None


def health():
    if os.getenv("FF_CAST_DB"):
        with closing(connect()) as db:
            db.execute("SELECT 1 FROM library LIMIT 1")


def update(body: Request, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    if body.owner != user.id:
        raise HTTPException(403)
    require_project_role(db, body.project, user, ProjectRole.editor)
    project = str(body.project)
    updates = {}
    for link in body.changes:
        k = link.kind + link.id
        if k in updates:
            raise HTTPException(422)
        updates[k] = (link.expected, link.model_dump(exclude={"expected"}))
    snap = body.snapshot
    if snap:
        import math
        import re
        from apps.api.routers.transcripts import _asset_and_version
        asset, _ = _asset_and_version(db, snap.asset, snap.version)
        if asset.project_id != body.project:
            raise HTTPException(403)
        if (any(not re.fullmatch(r"[FV][0-9]+", k) for k in set(snap.labels) | set(snap.moments) | set(snap.references))
                or any((d.action == "omit") != (d.sample is not None)
                       or (d.sample and not (0 <= d.sample[0] <= d.sample[1] and math.isfinite(d.sample[1])))
                       for d in snap.decisions)
                or any(len(n) > 80 for n in snap.labels.values())
                or any(not re.fullmatch("[0-9a-f]{32}", r) for r in snap.references.values())
                or any(not (0 <= a <= b and math.isfinite(b)) for rows in snap.moments.values() for a,b in rows)):
            raise HTTPException(422)
        updates[f"cut:{snap.version}:{snap.analysis}"] = (snap.expected, snap.model_dump(mode="json", exclude={"expected"}, exclude_none=True))
    with closing(connect()) as store, store:
        store.execute("BEGIN IMMEDIATE" if updates else "BEGIN")
        generation = store.execute("SELECT COALESCE(MAX(rev),0) FROM library WHERE project=? AND item NOT LIKE 'cut:%'", (project,)).fetchone()[0]
        conflicts = []
        for key, (expected, data) in updates.items():
            old = store.execute("SELECT rev,payload FROM library WHERE project=? AND item=?", (project,key)).fetchone()
            if old and json.loads(decrypt_password(old[1])) == data:
                continue
            if expected != (old[0] if old else 0):
                conflicts.append(key)
                continue
            if key.startswith("cut:"):
                rev = expected + 1
            else:
                generation += 1
                rev = generation
            store.execute("INSERT OR REPLACE INTO library VALUES (?,?,?,?)",
                          (project,key,rev,encrypt_password(json.dumps(data,separators=(',',':')))))
        links, cuts = [], []
        for key, rev, value in store.execute("SELECT item,rev,payload FROM library WHERE project=? AND (item NOT LIKE 'cut:%' OR item LIKE ?)", (project, f"cut:{body.version}:%")):
            row = dict(json.loads(decrypt_password(value)), rev=rev)
            (cuts if key.startswith("cut:") else links).append(row)
        return dict(links=links, cuts=cuts, conflicts=conflicts, generation=generation)


class SourceRequest(Strict):
    project: UUID
    asset: UUID
    version: UUID


def source_rows(snapshot):
    """Return only source coordinates. Clip names and track metadata stay on the NAS."""
    import hashlib
    rows = []
    sounds = {t["name"] for t in snapshot.tracks if t.get("kind") == "sound"
              and not t.get("muted") and not t.get("music")}

    def add(kind, clip, identity, offset):
        token = hashlib.sha256(json.dumps([str(snapshot.project_id), kind, identity]).encode()).hexdigest()
        rows.append(dict(kind=kind, source=token, first=clip["in"], last=clip["out"], offset=offset))

    for clip in snapshot.picture:
        if (clip.get("src") is None or clip.get("src_fps") != snapshot.fps or
                clip.get("speed", 1) != 1 or clip.get("effects") or clip.get("over") or
                not (clip.get("file") or clip.get("tape"))):
            continue
        add("picture", clip, [clip.get(k) for k in ("file", "tape", "clip", "src_fps")],
            clip["src"] / snapshot.fps)
    for clip in snapshot.uses:
        if (clip.get("track") not in sounds or not clip.get("source") or
                clip.get("src_sec") is None or not clip.get("src_len") or
                clip.get("fade_in") or clip.get("fade_out")):
            continue
        add("sound", clip, [clip["source"], clip["src_len"], clip.get("src_tc")], clip["src_sec"])
    return rows


def sources(body: SourceRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    from apps.api.models.editorial import EditImportSnapshot
    from apps.api.routers.transcripts import _asset_and_version
    require_project_role(db, body.project, user, ProjectRole.editor)
    asset, version = _asset_and_version(db, body.asset, body.version)
    if asset.project_id != body.project:
        raise HTTPException(403)
    imports = db.query(EditImportSnapshot).filter(EditImportSnapshot.project_id == body.project,
        EditImportSnapshot.asset_id == body.asset, EditImportSnapshot.version_id == body.version).limit(2).all()
    result = {"name": asset.name, "number": version.version_number, "rows": []}
    if len(imports) != 1 or imports[0].frame_offset is None or not imports[0].fps:
        return result
    cut = imports[0]
    return dict(result, fps=cut.fps, start_frame=cut.start_frame, sync=cut.frame_offset, rows=source_rows(cut))


class FrameRequest(Strict):
    asset: UUID
    version: UUID
    target: float = Field(ge=0, le=604800)


_frame_slots = BoundedSemaphore(2)


def _still(source: str, target: float) -> bytes:
    from packages.transcoder.input_policy import upload_input_args

    # A seek directly to the middle of a frame returns the NEXT frame.
    # Keep the last presentation timestamp through the player's seek point.
    start = max(0, target - .2)
    filters = f"settb=AVTB,trim=end={target-start+.000001:.6f},scale=480:-2,reverse"
    return subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "1",
         "-ss", f"{start:.6f}", "-t", "0.4", *upload_input_args(), "-i", source,
         "-an", "-filter_threads", "1", "-vf", filters, "-frames:v", "1",
         "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "pipe:1"],
        capture_output=True, check=True, timeout=15,
    ).stdout


def frame(body: FrameRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    from apps.api.models.asset import AssetType
    from apps.api.routers.assets import _ready_media_file
    from apps.api.services.s3_service import generate_internal_presigned_get_url

    asset, media = _ready_media_file(db, body.asset, body.version, user)
    require_project_role(db, asset.project_id, user, ProjectRole.editor)
    if asset.asset_type != AssetType.video:
        raise HTTPException(400, "Video required")
    target = body.target
    if media.duration_seconds:
        target = min(target, max(0, float(media.duration_seconds) - .001))
    if not _frame_slots.acquire(timeout=6):
        raise HTTPException(503, "Preview busy")
    try:
        source = generate_internal_presigned_get_url(media.s3_key_download or media.s3_key_raw, expires_in=600)
        try:
            data = _still(source, target)
        except (OSError, subprocess.SubprocessError):
            raise HTTPException(502, "Preview unavailable") from None
        if not data:
            raise HTTPException(502, "Preview unavailable")
        return {"url": "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")}
    finally:
        _frame_slots.release()
