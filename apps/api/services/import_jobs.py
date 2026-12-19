"""Background AAF imports (fork): each one's state, kept in Redis for a day,
so the page that started it, or any other, can follow it.

{"state": "queued" | "reading" | "saving" | "done" | "failed" | "cancelled",
 "asset_id", "file", "user_id", "error", "replaced", "older", "at"}
"""
from __future__ import annotations

import json
import time
import uuid
from typing import Optional

_KEY = "aaf-import:{}"
_TTL = 86400


def _redis():
    from .redis_service import get_redis

    return get_redis()


def get(job: str) -> dict:
    try:
        raw = _redis().get(_KEY.format(job))
        return json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001 - unknown, as if it had expired
        return {}


def update(job: str, **fields) -> None:
    try:
        cur = get(job)
        _redis().set(_KEY.format(job), json.dumps({**cur, **fields, "at": time.time()}), ex=_TTL)
    except Exception:  # noqa: BLE001 - the import goes on; its state isn't followed
        pass


def start(asset_id, file_name: Optional[str], user_id) -> str:
    job = uuid.uuid4().hex
    update(job, state="queued", asset_id=str(asset_id), file=(file_name or "edit.aaf")[:300], user_id=str(user_id))
    return job
