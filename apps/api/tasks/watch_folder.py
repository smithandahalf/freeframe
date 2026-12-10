"""Watch folder on the NAS (fork): drop a render in, it appears in FreeFrame.

Layout of the watched folder (mounted at WATCH_FOLDER_PATH):

    <Project name>/<folder>/<sub folder>/<file>

The first level names a FreeFrame project (matched without regard to case).
Anything below it names folders in that project, created when missing. A file
whose name matches an asset already in that folder, apart from a version
marker ("LP_WIP_v05.mov" and "LP_WIP_v06.mov" are both "LP_WIP"), becomes that
asset's next version; any other file becomes a new asset.

A file is only taken once it has stopped changing (same size and time for
WATCH_FOLDER_SETTLE_SECONDS), so an export still being written is left alone.
Once it is in, it moves to a "Done" folder beside it; if it cannot go in, to
"Failed" with a note saying why. Files in Done and Failed, hidden files and
files of types FreeFrame does not take are never picked up.

Runs as its own small service (docker-compose.watch.yml):
    python -m apps.api.tasks.watch_folder
"""
from __future__ import annotations

import logging
import mimetypes
import os
import re
import shutil
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

logger = logging.getLogger("watch_folder")

SKIP_DIRS = {"done", "failed"}
_VERSION = re.compile(r"(?:[\s._-]*(?:v|ver|version)[\s._-]?\d{1,4})$", re.IGNORECASE)

# Extensions mimetypes does not know, or knows by another name.
_EXTRA_TYPES = {
    ".mov": "video/quicktime",
    ".mxf": "application/mxf",
    ".m4v": "video/x-m4v",
    ".mkv": "video/x-matroska",
    ".wav": "audio/wav",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
    ".m4a": "audio/mp4",
    ".heic": "image/heic",
    ".psd": "image/vnd.adobe.photoshop",
}


def version_base(name: str) -> str:
    """"LP_WIP_v05.mov" -> "lp_wip": the name an asset keeps across versions."""
    stem = Path(name).stem if "." in name else name
    stem = _VERSION.sub("", stem.strip())
    return re.sub(r"\s+", " ", stem).strip(" ._-").lower()


def guess_mime(name: str) -> Optional[str]:
    ext = Path(name).suffix.lower()
    return _EXTRA_TYPES.get(ext) or mimetypes.guess_type(name)[0]


@dataclass
class Drop:
    path: Path
    project: str
    folders: list[str]

    @property
    def name(self) -> str:
        return self.path.name


def find_drops(root: Path) -> list[Drop]:
    """Every candidate file under root/<project>/..., skipping Done/Failed and
    hidden entries. Files directly in root have no project and are left."""
    out: list[Drop] = []
    if not root.is_dir():
        return out
    for project_dir in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith((".", "@", "#"))):
        for dirpath, dirnames, filenames in os.walk(project_dir):
            dirnames[:] = [
                d for d in dirnames
                if not d.startswith((".", "@", "#")) and d.lower() not in SKIP_DIRS
            ]
            rel = Path(dirpath).relative_to(project_dir)
            folders = [] if str(rel) == "." else list(rel.parts)
            for f in sorted(filenames):
                if f.startswith((".", "~")) or f.lower() in {"thumbs.db", "desktop.ini"}:
                    continue
                out.append(Drop(Path(dirpath) / f, project_dir.name, folders))
    return out


class Settler:
    """Remembers each file's size and time; a file is settled once both have
    held still for `settle` seconds."""

    def __init__(self, settle: float):
        self.settle = settle
        self.seen: dict[str, tuple[int, float, float]] = {}

    def settled(self, path: Path, now: Optional[float] = None) -> bool:
        now = time.time() if now is None else now
        try:
            st = path.stat()
        except OSError:
            self.seen.pop(str(path), None)
            return False
        key = str(path)
        sig = (st.st_size, st.st_mtime)
        prev = self.seen.get(key)
        if prev is None or (prev[0], prev[1]) != sig:
            self.seen[key] = (sig[0], sig[1], now)
            return False
        return st.st_size > 0 and now - prev[2] >= self.settle and now - st.st_mtime >= self.settle

    def forget(self, path: Path) -> None:
        self.seen.pop(str(path), None)


def _move_aside(drop: Drop, where: str, note: Optional[str] = None) -> None:
    dest_dir = drop.path.parent / where
    dest_dir.mkdir(exist_ok=True)
    dest = dest_dir / drop.name
    if dest.exists():
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        dest = dest_dir / f"{drop.path.stem} ({stamp}){drop.path.suffix}"
    shutil.move(str(drop.path), str(dest))
    if note:
        dest.with_name(dest.name + ".txt").write_text(note + "\n", encoding="utf-8")


class Refused(Exception):
    """The file cannot go in, for a reason worth writing beside it."""


