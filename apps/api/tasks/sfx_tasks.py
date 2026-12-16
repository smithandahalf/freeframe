"""Reading the sound effects library into its index (fork).

A scan walks the library folder, reads each new or changed file's format and
metadata (services/sfx_library.describe) and forgets files that are gone. A
file whose size and modified time haven't changed isn't read again, so a
rescan of a big library takes minutes, not hours. Progress is kept in Redis
for the library page.
"""
from __future__ import annotations

import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor

from .celery_app import celery_app

log = logging.getLogger(__name__)
STATUS_KEY = "sfx:scan"
LOCK_KEY = "sfx:scan:lock"
STOP_KEY = "sfx:scan:stop"
# The scan asked for last (a token): Stop clears it, so a scan still waiting
# in the queue exits when it starts instead of running.
QUEUED_KEY = "sfx:scan:queued"
# How often the file listing checks for Stop and says how far it has got.
LIST_EVERY = 500
# A running scan renews these every few seconds, so one whose worker died
# (an update restarts it) stops holding the library within two minutes.
LOCK_TTL = 120
# Files read at once, and files written to the index per commit.
READERS = int(os.environ.get("SFX_SCAN_READERS", "8"))
CHUNK = 200


def _redis():
    import redis

    from ..config import settings

    return redis.Redis.from_url(settings.redis_url, socket_timeout=5)


def scan_status() -> dict:
    try:
        raw = _redis().get(STATUS_KEY)
        return json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001
        return {}


def _set(**kw) -> None:
    try:
        r = _redis()
        cur = json.loads(r.get(STATUS_KEY) or "{}")
        cur.update(kw)
        cur["beat"] = time.time()  # when it last said anything: a dead scan goes quiet
        r.set(STATUS_KEY, json.dumps(cur), ex=7 * 86400)
    except Exception:  # noqa: BLE001
        pass


HIDDEN_KEY = "sfx:hidden_categories"


def hidden_categories() -> set[str]:
    """Categories taken off by hand (fork): a scan doesn't bring them back."""
    try:
        return {x.decode() if isinstance(x, bytes) else x for x in (_redis().smembers(HIDDEN_KEY) or [])}
    except Exception:  # noqa: BLE001
        return set()


