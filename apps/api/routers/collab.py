"""Live trackers (fork): who's on a tracker right now, and every change
reaching everyone's screen as it's saved.

A room is one tracker page: `vfx`, `music` or `continuity` of a cut, or the
project's `titles`. Project members and tracker-link guests on the same page
share it. Each browser tab keeps a short-lived entry in Redis
(`collab:who:<room>`), refreshed every few seconds, with its name, colour and
the cell it's in; every join, move and leave is published to the room.

Changes are announced, not sent: after any successful edit to a tracker
(VFX shot, cue, continuity row, titles, an AAF import…) `CollabMiddleware`
publishes "<kind> changed" for the project, and open pages fetch the list
again. Saves stay as they were (one field at a time), so this adds no new way
to lose work.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import SessionLocal, get_db
from ..middleware.auth import get_current_user
from ..models.asset import Asset
from ..models.project import ProjectRole
from ..models.user import User
from ..services.auth_service import decode_token
from ..services.permissions import require_project_role

log = logging.getLogger(__name__)
router = APIRouter(tags=["collab"])

KINDS = ("vfx", "music", "continuity", "titles", "script")
#: A tab that hasn't said it's here for this long has gone.
STALE_S = 30
#: A tab in the background beats less often (browsers slow its timers to
#: about once a minute), so it's given longer before it counts as gone.
STALE_AWAY_S = 150
#: Away this long (tab in the background, or nothing touched), and the
#: badge goes; it comes back the moment they return to the page.
AWAY_DROP_S = 15 * 60
STREAM_MAX_S = 3600
COLORS = ["#f97316", "#22c55e", "#3b82f6", "#a855f7", "#ec4899", "#14b8a6", "#eab308", "#ef4444", "#06b6d4", "#84cc16"]


def room_of(kind: str, project_id, asset_id=None) -> str:
    return f"{kind}:{asset_id or project_id}"


def _who_key(room: str) -> str:
    return f"collab:who:{room}"


def _presence_channel(room: str) -> str:
    return f"collab:p:{room}"


def changes_channel(kind: str, project_id) -> str:
    return f"collab:c:{kind}:{project_id}"


def color_for(seed: str) -> str:
    return COLORS[int(hashlib.sha1(seed.encode()).hexdigest(), 16) % len(COLORS)]


def _sync_redis():
    from ..services.event_service import _get_sync_redis
    return _get_sync_redis()


def changed(project_id, *kinds: str, extra: Optional[dict] = None) -> None:
    """Tell open tracker pages of the project to fetch again. Best effort."""
    try:
        r = _sync_redis()
        for k in kinds:
            r.publish(changes_channel(k, project_id), json.dumps({"kind": k, "at": time.time(), **(extra or {})}))
    except Exception:  # noqa: BLE001
        log.debug("collab publish failed", exc_info=True)


def people(room: str) -> list[dict]:
    """Who's in the room, dropping tabs that went quiet."""
    r = _sync_redis()
    now = time.time()
    out = []
    for client, raw in (r.hgetall(_who_key(room)) or {}).items():
        try:
            p = json.loads(raw)
        except ValueError:
            continue
        away = p.get("active") is False
        if now - float(p.get("at") or 0) > (STALE_AWAY_S if away else STALE_S):
            r.hdel(_who_key(room), client)
            continue
        if away and now - float(p.get("away_since") or now) > AWAY_DROP_S:
            continue  # kept, so coming back is quiet; just not shown
        out.append(p)
    out.sort(key=lambda p: p.get("joined") or 0)
    return out


def _announce(room: str) -> None:
    try:
        _sync_redis().publish(_presence_channel(room), json.dumps({"people": people(room)}))
    except Exception:  # noqa: BLE001
        log.debug("collab presence publish failed", exc_info=True)


