"""Push notifications (fork).

GET    /push/key            the server's public key, for subscribing
GET    /push/devices        your devices with push on, and what each gets
POST   /push/devices        turn it on for this device (a browser subscription)
PATCH  /push/devices/{id}   what this device gets
DELETE /push/devices/{id}   turn it off
POST   /push/test           a test message to all your devices
"""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.push import TOPICS, PushSubscription
from ..models.user import User
from ..services import push

router = APIRouter(tags=["push"])


def _row(s: PushSubscription) -> dict:
    return {"id": str(s.id), "device": s.device, "endpoint": s.endpoint, "topics": {**TOPICS, **(s.topics or {})},
            "created_at": s.created_at.isoformat() if s.created_at else None,
            "last_sent_at": s.last_sent_at.isoformat() if s.last_sent_at else None}


@router.get("/push/key")
def public_key(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return {"key": push.keys(db)[1]}


@router.get("/push/devices")
def devices(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    rows = db.query(PushSubscription).filter(PushSubscription.user_id == current_user.id).all()
    return [_row(s) for s in rows]


class Keys(BaseModel):
    p256dh: str = Field(min_length=20, max_length=200)
    auth: str = Field(min_length=8, max_length=100)


class Subscribe(BaseModel):
    endpoint: str = Field(min_length=10, max_length=2000, pattern=r"^https://")
    keys: Keys
    device: str = Field(default="", max_length=120)


@router.post("/push/devices", status_code=201)
def subscribe(body: Subscribe, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = db.query(PushSubscription).filter(PushSubscription.endpoint == body.endpoint).first()
    if s is None:
        s = PushSubscription(endpoint=body.endpoint, topics=dict(TOPICS))
        db.add(s)
    s.user_id, s.p256dh, s.auth, s.device = current_user.id, body.keys.p256dh, body.keys.auth, body.device
    db.commit()
    db.refresh(s)
    return _row(s)


class Topics(BaseModel):
    topics: dict[str, bool]


def _mine(db: Session, sid: uuid.UUID, user: User) -> PushSubscription:
    s = db.query(PushSubscription).filter(PushSubscription.id == sid, PushSubscription.user_id == user.id).first()
    if s is None:
        raise HTTPException(status_code=404, detail="That device isn't set up")
    return s


@router.patch("/push/devices/{sid}")
def set_topics(sid: uuid.UUID, body: Topics, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _mine(db, sid, current_user)
    s.topics = {**TOPICS, **(s.topics or {}), **{k: bool(v) for k, v in body.topics.items() if k in TOPICS}}
    db.commit()
    return _row(s)


@router.delete("/push/devices/{sid}", status_code=204)
def unsubscribe(sid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    db.delete(_mine(db, sid, current_user))
    db.commit()


class Test(BaseModel):
    device_id: Optional[uuid.UUID] = None


@router.post("/push/test", status_code=202)
def test(body: Test, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if not db.query(PushSubscription).filter(PushSubscription.user_id == current_user.id).count():
        raise HTTPException(status_code=409, detail="Turn notifications on for a device first")
    push.queue([current_user.id], "dm", {"title": "Notifications are on", "body": "This is how messages will arrive.",
                                          "url": "/chat", "tag": "test"})
    return {"queued": True}