def run_scan(db, root: str, progress=_set, stop=lambda: False) -> dict:
    """Bring the index in line with the folder. Returns counts."""
    hidden = hidden_categories()
    from ..models.sfx import SfxFile
    from ..services import sfx_library

    # A folder the server can't open looks just like an empty one: say so.
    try:
        os.listdir(root)
    except PermissionError:
        raise RuntimeError(
            "FreeFrame can't open the library folder: its permissions don't let the server read it. "
            "In DSM, Control Panel › Shared Folder › (the folder) › Edit › Permissions, give Everyone "
            "(or the system internal user group) Read only."
        )
    # Sounds an older reading took a name's first word for a category ("HK"
    # from "HK_G36_Shot"): read them again (fork), so they lose it and the
    # name's other words, and Claude can describe them.
    from sqlalchemy import func

    db.query(SfxFile).filter(
        SfxFile.category != "", SfxFile.subcategory == "", SfxFile.tagged_by != "claude",
        func.left(SfxFile.name, func.length(SfxFile.category) + 1) == SfxFile.category + "_",
    ).update({SfxFile.mtime: 0}, synchronize_session=False)
    db.commit()
    known = {rel: (size, mtime, fid) for rel, size, mtime, fid in
             db.query(SfxFile.rel_path, SfxFile.size, SfxFile.mtime, SfxFile.id).all()}
    unreadable: list[str] = []
    # Listing a big library on the NAS takes a while: say how far it has got
    # (which also keeps the scan's lock), and let Stop end it here too.
    files = []
    for f in sfx_library.walk(root, onerror=lambda e: unreadable.append(getattr(e, "filename", "") or str(e))):
        files.append(f)
        if len(files) % LIST_EVERY == 0:
            if stop():
                counts = {"total": 0, "done": 0, "added": 0, "changed": 0, "removed": 0, "listed": len(files)}
                progress(state="stopped", finished_at=time.time(), **counts)
                return counts
            progress(listed=len(files))
    if stop():
        counts = {"total": 0, "done": 0, "added": 0, "changed": 0, "removed": 0, "listed": len(files)}
        progress(state="stopped", finished_at=time.time(), **counts)
        return counts
    progress(state="running", total=len(files), done=0, added=0, changed=0, removed=0)
    added = changed = 0
    seen: set[str] = set()
    def read(full: str, rel: str) -> dict:
        try:
            return sfx_library.describe(full, rel)
        except Exception as e:  # noqa: BLE001 - one bad file doesn't stop the scan
            log.warning("sfx: couldn't read %s: %s", rel, e)
            return {"name": os.path.basename(rel).rpartition(".")[0], "ext": rel.rpartition(".")[2].lower(),
                    "library": rel.split("/")[0] if "/" in rel else "", "folder": ""}

    # Files are read several at a time (the NAS disks and ffprobe both wait a
    # lot), a chunk at a time; the database writes stay here, in order.
    last = time.monotonic()
    done = 0
    with ThreadPoolExecutor(max_workers=READERS) as pool:
        for c in range(0, len(files), CHUNK):
            if stop():
                # Keep what's been read; files not reached aren't forgotten.
                db.commit()
                counts = {"total": len(files), "done": c, "added": added, "changed": changed, "removed": 0}
                progress(state="stopped", finished_at=time.time(), **counts)
                return counts
            chunk = files[c:c + CHUNK]
            todo = []
            for full, rel, st in chunk:
                seen.add(rel)
                old = known.get(rel)
                if not (old and old[0] == st.st_size and abs(old[1] - st.st_mtime) < 1):
                    todo.append((full, rel, st, old))
            futures = [pool.submit(read, full, rel) for full, rel, _st, _old in todo]
            done = c + len(chunk) - len(todo)  # unchanged files count as read
            for (full, rel, st, old), fut in zip(todo, futures):
                info = fut.result()
                if info.get("category") in hidden:
                    info["category"], info["subcategory"] = "", ""
                if old:
                    row = db.get(SfxFile, old[2])
                    for k, v in info.items():
                        setattr(row, k, v)
                    row.size, row.mtime, row.peaks = st.st_size, st.st_mtime, None
                    row.tagged_by = ""
                    changed += 1
                else:
                    db.add(SfxFile(rel_path=rel[:2000], size=st.st_size, mtime=st.st_mtime, **info))
                    added += 1
                done += 1
                if time.monotonic() - last > 1:
                    last = time.monotonic()
                    progress(done=done, added=added, changed=changed)
            db.commit()
            progress(done=done, added=added, changed=changed)
    gone = [fid for rel, (_s, _m, fid) in known.items() if rel not in seen]
    for k in range(0, len(gone), 1000):
        db.query(SfxFile).filter(SfxFile.id.in_(gone[k:k + 1000])).delete(synchronize_session=False)
    db.commit()
    counts = {"total": len(files), "done": len(files), "added": added, "changed": changed, "removed": len(gone),
              "unreadable": len(unreadable), "unreadable_example": (unreadable[0].replace(root, "") if unreadable else None)}
    progress(state="done", finished_at=time.time(), **counts)
    return counts