def here(room: str, client: str, name: str, seed: str, focus: Optional[str], guest: bool, can_edit: bool,
         who: Optional[str] = None, active: bool = True) -> None:
    """Note a tab as here. `who` is the person behind it (the same for each
    of their tabs, so pages show them once); `active`, whether they're on the
    tab now (it's in front and they've done something lately)."""
    r = _sync_redis()
    key = _who_key(room)
    prev = r.hget(key, client)
    old = json.loads(prev) if prev else {}
    joined = old.get("joined") or time.time()
    entry = {"client": client, "who": who or f"c:{client}", "name": name[:80], "color": color_for(seed),
             "focus": (focus or None) and focus[:200], "active": bool(active),
             "guest": guest, "can_edit": can_edit, "at": time.time(), "joined": joined}
    if not active:
        entry["away_since"] = old.get("away_since") if old.get("active") is False and old.get("away_since") else time.time()
    r.hset(key, client, json.dumps(entry))
    r.expire(key, 3600)
    if not prev or old.get("focus") != entry["focus"] or old.get("active", True) != entry["active"]:
        _announce(room)


def project_owner(db: Session, project_id) -> Optional[dict]:
    """The project's owner as a presence badge: shown on its tracker pages
    whether or not they're there (greyed when not)."""
    try:
        from ..models.project import Project, ProjectMember
        row = (db.query(User).join(ProjectMember, ProjectMember.user_id == User.id)
               .filter(ProjectMember.project_id == project_id, ProjectMember.role == ProjectRole.owner,
                       ProjectMember.deleted_at.is_(None))
               .order_by(ProjectMember.invited_at).first())
        if row is None:
            proj = db.query(Project).filter(Project.id == project_id).first()
            row = db.query(User).filter(User.id == proj.created_by).first() if proj is not None else None
        if row is None or not isinstance(getattr(row, "id", None), uuid.UUID):
            return None
        return {"who": f"u:{row.id}", "name": (row.name or row.email or "Owner")[:80], "color": color_for(str(row.id))}
    except Exception:  # noqa: BLE001 - the badge is a nicety
        return None


def guest_who(me, session: Optional[str], client: str) -> str:
    """A guest is the same person in every tab: by their name on the link,
    else by their browser's link session, else just this tab."""
    if me is not None:
        return f"g:{me.id}"
    if session:
        return "s:" + hashlib.sha1(session.encode()).hexdigest()[:16]
    return f"c:{client}"


def leave(room: str, client: str) -> None:
    try:
        if _sync_redis().hdel(_who_key(room), client):
            _announce(room)
    except Exception:  # noqa: BLE001
        pass


async def _stream(room: str, kind: str, project_id: str, client: str):
    """SSE: the people in the room now and as they change, and "changed" when
    the tracker's data does."""
    from ..services.event_service import _get_redis

    r = _get_redis()
    pubsub = r.pubsub()
    await pubsub.subscribe(_presence_channel(room), changes_channel(kind, project_id))
    started = time.monotonic()
    try:
        ppl = await asyncio.to_thread(people, room)
        yield f"event: presence\ndata: {json.dumps({'people': ppl})}\n\n"
        while time.monotonic() - started < STREAM_MAX_S:
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=15)
            if msg is None:
                yield ": keepalive\n\n"
                continue
            channel = msg.get("channel")
            data = msg.get("data")
            if channel == _presence_channel(room):
                yield f"event: presence\ndata: {data}\n\n"
            else:
                yield f"event: changed\ndata: {data}\n\n"
    finally:
        try:
            await pubsub.unsubscribe()
            await pubsub.aclose()
        except Exception:  # noqa: BLE001
            pass
        await asyncio.to_thread(leave, room, client)


