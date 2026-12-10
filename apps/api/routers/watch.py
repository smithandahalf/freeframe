"""Watch together (fork): several signed-in people on one file at once.

Everyone in a session plays, pauses and seeks together, sees each other's
pointers over the picture and can draw on it like a telestrator. Nothing is
stored: signals are relayed through Redis pub/sub to an SSE stream per asset,
on the same machinery (and the same access rule) as the project event stream.

- GET  /watch/{asset_id}/stream   the session's signals (EventSource; token in
                                  the query string, as for /events)
- POST /watch/{asset_id}/signal   send one: hello, bye, state, cursor, draw
"""
import asyncio
import json
import time
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

from ..config import settings
from ..database import SessionLocal, get_db
from ..middleware.auth import get_current_user, optional_bearer_scheme
from ..middleware.rate_limit import rate_limit
from ..models.asset import Asset
from ..models.user import User
from ..services import event_service
from ..services.permissions import EVENTS_ACCESS_REVOKED, project_events_denial, require_asset_access
from .events import _access_claims

router = APIRouter(prefix="/watch", tags=["watch"])

# Largest signal relayed; a drawing batch is a few hundred points at most.
MAX_SIGNAL_BYTES = 16_000


def _room(asset_id) -> str:
    # event_service prefixes "project:", so this cannot collide with a project id.
    return f"watch:{asset_id}"


def _asset_project(asset_id: uuid.UUID) -> Optional[uuid.UUID]:
    db = SessionLocal()
    try:
        asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
        return asset.project_id if asset else None
    finally:
        db.close()


def _denial(project_id: uuid.UUID, user_id: uuid.UUID, token_version: int) -> Optional[str]:
    db = SessionLocal()
    try:
        return project_events_denial(db, project_id, user_id, token_version)
    finally:
        db.close()


@router.get("/{asset_id}/stream")
async def watch_stream(
    asset_id: uuid.UUID,
    token: Optional[str] = Query(None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(optional_bearer_scheme),
):
    claims = _access_claims(credentials.credentials if credentials else None, token)
    if claims is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")
    user_id, token_version, expires_at = claims
    project_id = await asyncio.to_thread(_asset_project, asset_id)
    if project_id is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")

    async def authorize(*, audit: bool = False) -> Optional[str]:
        return await asyncio.to_thread(_denial, project_id, user_id, token_version)

    checked_at = asyncio.get_running_loop().time()
    denial = await authorize()
    if denial is not None:
        detail = "Not allowed" if denial == EVENTS_ACCESS_REVOKED else "Not authenticated"
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)

    return StreamingResponse(
        event_service.event_stream(
            _room(asset_id),
            authorize,
            max_auth_age_seconds=settings.sse_auth_max_age_seconds,
            recheck_seconds=settings.sse_auth_recheck_seconds,
            expires_at=expires_at,
            checked_at=checked_at,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


class WatchSignal(BaseModel):
    kind: Literal["hello", "bye", "state", "cursor", "draw"]
    session: str = Field(..., min_length=4, max_length=40)  # one per tab
    data: dict = Field(default_factory=dict)


def _check_access(db, asset: Asset, user: User) -> None:
    """The usual asset gate, remembered for a minute: pointers are sent ten
    times a second, and an admin's audited access should log once, not per
    pointer move."""
    key = f"watch:ok:{user.id}:{asset.id}"
    r = None
    try:
        from ..services.redis_service import get_redis

        r = get_redis()
        if r.get(key):
            return
    except Exception:  # noqa: BLE001 - no cache: check every time
        r = None
    require_asset_access(db, asset, user)
    if r is not None:
        try:
            r.set(key, "1", ex=60)
        except Exception:  # noqa: BLE001
            pass


@router.post(
    "/{asset_id}/signal",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit("watch_signal", 1800, 60))],
)
def send_signal(
    asset_id: uuid.UUID,
    body: WatchSignal,
    db=Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if len(json.dumps(body.data)) > MAX_SIGNAL_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Signal too large")
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    _check_access(db, asset, current_user)
    event_service.publish_sync(
        _room(asset_id),
        "watch",
        {
            "kind": body.kind,
            "session": body.session,
            "user_id": str(current_user.id),
            "name": current_user.name,
            "color": getattr(current_user, "avatar_color", None),
            "data": body.data,
            "ts": time.time(),
        },
    )
    return None
