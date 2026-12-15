"""Push notifications, sent by the worker (fork). See services/push.py."""
from __future__ import annotations

import uuid

from .celery_app import celery_app


@celery_app.task(name="push.send", ignore_result=True)
def send_push(user_ids: list[str], topic: str, data: dict) -> int:
    from ..database import SessionLocal
    from ..services import push

    db = SessionLocal()
    try:
        return push.deliver(db, user_ids, topic, data)
    finally:
        db.close()


@celery_app.task(name="push.notifications", ignore_result=True)
def push_notifications(ids: list[str]) -> None:
    from ..database import SessionLocal
    from ..models.activity import Notification
    from ..services import push

    db = SessionLocal()
    try:
        for n in db.query(Notification).filter(Notification.id.in_([uuid.UUID(i) for i in ids])).all():
            msg = push.notification_message(db, n)
            if msg:
                push.deliver(db, [str(n.user_id)], "comments", msg)
    finally:
        db.close()
