"""Who gets pushed what (fork). See services/webpush.py for the sending.

`queue(user_ids, topic, data)` hands a message to the worker. Every row
added to `notifications` (an @mention or reply on a comment, an assignment,
a verdict) is pushed too, once its transaction commits, without each place
that makes one having to ask.
"""
from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Iterable, Optional

from sqlalchemy import event
from sqlalchemy.orm import Session, object_session

log = logging.getLogger(__name__)


def _testing() -> bool:
    return "PYTEST_CURRENT_TEST" in os.environ


def keys(db) -> tuple[str, str]:
    """(private PEM, public base64url), made on first use."""
    from ..models.push import PushKey
    from .webpush import new_keys

    row = db.query(PushKey).filter(PushKey.id == 1).first()
    if row is None:
        pem, pub = new_keys()
        row = PushKey(id=1, private_pem=pem, public_b64=pub)
        db.add(row)
        try:
            db.commit()
        except Exception:  # noqa: BLE001 - made by another request at the same moment
            db.rollback()
            row = db.query(PushKey).filter(PushKey.id == 1).first()
    return row.private_pem, row.public_b64


def subject() -> str:
    """Who to contact about these pushes: the site's address (Apple wants a
    real https address or an email)."""
    from ..config import settings

    url = (settings.frontend_url or "").rstrip("/")
    if url.startswith("https://") and "localhost" not in url:
        return url
    return "mailto:admin@freeframe.invalid"


def queue(user_ids: Iterable, topic: str, data: dict) -> None:
    ids = sorted({str(u) for u in user_ids if u})
    if not ids or _testing():
        return
    try:
        from ..tasks.push_tasks import send_push
        send_push.delay(ids, topic, data)
    except Exception:  # noqa: BLE001 - no queue: nothing pushed, nothing broken
        log.info("Push not queued", exc_info=True)


def deliver(db, user_ids: list[str], topic: str, data: dict) -> int:
    """Send now (in the worker). Devices that have gone away are forgotten."""
    import uuid

    from ..models.push import TOPICS, PushSubscription
    from . import webpush

    subs = db.query(PushSubscription).filter(PushSubscription.user_id.in_([uuid.UUID(u) for u in user_ids])).all()
    subs = [s for s in subs if (s.topics or {}).get(topic, TOPICS.get(topic, True))]
    if not subs:
        return 0
    pem, pub = keys(db)
    sent = 0
    for s in subs:
        try:
            code = webpush.send(s.endpoint, s.p256dh, s.auth, data, pem, pub, subject(), topic=data.get("tag"))
        except Exception:  # noqa: BLE001 - one device failing doesn't stop the rest
            log.info("Push to a device failed", exc_info=True)
            continue
        if code in (404, 410):
            db.delete(s)
        elif 200 <= code < 300:
            s.last_sent_at = datetime.now(timezone.utc)
            sent += 1
        else:
            log.info("Push service answered %s", code)
    db.commit()
    return sent


# ── comment notifications, pushed as they're made ──────────────────────────


def _after_insert(_mapper, _conn, target) -> None:
    s = object_session(target)
    if s is not None:
        s.info.setdefault("ff_push_notifications", []).append(str(target.id))


def _after_commit(session: Session) -> None:
    ids = session.info.pop("ff_push_notifications", None)
    if not ids or _testing():
        return
    try:
        from ..tasks.push_tasks import push_notifications
        push_notifications.delay(ids)
    except Exception:  # noqa: BLE001
        log.info("Push not queued", exc_info=True)


def _after_rollback(session: Session) -> None:
    session.info.pop("ff_push_notifications", None)


_hooked = False


def hook() -> None:
    """Called once at start-up (API and worker)."""
    global _hooked
    if _hooked:
        return
    from ..models.activity import Notification

    event.listen(Notification, "after_insert", _after_insert)
    event.listen(Session, "after_commit", _after_commit)
    event.listen(Session, "after_rollback", _after_rollback)
    _hooked = True


def notification_message(db, notif) -> Optional[dict]:
    """What a notification says on a phone."""
    from ..models.activity import NotificationType
    from ..models.asset import Asset
    from ..models.comment import Comment
    from ..models.user import User

    asset = db.query(Asset).filter(Asset.id == notif.asset_id).first()
    if asset is None:
        return None
    comment = db.query(Comment).filter(Comment.id == notif.comment_id).first() if notif.comment_id else None
    who = None
    if comment is not None and getattr(comment, "author_id", None):
        u = db.query(User).filter(User.id == comment.author_id).first()
        who = (u.name or u.email) if u else None
    who = who or notif.actor_name or "Someone"
    kind = notif.type.value if hasattr(notif.type, "value") else str(notif.type)
    title = {
        "mention": f"{who} mentioned you",
        "comment": f"{who} replied",
        "assignment": f"{who} assigned you",
        "approval": f"{who} {notif.detail or 'reviewed'}",
        "due_soon": "Due soon",
    }.get(kind, "FreeFrame")
    body = asset.name
    text = (getattr(comment, "body", None) or getattr(comment, "text", None) or "") if comment is not None else ""
    if text:
        body = f"{asset.name}: {text[:160]}"
    url = f"/projects/{asset.project_id}/assets/{asset.id}" + (f"?commentId={notif.comment_id}" if notif.comment_id else "")
    return {"title": title, "body": body, "url": url, "tag": f"a{str(asset.id)[:8]}"}
