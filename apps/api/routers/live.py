"""Live Room: a watchable program feed (OBS over WHIP) plus webcams.

MediaMTX does the media. This router does everything that needs to know who
someone is:

* ``GET  /projects/{id}/live``          a short-lived room token, the streams
                                         that are on air, and the ICE servers
* ``POST /projects/{id}/live/obs-key``   the WHIP server URL and bearer token
                                         to paste into OBS (editors and up);
                                         asking again revokes the old key
* ``POST /live/auth``                    MediaMTX's HTTP auth hook: every
                                         publish and every read is checked here

Stream paths are ``live-media/p/<project>/program`` for the OBS feed and
``live-media/p/<project>/cam-<user>`` for a webcam. The ``live-media`` prefix
is the URL prefix Traefik routes to MediaMTX, kept in the path name so the
WHIP/WHEP ``Location`` headers MediaMTX writes are valid without rewriting.

Tokens are JWTs with their own audience, so a room token is never accepted
as a session token or the other way round. Membership is re-checked on every
connection, so removing someone from the project takes them out of the room
the next time their browser connects.
"""
from __future__ import annotations

import logging
import re
import time
import uuid
from urllib.parse import parse_qs

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.project import ProjectRole
from ..models.user import User, UserStatus
from ..services.permissions import require_project_role
from ..services.redis_service import get_redis

logger = logging.getLogger(__name__)

router = APIRouter(tags=["live"])

AUDIENCE = "freeframe-live"
PREFIX = "live-media"
ROOM_TOKEN_SECONDS = 12 * 3600
OBS_KEY_SECONDS = 180 * 24 * 3600

_PATH = re.compile(
    rf"^{PREFIX}/p/(?P<pid>[0-9a-f-]{{36}})/(?:(?P<program>program)|cam-(?P<uid>[0-9a-f-]{{36}}))$"
)


def _require_enabled() -> None:
    if not settings.live_enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Live Room is not enabled")


def _obs_key_version(project_id: uuid.UUID) -> int:
    try:
        return int(get_redis().get(f"live:obs-key-ver:{project_id}") or 0)
    except Exception:  # Redis down: no OBS key verifies, rather than any
        logger.warning("live: could not read the OBS key version", exc_info=True)
        return -1


def _sign(claims: dict, seconds: int) -> str:
    now = int(time.time())
    return jwt.encode(
        {**claims, "aud": AUDIENCE, "iat": now, "exp": now + seconds},
        settings.jwt_secret,
        algorithm="HS256",
    )


def _ice_servers() -> list[dict]:
    urls = [u.strip() for u in settings.live_stun_urls.split(",") if u.strip()]
    return [{"urls": urls}] if urls else []


def _streams(project_id: uuid.UUID, db: Session) -> list[dict]:
    """The project's paths that have a publisher, from MediaMTX's API."""
    try:
        r = httpx.get(f"{settings.live_api_url}/v3/paths/list", params={"itemsPerPage": 1000}, timeout=3)
        r.raise_for_status()
        items = r.json().get("items", [])
    except Exception:
        logger.warning("live: MediaMTX API unreachable", exc_info=True)
        return []
    out = []
    for item in items:
        m = _PATH.match(item.get("name", ""))
        if not m or m["pid"] != str(project_id) or not item.get("ready"):
            continue
        entry = {"path": item["name"], "kind": "program" if m["program"] else "cam", "user_id": m["uid"]}
        if m["uid"]:
            u = db.get(User, uuid.UUID(m["uid"]))
            entry["name"] = u.name if u else "Guest"
        else:
            entry["name"] = "Program"
        out.append(entry)
    out.sort(key=lambda e: (e["kind"] != "program", e["name"].lower()))
    return out


@router.get("/projects/{project_id}/live")
def live_room(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _require_enabled()
    member = require_project_role(db, project_id, user, ProjectRole.viewer)
    role = ProjectRole(member.role)
    return {
        "token": _sign({"sub": str(user.id), "pid": str(project_id), "kind": "room"}, ROOM_TOKEN_SECONDS),
        "base": f"/{PREFIX}/p/{project_id}",
        "my_cam": f"/{PREFIX}/p/{project_id}/cam-{user.id}",
        "ice_servers": _ice_servers(),
        "can_manage": role in (ProjectRole.owner, ProjectRole.editor),
        "streams": _streams(project_id, db),
    }


@router.get("/projects/{project_id}/live/streams")
def live_streams(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.viewer)
    return {"streams": _streams(project_id, db)}


@router.post("/projects/{project_id}/live/obs-key")
def live_obs_key(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """A new OBS key. The previous one stops working at once."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.editor)
    try:
        ver = int(get_redis().incr(f"live:obs-key-ver:{project_id}"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Could not store the key")
    token = _sign(
        {"sub": str(user.id), "pid": str(project_id), "kind": "obs", "ver": ver}, OBS_KEY_SECONDS
    )
    return {
        "server": f"{settings.frontend_origin}/{PREFIX}/p/{project_id}/program/whip",
        "bearer_token": token,
        "expires_in_days": OBS_KEY_SECONDS // 86400,
    }


def _token_from(body: dict) -> str | None:
    """MediaMTX passes a Bearer header as ``token``; a ``?token=`` (what a
    browser that cannot set headers would use) arrives in ``query``."""
    if body.get("token"):
        return body["token"]
    if body.get("password"):
        return body["password"]
    q = parse_qs(body.get("query") or "")
    return (q.get("token") or [None])[0]


def check_access(db: Session, body: dict) -> bool:
    """Whether MediaMTX should let this publish or read through."""
    action = body.get("action")
    if action not in ("publish", "read"):
        return False
    m = _PATH.match(body.get("path") or "")
    if not m:
        return False
    token = _token_from(body)
    if not token:
        return False
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"], audience=AUDIENCE)
    except jwt.PyJWTError:
        return False
    if claims.get("pid") != m["pid"]:
        return False
    try:
        uid = uuid.UUID(claims["sub"])
    except (KeyError, ValueError):
        return False
    user = db.get(User, uid)
    if not user or user.status == UserStatus.deactivated:
        return False

    kind = claims.get("kind")
    if kind == "obs":
        # An OBS key only ever publishes the program feed, and only while it
        # is the newest key and its creator can still edit the project.
        if action != "publish" or not m["program"]:
            return False
        if claims.get("ver") != _obs_key_version(uuid.UUID(m["pid"])):
            return False
        minimum = ProjectRole.editor
    elif kind == "room":
        if action == "read":
            minimum = ProjectRole.viewer
        elif m["program"]:
            minimum = ProjectRole.editor
        else:
            # Your own camera, nobody else's.
            if m["uid"] != str(uid):
                return False
            minimum = ProjectRole.viewer
    else:
        return False

    try:
        require_project_role(db, uuid.UUID(m["pid"]), user, minimum)
    except HTTPException:
        return False
    return True


@router.post("/live/auth", include_in_schema=False)
async def live_auth(request: Request, db: Session = Depends(get_db)):
    if not settings.live_enabled:
        return Response(status_code=status.HTTP_401_UNAUTHORIZED)
    try:
        body = await request.json()
    except Exception:
        return Response(status_code=status.HTTP_400_BAD_REQUEST)
    if not isinstance(body, dict):
        return Response(status_code=status.HTTP_400_BAD_REQUEST)
    ok = check_access(db, body)
    return Response(status_code=status.HTTP_200_OK if ok else status.HTTP_401_UNAUTHORIZED)