@celery_app.task(name="scan_sfx_library")
def scan_sfx_library(token: str | None = None) -> dict:
    from ..config import settings
    from ..database import SessionLocal

    root = settings.sfx_library_path
    if not root or not os.path.isdir(root):
        _set(state="failed", error="The sound library folder isn't mounted on the server")
        return {}
    r = _redis()

    def wanted() -> bool:
        """False when Stop (or a newer rescan) came while this one waited."""
        if not token:
            return True  # the daily scan
        try:
            cur = r.get(QUEUED_KEY)
        except Exception:  # noqa: BLE001
            return True
        return (cur.decode() if isinstance(cur, bytes) else cur) == token

    def skip() -> dict:
        try:
            newer = r.exists(QUEUED_KEY)
        except Exception:  # noqa: BLE001
            newer = False
        if not newer and scan_status().get("state") in ("queued", "stopping"):
            _set(state="stopped", finished_at=time.time())
        return {}

    if not wanted():
        return skip()
    # A rescan asked for while one runs: that one is told to stop, and this
    # one starts as soon as it has (or its lock runs out).
    deadline = time.time() + LOCK_TTL + 30
    while not r.set(LOCK_KEY, "1", nx=True, ex=LOCK_TTL):
        if time.time() > deadline:
            _set(state="failed", error="Another scan is still running. Stop it, then rescan.")
            return {}
        time.sleep(2)
        if not wanted():
            return skip()
    if not wanted():
        r.delete(LOCK_KEY)
        return skip()
    if token:
        r.delete(QUEUED_KEY)
    r.delete(STOP_KEY)
    _set(state="running", started_at=time.time(), error=None, finished_at=None, total=None, done=0, listed=0)

    def progress(**kw):
        r.expire(LOCK_KEY, LOCK_TTL)
        _set(**kw)

    def stop() -> bool:
        try:
            return bool(r.exists(STOP_KEY))
        except Exception:  # noqa: BLE001
            return False

    db = SessionLocal()
    try:
        return run_scan(db, root, progress=progress, stop=stop)
    except Exception as e:  # noqa: BLE001
        log.exception("sfx scan failed")
        _set(state="failed", error=str(e)[:300])
        return {}
    finally:
        db.close()
        r.delete(LOCK_KEY)


def request_stop() -> None:
    """Ask a running scan to stop after the files it's reading now."""
    try:
        _redis().set(STOP_KEY, "1", ex=LOCK_TTL + 60)
    except Exception:  # noqa: BLE001
        pass


def queue_token() -> str:
    """Mark a new scan as the one wanted; it's passed to the task."""
    import uuid

    token = uuid.uuid4().hex
    try:
        _redis().set(QUEUED_KEY, token, ex=86400)
    except Exception:  # noqa: BLE001
        pass
    return token


def cancel_queued() -> None:
    try:
        _redis().delete(QUEUED_KEY)
    except Exception:  # noqa: BLE001
        pass


def scan_holds_library() -> bool:
    """True while a scan has the library (it's running, not just queued)."""
    try:
        return bool(_redis().exists(LOCK_KEY))
    except Exception:  # noqa: BLE001
        return True


def clear_dead_scan() -> bool:
    """A scan whose worker was stopped (an update restarts it) leaves its
    lock behind: one from before locks were renewed lasts six hours, and a
    scan that hasn't reported for three minutes isn't running. Clear it, so
    a rescan can start. True when one was cleared."""
    try:
        r = _redis()
        ttl = r.ttl(LOCK_KEY)
        if ttl is None or ttl < 0:
            return False
        beat = float(scan_status().get("beat") or 0)
        if ttl > LOCK_TTL or time.time() - beat > 180:
            r.delete(LOCK_KEY)
            r.delete(STOP_KEY)
            if scan_status().get("state") in ("running", "queued", "stopping"):
                _set(state="stopped", finished_at=time.time())
            return True
    except Exception:  # noqa: BLE001
        pass
    return False


# ── Claude describes untagged sounds (fork) ─────────────────────────────────

DESCRIBE_KEY = "sfx:describe"
DESCRIBE_BATCH = 60
DESCRIBE_SYSTEM = """You tag a sound effects library for film editors.
For each sound you get a number, its file name and its folder path (no audio). Write:
- "description": one short plain line of what it most likely is
  ("Wooden door creaks open slowly, interior").
- "keywords": 4 to 10 lowercase search words, synonyms included
  ("door, creak, wood, hinge, open, squeak, interior").
- "category": one of AMBIENCE, ANIMALS, CROWDS, DOORS, ELECTRONIC, EXPLOSIONS,
  FIGHT, FIRE, FOLEY, FOOTSTEPS, HORROR, HOUSEHOLD, IMPACTS, INDUSTRIAL,
  MACHINES, MAGIC, MUSICAL, NATURE, OFFICE, SCIFI, SPORTS, TECHNOLOGY, TOOLS,
  TRANSPORTATION, USER INTERFACE, VEHICLES, VOICE, WATER, WEAPONS, WEATHER,
  WHOOSHES, MISC.
Go only by what the name and folders say; if they say little, keep it short.
Answer JSON only, one entry per number: {"sounds": [{"n": 1, "description": "...", "keywords": "...", "category": "..."}]}"""


