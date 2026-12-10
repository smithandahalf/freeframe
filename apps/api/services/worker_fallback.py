"""Worker health, and moving a transcode off the Mac Studio when it can't do it.

Media goes to the Mac Studio's queue (`transcoding_b`). Two things send a job
to the NAS's queue (`transcoding`) instead, once per version:

* the Mac never picks it up: nothing on the Mac's queue answers a ping and the
  job has waited longer than `mac_fallback_after_seconds` (a busy Mac that is
  online keeps its queue; only an absent one loses it); and
* the Mac picks it up but gives up on its last attempt (a storage address it
  can't reach, a codec its ffmpeg lacks...).

Redis keys, all per version and kept a day:
  transcode_dispatched_at:<v>  when it was last sent to a queue
  transcode_started:<v>        set by the worker as it starts the job
  transcode_fellback:<v>       why it was moved to the NAS (also stops a second move)
"""
import logging
import time
from typing import Optional

from ..config import settings

log = logging.getLogger(__name__)

MAC_QUEUE = "transcoding_b"
NAS_QUEUE = "transcoding"
DAY = 86400
STATUS_CACHE_KEY = "workers:status"
STATUS_CACHE_SECONDS = 20


def _redis():
    from .redis_service import get_redis
    return get_redis()


def mark_started(version_id: str, worker: str) -> None:
    try:
        _redis().set(f"transcode_started:{version_id}", worker or "?", ex=DAY)
    except Exception:  # noqa: BLE001 - bookkeeping must never stop a transcode
        log.debug("could not mark %s started", version_id, exc_info=True)


def queue_of(version_id: str) -> Optional[str]:
    try:
        return _redis().get(f"transcode_queue:{version_id}")
    except Exception:  # noqa: BLE001
        return None


def fell_back(version_id: str) -> Optional[str]:
    try:
        return _redis().get(f"transcode_fellback:{version_id}")
    except Exception:  # noqa: BLE001
        return None


def can_fall_back(version_id: str) -> bool:
    """On the Mac's queue, and not already moved once."""
    return queue_of(version_id) == MAC_QUEUE and not fell_back(version_id)


def fall_back(asset_id: str, version_id: str, reason: str) -> str:
    """Send the job to the NAS, remembering why. Returns the new task id."""
    from ..tasks.celery_app import dispatch_transcode

    _redis().set(f"transcode_fellback:{version_id}", reason[:200], ex=DAY)
    log.warning("transcode %s moved to the NAS: %s", version_id, reason)
    return dispatch_transcode(asset_id, version_id, queue=NAS_QUEUE)


def worker_status(force: bool = False) -> dict:
    """Which queues have a live worker, from a quick ping, cached briefly so a
    page full of viewers doesn't ping the workers for every request."""
    import json

    r = _redis()
    if not force:
        try:
            cached = r.get(STATUS_CACHE_KEY)
            if cached:
                return json.loads(cached)
        except Exception:  # noqa: BLE001
            pass
    from ..tasks.celery_app import celery_app

    queues: dict[str, list[str]] = {}
    try:
        replies = celery_app.control.inspect(timeout=1.5).active_queues() or {}
        for worker, qs in replies.items():
            for q in qs or []:
                queues.setdefault(q.get("name", ""), []).append(worker)
    except Exception:  # noqa: BLE001 - no answer is the same as nobody home
        log.debug("worker ping failed", exc_info=True)
    status = {
        MAC_QUEUE: {"online": bool(queues.get(MAC_QUEUE)), "workers": sorted(queues.get(MAC_QUEUE, []))},
        NAS_QUEUE: {"online": bool(queues.get(NAS_QUEUE)), "workers": sorted(queues.get(NAS_QUEUE, []))},
        "checked_at": int(time.time()),
    }
    try:
        r.set(STATUS_CACHE_KEY, json.dumps(status), ex=STATUS_CACHE_SECONDS)
    except Exception:  # noqa: BLE001
        pass
    return status


def unclaimed_for(version_id: str, now: Optional[float] = None) -> Optional[float]:
    """Seconds a job has sat on its queue without a worker starting it, or None
    if it has started (or there is no record of sending it)."""
    r = _redis()
    if r.get(f"transcode_started:{version_id}"):
        return None
    sent = r.get(f"transcode_dispatched_at:{version_id}")
    if not sent:
        return None
    try:
        return (now or time.time()) - float(sent)
    except ValueError:
        return None


def mac_wait_limit() -> int:
    return max(60, int(getattr(settings, "mac_fallback_after_seconds", 300) or 300))