def _sse(gen) -> StreamingResponse:
    return StreamingResponse(gen, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"})


def _check_kind(kind: str) -> None:
    if kind not in KINDS:
        raise HTTPException(status_code=404, detail="Unknown tracker")


def _client(client: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", client or ""):
        raise HTTPException(status_code=422, detail="Bad client id")
    return client


def _member_room(db: Session, user: User, kind: str, project_id: uuid.UUID, asset_id: Optional[uuid.UUID]) -> str:
    _check_kind(kind)
    require_project_role(db, project_id, user, ProjectRole.viewer)
    if kind == "script":
        # A screenplay's room: asset_id is the screenplay's id.
        from ..models.screenplay import Screenplay
        sp = db.query(Screenplay).filter(Screenplay.id == asset_id, Screenplay.deleted_at.is_(None)).first() if asset_id else None
        if sp is None or sp.project_id != project_id:
            raise HTTPException(status_code=404, detail="Not found")
        return room_of(kind, project_id, asset_id)
    if asset_id is not None:
        a = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
        if a is None or a.project_id != project_id:
            raise HTTPException(status_code=404, detail="Not found")
    return room_of(kind, project_id, asset_id if kind != "titles" else None)


# --- project members ----------------------------------------------------------

@router.get("/collab/{kind}/{project_id}/stream")
async def member_stream(
    kind: str, project_id: uuid.UUID, client: str = Query(...), asset_id: Optional[uuid.UUID] = Query(None),
    token: str = Query(..., max_length=4000),
):
    """EventSource can't send headers, so the access token comes as `token`."""
    _client(client)
    payload = decode_token(token)
    if not payload or payload.get("type") != "access":
        raise HTTPException(status_code=403, detail="Not authenticated")

    def check() -> str:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == uuid.UUID(str(payload["sub"]))).first()
            if user is None:
                raise HTTPException(status_code=403, detail="Not authenticated")
            return _member_room(db, user, kind, project_id, asset_id)
        finally:
            db.close()

    room = await asyncio.to_thread(check)
    return _sse(_stream(room, kind, str(project_id), client))


class Presence(BaseModel):
    client: str = Field(min_length=6, max_length=64)
    asset_id: Optional[uuid.UUID] = None
    #: The cell they're in ("<row>:<column>"), or None.
    focus: Optional[str] = Field(default=None, max_length=200)
    #: On the tab now (in front, and they've done something lately).
    active: bool = True


@router.post("/collab/{kind}/{project_id}/presence")
def member_presence(
    kind: str, project_id: uuid.UUID, body: Presence,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    room = _member_room(db, current_user, kind, project_id, body.asset_id)
    member = require_project_role(db, project_id, current_user, ProjectRole.viewer)
    role = getattr(getattr(member, "role", None), "value", getattr(member, "role", ""))
    try:
        who = f"u:{current_user.id}"
        here(room, _client(body.client), current_user.name or current_user.email, str(current_user.id), body.focus,
             guest=False, can_edit=role in ("owner", "editor"), who=who, active=body.active)
        return {"people": people(room), "you": who, "room": room, "owner": project_owner(db, project_id)}
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001 - no Redis: nobody shown, nothing broken
        return {"people": []}


@router.post("/collab/leave")
async def collab_leave(request: Request):
    """sendBeacon on closing the tab: {"room", "client"}. Harmless if wrong."""
    try:
        body = json.loads((await request.body()) or b"{}")
        room, client = str(body.get("room") or ""), _client(str(body.get("client") or ""))
        if re.fullmatch(r"(vfx|music|continuity|titles|script):[0-9a-f-]{36}", room):
            await asyncio.to_thread(leave, room, client)
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True}


# --- tracker-link guests ------------------------------------------------------

def _guest_room(db: Session, token: str, session: Optional[str], kind: str):
    from . import tracker_links as tl

    _check_kind(kind)
    if kind == "script":
        raise HTTPException(status_code=404, detail="Not on this link")
    link, me = tl._viewer(db, token, session)
    on = {"vfx": link.include_vfx, "music": link.include_music, "titles": link.include_titles,
          "continuity": bool(getattr(link, "include_continuity", False))}[kind]
    if not on:
        raise HTTPException(status_code=404, detail="Not on this link")
    asset = tl._cut_asset(db, link) if kind != "titles" else None
    if kind != "titles" and asset is None:
        raise HTTPException(status_code=404, detail="No cut yet")
    return link, me, room_of(kind, link.project_id, asset.id if asset else None)


@router.get("/tl/{token}/collab/{kind}/stream")
async def guest_stream(kind: str, token: str, client: str = Query(...), session: Optional[str] = Query(None, max_length=200)):
    _client(client)

    def check():
        db = SessionLocal()
        try:
            link, _me, room = _guest_room(db, token, session, kind)
            return room, str(link.project_id)
        finally:
            db.close()

    room, project_id = await asyncio.to_thread(check)
    return _sse(_stream(room, kind, project_id, client))


class GuestPresence(BaseModel):
    client: str = Field(min_length=6, max_length=64)
    focus: Optional[str] = Field(default=None, max_length=200)
    active: bool = True


@router.post("/tl/{token}/collab/{kind}/presence")
def guest_presence(
    kind: str, token: str, body: GuestPresence,
    db: Session = Depends(get_db), x_tracker_session: Optional[str] = Header(default=None),
):
    link, me, room = _guest_room(db, token, x_tracker_session, kind)
    name = f"{me.name} (guest)" if me is not None else "Guest"
    try:
        client = _client(body.client)
        who = guest_who(me, x_tracker_session, client)
        here(room, client, name, str(me.id) if me is not None else who, body.focus,
             guest=True, can_edit=bool(me is not None and me.can_edit and link.edit_enabled), who=who, active=body.active)
        return {"people": people(room), "you": who, "room": room, "owner": project_owner(db, link.project_id)}
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001
        return {"people": []}


# --- telling pages that something changed ---------------------------------------

#: (method regex, path regex, kinds, how to find the project): edits that
#: change what a tracker shows.
_ROUTES = [
    (r"/assets/(?P<asset>[0-9a-f-]{36})/(edit-import|edit-import/tracks)$", ("vfx", "music", "continuity")),
    (r"/assets/(?P<asset>[0-9a-f-]{36})/(music-hidden|cues/[^/]+)$", ("music",)),
    (r"/assets/(?P<asset>[0-9a-f-]{36})/(vfx-hidden|frame-offset|vfx-previews)$", ("vfx",)),
    (r"/assets/(?P<asset>[0-9a-f-]{36})/continuity/(build|rows)$", ("continuity",)),
    (r"/projects/(?P<project>[0-9a-f-]{36})/(vfx/[^/]+|vfx-settings)$", ("vfx",)),
    (r"/projects/(?P<project>[0-9a-f-]{36})/titles(/import|/versions/[^/]+/restore)?$", ("titles",)),
    (r"/tl/(?P<token>[^/]+)/vfx/[^/]+$", ("vfx",)),
    (r"/tl/(?P<token>[^/]+)/cues/[^/]+$", ("music",)),
    (r"/tl/(?P<token>[^/]+)/titles$", ("titles",)),
]
_COMPILED = [(re.compile(p), k) for p, k in _ROUTES]


def _project_for(groups: dict) -> Optional[str]:
    if groups.get("project"):
        return groups["project"]
    db = SessionLocal()
    try:
        if groups.get("asset"):
            a = db.query(Asset.project_id).filter(Asset.id == uuid.UUID(groups["asset"])).first()
            return str(a[0]) if a else None
        if groups.get("token"):
            from ..models.tracker_link import TrackerLink
            link = db.query(TrackerLink.project_id).filter(TrackerLink.token == groups["token"]).first()
            return str(link[0]) if link else None
    except Exception:  # noqa: BLE001
        return None
    finally:
        db.close()
    return None


def _publish_for(path: str) -> None:
    for rx, kinds in _COMPILED:
        m = rx.search(path)
        if m:
            pid = _project_for(m.groupdict())
            if pid:
                changed(pid, *kinds)
            return


class CollabMiddleware:
    """After a successful edit to a tracker, tell its open pages. Pure ASGI,
    so streaming responses pass through untouched."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") not in ("POST", "PUT", "PATCH", "DELETE"):
            return await self.app(scope, receive, send)
        path = scope.get("path") or ""
        if not any(rx.search(path) for rx, _ in _COMPILED):
            return await self.app(scope, receive, send)
        status = {"code": 500}

        async def wrapped(message):
            if message.get("type") == "http.response.start":
                status["code"] = message.get("status", 500)
            await send(message)

        await self.app(scope, receive, wrapped)
        if status["code"] < 400:
            try:
                await asyncio.to_thread(_publish_for, path)
            except Exception:  # noqa: BLE001
                pass