def ingest(db, drop: Drop) -> tuple[str, int]:
    """Put one settled file into FreeFrame. Returns (asset name, version number)."""
    from sqlalchemy import func

    from ..models.asset import Asset, AssetVersion, FileType, MediaFile, ProcessingStatus
    from ..models.folder import Folder
    from ..models.project import Project
    from ..schemas.upload import ALLOWED_MIME_TYPES, mime_to_asset_type
    from ..services.s3_service import get_s3_client
    from ..services.versions import next_version_number
    from ..config import settings

    mime = guess_mime(drop.name)
    if not mime or mime not in ALLOWED_MIME_TYPES:
        raise Refused(f"FreeFrame doesn't take this kind of file ({drop.path.suffix or 'no extension'}).")

    project = (
        db.query(Project)
        .filter(func.lower(Project.name) == drop.project.lower(), Project.deleted_at.is_(None))
        .order_by(Project.created_at.asc())
        .first()
    )
    if project is None:
        raise Refused(f'No FreeFrame project is called "{drop.project}". Rename the folder to match one.')
    owner = project.created_by

    parent_id = None
    for name in drop.folders:
        folder = db.query(Folder).filter(
            Folder.project_id == project.id,
            Folder.parent_id.is_(None) if parent_id is None else Folder.parent_id == parent_id,
            func.lower(Folder.name) == name.lower(),
            Folder.deleted_at.is_(None),
        ).first()
        if folder is None:
            folder = Folder(project_id=project.id, parent_id=parent_id, name=name[:255], created_by=owner)
            db.add(folder)
            db.flush()
        parent_id = folder.id

    asset_type = mime_to_asset_type(mime)
    base = version_base(drop.name)
    candidates = db.query(Asset).filter(
        Asset.project_id == project.id,
        Asset.folder_id.is_(None) if parent_id is None else Asset.folder_id == parent_id,
        Asset.asset_type == asset_type,
        Asset.deleted_at.is_(None),
    ).all()
    asset = next((a for a in candidates if version_base(a.name) == base), None)
    if asset is None:
        asset = Asset(
            project_id=project.id,
            name=drop.name[:255],
            asset_type=asset_type,
            created_by=owner,
            folder_id=parent_id,
        )
        db.add(asset)
        db.flush()

    version = AssetVersion(
        asset_id=asset.id,
        version_number=next_version_number(db, asset.id),
        processing_status=ProcessingStatus.uploading,
        created_by=owner,
    )
    db.add(version)
    db.flush()
    size = drop.path.stat().st_size
    key = f"raw/{project.id}/{asset.id}/{version.id}/original{drop.path.suffix.lower()}"
    file_type = {
        "image": FileType.image, "audio": FileType.audio, "video": FileType.video,
        "image_carousel": FileType.image, "document": FileType.document,
    }.get(asset_type.value, FileType.video)
    db.add(MediaFile(
        version_id=version.id,
        file_type=file_type,
        original_filename=drop.name[:255],
        mime_type=mime,
        file_size_bytes=size,
        s3_key_raw=key,
    ))
    version.last_activity_at = datetime.now(timezone.utc)
    # Committed before the copy: a version left at `uploading` by a crash is
    # cleaned up by the stale-upload reaper like any abandoned upload.
    db.commit()

    try:
        # Straight from the NAS's disk into storage; boto3 splits big files
        # into parts on its own.
        get_s3_client().upload_file(str(drop.path), settings.s3_bucket, key, ExtraArgs={"ContentType": mime})
    except Exception as exc:
        version.processing_status = ProcessingStatus.failed
        db.commit()
        raise Refused(f"Copying into storage failed: {exc}") from exc

    version.processing_status = ProcessingStatus.processing
    db.commit()
    from ..routers.upload import _trigger_processing

    _trigger_processing(asset.id, version.id)
    return asset.name, version.version_number


def run_once(root: Path, settler: Settler, session_factory) -> int:
    """One pass over the folder. Returns how many files went in."""
    done = 0
    for drop in find_drops(root):
        if not settler.settled(drop.path):
            continue
        db = session_factory()
        try:
            name, number = ingest(db, drop)
            _move_aside(drop, "Done")
            logger.info("watch folder: %s -> %s v%d", drop.path, name, number)
            done += 1
        except Refused as exc:
            db.rollback()
            logger.warning("watch folder: %s refused: %s", drop.path, exc)
            _move_aside(drop, "Failed", str(exc))
        except Exception:  # noqa: BLE001 - leave the file for the next pass
            db.rollback()
            logger.exception("watch folder: %s could not be taken; will retry", drop.path)
        finally:
            settler.forget(drop.path)
            db.close()
    return done


def main() -> None:
    from ..config import settings
    from ..database import SessionLocal

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    root = Path(settings.watch_folder_path or "/watch")
    settle = float(settings.watch_folder_settle_seconds)
    interval = max(5.0, settle / 3)
    logger.info("watch folder: watching %s (settles after %ss)", root, settle)
    settler = Settler(settle)
    while True:
        try:
            run_once(root, settler, SessionLocal)
        except Exception:  # noqa: BLE001 - keep watching
            logger.exception("watch folder: pass failed")
        time.sleep(interval)


if __name__ == "__main__":
    main()