def describe_status() -> dict:
    try:
        return json.loads(_redis().get(DESCRIBE_KEY) or "{}")
    except Exception:  # noqa: BLE001
        return {}


def set_describe(**kw) -> None:
    try:
        r = _redis()
        cur = json.loads(r.get(DESCRIBE_KEY) or "{}")
        cur.update(kw)
        r.set(DESCRIBE_KEY, json.dumps(cur), ex=7 * 86400)
    except Exception:  # noqa: BLE001
        pass


def describe_batch(files: list) -> dict[str, dict]:
    from ..services import ai

    from ..config import settings

    # Numbered 1…n rather than by id: shorter both ways, so cheaper.
    lines = "\n".join(f"{i}\t{f.name}.{f.ext}\t{f.library}/{f.folder}" for i, f in enumerate(files, 1))
    answer = ai.ask_json(DESCRIBE_SYSTEM, "", "Sounds (number, file, folder):\n" + lines, max_tokens=8000, timeout=180,
                         model=settings.ai_sfx_model or None)
    out: dict[str, dict] = {}
    for s in answer.get("sounds") or []:
        if not isinstance(s, dict):
            continue
        try:
            n = int(s.get("n"))
        except (TypeError, ValueError):
            continue
        if 1 <= n <= len(files):
            out[str(files[n - 1].id)] = s
    return out


@celery_app.task(name="sfx.describe_sounds", soft_time_limit=6 * 3600)
def describe_sounds(ids: list | None = None, limit: int | None = None) -> dict:
    """Every sound without a description or keywords, a batch at a time.
    `ids`: just these (described again even if they have words); `limit`:
    only that many untagged ones, to try it out first."""
    from ..database import SessionLocal
    from ..models.sfx import SfxFile

    r = _redis()
    if not r.set("sfx:describe:lock", "1", nx=True, ex=600):
        return {}
    db = SessionLocal()
    done = 0
    try:
        import uuid as _uuid

        want = [_uuid.UUID(str(i)) for i in ids] if ids else None

        def base():
            if want is not None:
                return db.query(SfxFile).filter(SfxFile.id.in_(want))
            return db.query(SfxFile).filter(SfxFile.description == "", SfxFile.keywords == "")

        total = base().count()
        if limit:
            total = min(total, int(limit))
        set_describe(state="running", done=0, total=total, error=None, started_at=time.time())
        last_id = None
        while done < total:
            r.expire("sfx:describe:lock", 600)
            q = base()
            if last_id is not None:
                q = q.filter(SfxFile.id > last_id)
            batch = q.order_by(SfxFile.id).limit(min(DESCRIBE_BATCH, total - done)).all()
            if not batch:
                break
            last_id = batch[-1].id
            tags = describe_batch(batch)
            for f in batch:
                t = tags.get(str(f.id))
                if not t:
                    continue
                f.description = str(t.get("description") or "")[:1000]
                f.keywords = ", ".join(w.strip() for w in str(t.get("keywords") or "").split(",") if w.strip())[:1000]
                if (not f.category or want is not None) and t.get("category") and not f.subcategory:
                    f.category = str(t["category"]).upper()[:100]
                f.tagged_by = "claude"
            db.commit()
            done += len(batch)
            set_describe(done=done)
        set_describe(state="done", done=done, finished_at=time.time())
        return {"done": done}
    except Exception as e:  # noqa: BLE001
        log.exception("sfx describe failed")
        set_describe(state="failed", error=str(e)[:300])
        return {"done": done}
    finally:
        r.delete("sfx:describe:lock")
        db.close()
