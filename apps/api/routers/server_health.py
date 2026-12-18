"""Server health (fork): one page for the instance admin with what's
running, what's waiting, what failed lately, how full the disk is and when
the server last updated. Each part answers on its own: one that can't be
read says so rather than failing the page."""
from __future__ import annotations

import os
import shutil
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..database import get_db
from ..models.asset import Asset, AssetVersion, ProcessingStatus
from ..models.user import User
from .users import require_admin

router = APIRouter(tags=["admin"])

#: The Celery queues, and what each does, in the order the page lists them.
QUEUES = [
    ("transcoding_b", "Mac Studio processing"),
    ("transcoding", "NAS processing"),
    ("maintenance", "Background jobs (AAF, sync, AI, clean-up)"),
    ("email_high", "Email (now)"),
    ("email_low", "Email (digests)"),
    ("webhooks", "Webhooks"),
]


def _try(fn):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 - a part that can't be read says so
        return {"error": str(e)[:200]}


def _redis():
    import redis

    from ..config import settings

    return redis.from_url(settings.redis_url, socket_timeout=2)


def workers() -> dict:
    """Which worker listens on each queue, from a ping."""
    from ..tasks.celery_app import celery_app

    replies = celery_app.control.inspect(timeout=1.5).active_queues() or {}
    by_queue: dict[str, list[str]] = {}
    for worker, qs in replies.items():
        for q in qs or []:
            by_queue.setdefault(q.get("name", ""), []).append(worker)
    return {name: sorted(by_queue.get(name, [])) for name, _ in QUEUES}


def queues() -> dict:
    """Jobs waiting on each queue (Redis list lengths)."""
    r = _redis()
    return {name: int(r.llen(name) or 0) for name, _ in QUEUES}


def redis_ping() -> dict:
    r = _redis()
    t = time.perf_counter()
    r.ping()
    return {"ok": True, "ms": round((time.perf_counter() - t) * 1000, 1)}


def db_ping(db: Session) -> dict:
    from sqlalchemy import text

    t = time.perf_counter()
    db.execute(text("SELECT 1"))
    return {"ok": True, "ms": round((time.perf_counter() - t) * 1000, 1)}


def disk() -> list[dict]:
    """How full the disks the server writes to are."""
    out = []
    seen = set()
    for label, path in (("Server", "/"), ("Temporary files", os.environ.get("TMPDIR") or "/tmp")):
        try:
            u = shutil.disk_usage(path)
        except OSError:
            continue
        key = (u.total, u.used)
        if key in seen:
            continue
        seen.add(key)
        out.append({"label": label, "path": path, "total": u.total, "used": u.used, "free": u.free})
    return out


def processing(db: Session) -> dict:
    """Versions processing now, and those that failed in the last week."""
    week = datetime.now(timezone.utc) - timedelta(days=7)
    now = (db.query(AssetVersion)
           .filter(AssetVersion.deleted_at.is_(None), AssetVersion.processing_status == ProcessingStatus.processing)
           .count())
    failed = (db.query(AssetVersion, Asset)
              .join(Asset, Asset.id == AssetVersion.asset_id)
              .filter(AssetVersion.deleted_at.is_(None), Asset.deleted_at.is_(None),
                      AssetVersion.processing_status == ProcessingStatus.failed,
                      AssetVersion.created_at >= week)
              .order_by(AssetVersion.created_at.desc())
              .limit(20)
              .all())
    return {
        "processing": now,
        "failed": [{"asset_id": str(a.id), "project_id": str(a.project_id), "name": a.name,
                    "version_number": v.version_number,
                    "at": v.created_at.isoformat() if v.created_at else None} for v, a in failed],
    }


def updated() -> dict:
    """The commit running, and when the update task last looked."""
    from ..services import fork_version
    from . import self_update

    st = self_update.status_body(self_update._dir())
    return {"version": fork_version.running(), "watcher_seen_at": st.get("watcher_seen_at"),
            "watcher_recent": st.get("watcher_recent"), "state": (st.get("status") or {}).get("state")}


@router.get("/admin/health")
def server_health(db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "queues": [{"name": n, "label": l} for n, l in QUEUES],
        "workers": _try(workers),
        "waiting": _try(queues),
        "redis": _try(redis_ping),
        "database": _try(lambda: db_ping(db)),
        "disk": _try(disk),
        "processing": _try(lambda: processing(db)),
        "update": _try(updated),
    }
