"""Chat (fork): project channels, direct messages, and outside people in one
channel by invite link. See models/chat.py.

Live updates go over the same Redis + Server-Sent Events bus as the rest of
the app: every person on the server has a stream of their own chat events
(/events/chat), and each channel has one for its outside guests. Messages are
in Postgres, so nothing is lost when a stream drops; a client that reconnects
reloads what it missed.
"""
from __future__ import annotations

import asyncio
import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, UploadFile, status
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import settings
from ..database import SessionLocal, get_db
from ..middleware.auth import get_current_user, optional_bearer_scheme
from ..models.chat import ChatChannel, ChatGuest, ChatInvite, ChatMember, ChatMessage, ChatReaction
from ..models.project import Project, ProjectMember, ProjectRole
from ..models.user import User, UserStatus
from ..services.event_service import event_stream, publish_sync
from ..services.permissions import require_project_role
from .collab import color_for

router = APIRouter(tags=["chat"])

PAGE = 60
#: Biggest file a message can carry.
MAX_FILE = 2 * 1024 ** 3
#: Shown in the chat as they are; anything else only downloads (never shown
#: by the browser, so an uploaded page can't run).
INLINE = {"image/png", "image/jpeg", "image/gif", "image/webp", "audio/mpeg", "audio/wav", "audio/x-wav",
          "audio/mp4", "audio/aac", "audio/ogg", "audio/flac", "video/mp4", "video/quicktime", "video/webm",
          "application/pdf"}
EMOJI = {"👍", "❤️", "😂", "🎉", "👀", "✅", "🔥", "🙏", "😮", "👏"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


# ── Who may see what ───────────────────────────────────────────────────────


def _project_ids(db: Session, user: User) -> list[uuid.UUID]:
    """Projects (not workspaces) this person is a member of."""
    rows = (db.query(ProjectMember.project_id).join(Project, Project.id == ProjectMember.project_id)
            .filter(ProjectMember.user_id == user.id, ProjectMember.deleted_at.is_(None),
                    Project.deleted_at.is_(None), Project.workspace_of.is_(None)).all())
    return [r[0] for r in rows]


def _channel(db: Session, cid: uuid.UUID, user: User) -> ChatChannel:
    ch = db.query(ChatChannel).filter(ChatChannel.id == cid, ChatChannel.archived_at.is_(None)).first()
    if not isinstance(ch, ChatChannel):
        raise HTTPException(status_code=404, detail="That chat isn't here")
    if ch.kind == "dm":
        if not db.query(ChatMember).filter(ChatMember.channel_id == ch.id, ChatMember.user_id == user.id).first():
            raise HTTPException(status_code=404, detail="That chat isn't here")
    else:
        require_project_role(db, ch.project_id, user, ProjectRole.viewer)
    return ch


def _audience(db: Session, ch: ChatChannel) -> list[uuid.UUID]:
    """The people (with accounts) a channel's events go to."""
    if ch.kind == "dm":
        return [r[0] for r in db.query(ChatMember.user_id).filter(ChatMember.channel_id == ch.id).all()]
    return [r[0] for r in db.query(ProjectMember.user_id).filter(
        ProjectMember.project_id == ch.project_id, ProjectMember.deleted_at.is_(None)).all()]


def _tell(db: Session, ch: ChatChannel, payload: dict) -> None:
    """Everyone in the channel, and its guests' stream."""
    payload = {**payload, "channel_id": str(ch.id), "dm": ch.kind == "dm"}
    for uid in _audience(db, ch):
        publish_sync(f"chat-user:{uid}", "chat", payload)
    publish_sync(f"chat-ch:{ch.id}", "chat", payload)


# ── Shapes ─────────────────────────────────────────────────────────────────


def _people(db: Session, msgs: list[ChatMessage]) -> tuple[dict, dict]:
    uids = {m.user_id for m in msgs if m.user_id}
    gids = {m.guest_id for m in msgs if m.guest_id}
    users = {u.id: u for u in db.query(User).filter(User.id.in_(uids)).all()} if uids else {}
    guests = {g.id: g for g in db.query(ChatGuest).filter(ChatGuest.id.in_(gids)).all()} if gids else {}
    return users, guests


def _author(m: ChatMessage, users: dict, guests: dict) -> dict:
    if m.user_id and m.user_id in users:
        u = users[m.user_id]
        return {"who": f"u:{u.id}", "name": u.name or u.email, "color": color_for(str(u.id)), "guest": False}
    if m.guest_id and m.guest_id in guests:
        g = guests[m.guest_id]
        return {"who": f"g:{g.id}", "name": g.name, "color": color_for(str(g.id)), "guest": True}
    return {"who": "", "name": "Someone", "color": "#888", "guest": False}


def _messages(db: Session, msgs: list[ChatMessage]) -> list[dict]:
    users, guests = _people(db, msgs)
    ids = [m.id for m in msgs]
    reacts: dict = {}
    if ids:
        for r in db.query(ChatReaction).filter(ChatReaction.message_id.in_(ids)).all():
            reacts.setdefault(r.message_id, {}).setdefault(r.emoji, []).append(r.who)
    # Threads under these messages: how many replies, and the latest (fork).
    replies: dict = {}
    if ids:
        for tid, n, last in (db.query(ChatMessage.thread_id, func.count(ChatMessage.id), func.max(ChatMessage.created_at))
                             .filter(ChatMessage.thread_id.in_(ids), ChatMessage.deleted_at.is_(None))
                             .group_by(ChatMessage.thread_id).all()):
            replies[tid] = (int(n), last)
    out = []
    for m in msgs:
        gone = m.deleted_at is not None
        n, last = replies.get(m.id, (0, None))
        out.append({
            "id": str(m.id), "channel_id": str(m.channel_id), "author": _author(m, users, guests),
            "body": "" if gone else m.body, "deleted": gone,
            "mentions": [] if gone else list((m.data or {}).get("mentions") or []),
            "attachments": [] if gone else [_attachment_out(a) for a in (m.data or {}).get("attachments") or []],
            "created_at": m.created_at.isoformat() if m.created_at else _now().isoformat(),
            "edited": m.edited_at is not None,
            "reactions": [{"emoji": e, "who": w} for e, w in reacts.get(m.id, {}).items()],
            "thread_id": str(m.thread_id) if getattr(m, "thread_id", None) else None,
            "replies": n, "last_reply_at": last.isoformat() if last else None,
            "pinned": getattr(m, "pinned_at", None) is not None,
        })
    return out


def _attachment_out(a: dict) -> dict:
    """An attachment as a client shows it: a file with links that work for a
    while, or a project item to open in the app."""
    if a.get("type") == "file":
        from ..services.s3_service import generate_presigned_get_url

        mime = a.get("mime") or "application/octet-stream"
        inline = mime in INLINE
        try:
            view = generate_presigned_get_url(a["key"], expires_in=12 * 3600, response_content_type=mime if inline else "application/octet-stream")
            dl = generate_presigned_get_url(a["key"], expires_in=12 * 3600, download_filename=a.get("name") or "file",
                                            response_content_type="application/octet-stream")
        except Exception:  # noqa: BLE001 - no store: the name still shows
            view = dl = None
        return {"type": "file", "name": a.get("name"), "size": a.get("size"), "mime": mime,
                "url": view if inline else None, "download": dl}
    if a.get("type") == "moment":
        return {"type": "moment", "asset_id": a.get("asset_id"), "project_id": a.get("project_id"),
                "name": a.get("name"), "t": a.get("t"), "tc": a.get("tc"), "label": a.get("label")}
    return {"type": "asset", "asset_id": a.get("asset_id"), "project_id": a.get("project_id"),
            "name": a.get("name"), "asset_type": a.get("asset_type")}


def _attachments_in(db: Session, ch: ChatChannel, items: list["Attach"]) -> list[dict]:
    """What a sender attached, checked: files they uploaded to this channel,
    items of this channel's project."""
    from ..models.asset import Asset

    out = []
    for it in items[:10]:
        if it.type == "file":
            if not it.key or not it.key.startswith(f"chat/{ch.id}/"):
                raise HTTPException(status_code=422, detail="That file isn't this chat's")
            out.append({"type": "file", "key": it.key, "name": (it.name or "file")[:300], "size": it.size or 0,
                        "mime": (it.mime or "application/octet-stream")[:100]})
        elif it.type == "moment" and it.asset_id:
            # A moment in a cut: plays from there when clicked (fork).
            a = db.query(Asset).filter(Asset.id == it.asset_id, Asset.deleted_at.is_(None)).first()
            if not isinstance(a, Asset) or ch.project_id is None or a.project_id != ch.project_id:
                raise HTTPException(status_code=422, detail="That isn't in this project")
            out.append({"type": "moment", "asset_id": str(a.id), "project_id": str(a.project_id), "name": a.name,
                        "t": max(0.0, float(it.t or 0)), "tc": (it.tc or "")[:20], "label": (it.label or "")[:200]})
        elif it.type == "asset" and it.asset_id:
            a = db.query(Asset).filter(Asset.id == it.asset_id, Asset.deleted_at.is_(None)).first()
            if not isinstance(a, Asset) or ch.project_id is None or a.project_id != ch.project_id:
                raise HTTPException(status_code=422, detail="That isn't in this project")
            out.append({"type": "asset", "asset_id": str(a.id), "project_id": str(a.project_id), "name": a.name,
                        "asset_type": getattr(a.asset_type, "value", str(a.asset_type))})
    return out


def _store(ch: ChatChannel, file: UploadFile) -> dict:
    """A file someone attached, into the object store under this channel."""
    import re as _re

    from ..services.s3_service import _get_probe_client

    name = _re.sub(r"[^\w .()-]+", "_", file.filename or "file").strip()[:200] or "file"
    key = f"chat/{ch.id}/{uuid.uuid4()}/{name}"
    file.file.seek(0, 2)
    size = file.file.tell()
    file.file.seek(0)
    if size > MAX_FILE:
        raise HTTPException(status_code=413, detail="That file is over 2 GB")
    mime = (file.content_type or "application/octet-stream")[:100]
    try:
        _get_probe_client().upload_fileobj(file.file, settings.s3_bucket, key, ExtraArgs={"ContentType": mime})
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=502, detail="Couldn't store that file")
    return {"type": "file", "key": key, "name": name, "size": size, "mime": mime}


def _page(db: Session, ch: ChatChannel, before: Optional[uuid.UUID]) -> dict:
    q = db.query(ChatMessage).filter(ChatMessage.channel_id == ch.id, ChatMessage.thread_id.is_(None))
    if before:
        ref = db.query(ChatMessage).filter(ChatMessage.id == before).first()
        if isinstance(ref, ChatMessage):
            q = q.filter(ChatMessage.created_at < ref.created_at)
    rows = q.order_by(ChatMessage.created_at.desc()).limit(PAGE + 1).all()
    more = len(rows) > PAGE
    rows = list(reversed(rows[:PAGE]))
    return {"messages": _messages(db, rows), "more": more}


def _channel_info(db: Session, ch: ChatChannel, me: Optional[User]) -> dict:
    project = db.query(Project).filter(Project.id == ch.project_id).first() if ch.project_id else None
    members = []
    if ch.kind == "dm":
        uids = [r[0] for r in db.query(ChatMember.user_id).filter(ChatMember.channel_id == ch.id).all()]
    else:
        uids = _audience(db, ch)
    for u in db.query(User).filter(User.id.in_(uids)).all() if uids else []:
        members.append({"who": f"u:{u.id}", "id": str(u.id), "name": u.name or u.email, "color": color_for(str(u.id)), "guest": False})
    for g in db.query(ChatGuest).filter(ChatGuest.channel_id == ch.id, ChatGuest.removed_at.is_(None)).all():
        members.append({"who": f"g:{g.id}", "id": str(g.id), "name": g.name, "color": color_for(str(g.id)), "guest": True})
    others = [m for m in members if not me or m["who"] != f"u:{me.id}"]
    name = ch.name if ch.kind == "project" else ", ".join(m["name"] for m in others if not m["guest"]) or "Just you"
    return {
        "id": str(ch.id), "kind": ch.kind, "name": name, "topic": ch.topic,
        "project_id": str(ch.project_id) if ch.project_id else None,
        "project_name": project.name if isinstance(project, Project) else None,
        "members": sorted(members, key=lambda m: (m["guest"], m["name"].lower())),
    }


# ── Channels ───────────────────────────────────────────────────────────────


def _ensure_general(db: Session, project_ids: list[uuid.UUID]) -> None:
    have = {r[0] for r in db.query(ChatChannel.project_id).filter(
        ChatChannel.project_id.in_(project_ids), ChatChannel.name == "general").all()} if project_ids else set()
    missing = [p for p in project_ids if p not in have]
    for pid in missing:
        db.add(ChatChannel(project_id=pid, kind="project", name="general", topic=""))
    if missing:
        try:
            db.commit()
        except Exception:  # noqa: BLE001 - made by another request at the same moment
            db.rollback()


@router.get("/chat/channels")
def list_channels(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Your chats: each project's channels and your direct messages, with
    unread and @mention counts."""
    pids = _project_ids(db, current_user)
    _ensure_general(db, pids)
    chans = db.query(ChatChannel).filter(ChatChannel.archived_at.is_(None), ChatChannel.kind == "project",
                                         ChatChannel.project_id.in_(pids)).all() if pids else []
    dm_ids = [r[0] for r in db.query(ChatMember.channel_id).filter(ChatMember.user_id == current_user.id).all()]
    if dm_ids:
        chans += db.query(ChatChannel).filter(ChatChannel.id.in_(dm_ids), ChatChannel.kind == "dm",
                                              ChatChannel.archived_at.is_(None)).all()
    reads = {r.channel_id: r.last_read_at for r in db.query(ChatMember).filter(
        ChatMember.user_id == current_user.id, ChatMember.channel_id.in_([c.id for c in chans])).all()} if chans else {}
    names = {p.id: p.name for p in db.query(Project).filter(Project.id.in_(pids)).all()} if pids else {}
    out = []
    for ch in chans:
        since = reads.get(ch.id)
        q = db.query(ChatMessage).filter(ChatMessage.channel_id == ch.id, ChatMessage.deleted_at.is_(None),
                                         (ChatMessage.user_id.is_(None)) | (ChatMessage.user_id != current_user.id))
        if since is not None:
            q = q.filter(ChatMessage.created_at > since)
        unread = q.count() if (since is not None or ch.last_message_at) else 0
        mentions = q.filter(ChatMessage.data.contains({"mentions": [str(current_user.id)]})).count() if unread else 0
        row = {"id": str(ch.id), "kind": ch.kind, "name": ch.name, "topic": ch.topic,
               "project_id": str(ch.project_id) if ch.project_id else None,
               "project_name": names.get(ch.project_id), "unread": unread, "mentions": mentions,
               "last_message_at": ch.last_message_at.isoformat() if ch.last_message_at else None}
        if ch.kind == "dm":
            row["name"] = _channel_info(db, ch, current_user)["name"]
            # A direct message counts every message as calling you.
            row["mentions"] = unread
        out.append(row)
    out.sort(key=lambda r: (r["kind"] != "project", (r["project_name"] or "").lower(), r["name"] != "general", r["name"].lower()))
    return out


@router.get("/chat/channels/{cid}")
def get_channel(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    info = _channel_info(db, ch, current_user)
    can_manage = ch.kind == "project" and _role_at_least(db, ch.project_id, current_user, ProjectRole.editor)
    return {**info, "can_manage": can_manage, "me": f"u:{current_user.id}"}


def _role_at_least(db: Session, project_id, user: User, role: ProjectRole) -> bool:
    try:
        require_project_role(db, project_id, user, role)
        return True
    except HTTPException:
        return False


@router.get("/projects/{project_id}/chat")
def project_chat(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """A project's #general (made if it isn't there yet)."""
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    _ensure_general(db, [project_id])
    ch = db.query(ChatChannel).filter(ChatChannel.project_id == project_id, ChatChannel.name == "general").first()
    return {"id": str(ch.id)}


class NewChannel(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    topic: str = Field(default="", max_length=300)


def _slug(name: str) -> str:
    s = "-".join("".join(c if c.isalnum() else " " for c in name.lower()).split())
    return s[:60] or "channel"


@router.post("/projects/{project_id}/chat/channels", status_code=201)
def new_channel(project_id: uuid.UUID, body: NewChannel, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    name = _slug(body.name)
    if db.query(ChatChannel).filter(ChatChannel.project_id == project_id, ChatChannel.name == name).first():
        raise HTTPException(status_code=409, detail=f"#{name} is already there")
    ch = ChatChannel(project_id=project_id, kind="project", name=name, topic=body.topic.strip(), created_by=current_user.id)
    db.add(ch)
    db.commit()
    _tell(db, ch, {"kind": "channel"})
    return {"id": str(ch.id), "name": name}


class EditChannel(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=60)
    topic: Optional[str] = Field(default=None, max_length=300)


@router.patch("/chat/channels/{cid}")
def edit_channel(cid: uuid.UUID, body: EditChannel, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    if ch.kind == "project":
        require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    if body.name is not None and ch.kind == "project" and ch.name != "general":
        ch.name = _slug(body.name)
    if body.topic is not None:
        ch.topic = body.topic.strip()
    db.commit()
    _tell(db, ch, {"kind": "channel"})
    return {"ok": True}


@router.delete("/chat/channels/{cid}", status_code=204)
def archive_channel(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    if ch.kind != "project" or ch.name == "general":
        raise HTTPException(status_code=400, detail="That chat can't be archived")
    require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    ch.archived_at = _now()
    db.commit()
    _tell(db, ch, {"kind": "channel"})


@router.get("/chat/people")
def people(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Everyone with an account on this server, to message."""
    rows = db.query(User).filter(User.deleted_at.is_(None), User.status == UserStatus.active).order_by(func.lower(User.name)).all()
    return [{"id": str(u.id), "name": u.name or u.email, "email": u.email, "color": color_for(str(u.id))}
            for u in rows if u.id != current_user.id]


class NewDm(BaseModel):
    user_ids: list[uuid.UUID] = Field(min_length=1, max_length=12)


@router.post("/chat/dm")
def open_dm(body: NewDm, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """A direct message with these people: the one you already have, or new."""
    want = {current_user.id, *body.user_ids}
    found = db.query(User.id).filter(User.id.in_(want), User.deleted_at.is_(None)).all()
    if len(found) != len(want):
        raise HTTPException(status_code=404, detail="Someone there isn't on this server")
    mine = [r[0] for r in db.query(ChatMember.channel_id).join(ChatChannel, ChatChannel.id == ChatMember.channel_id)
            .filter(ChatMember.user_id == current_user.id, ChatChannel.kind == "dm").all()]
    for cid in mine:
        members = {r[0] for r in db.query(ChatMember.user_id).filter(ChatMember.channel_id == cid).all()}
        if members == want:
            return {"id": str(cid)}
    ch = ChatChannel(kind="dm", name="dm", project_id=None, created_by=current_user.id)
    db.add(ch)
    db.flush()
    for uid in want:
        db.add(ChatMember(channel_id=ch.id, user_id=uid))
    db.commit()
    return {"id": str(ch.id)}


# ── Messages ───────────────────────────────────────────────────────────────


@router.get("/chat/channels/{cid}/messages")
def list_messages(cid: uuid.UUID, before: Optional[uuid.UUID] = None, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    return _page(db, _channel(db, cid, current_user), before)


class Attach(BaseModel):
    type: str = Field(pattern="^(file|asset|moment)$")
    #: A moment: seconds into the cut, its timecode as shown, what it is.
    t: Optional[float] = None
    tc: Optional[str] = Field(default=None, max_length=20)
    label: Optional[str] = Field(default=None, max_length=200)
    key: Optional[str] = Field(default=None, max_length=600)
    name: Optional[str] = Field(default=None, max_length=300)
    size: Optional[int] = None
    mime: Optional[str] = Field(default=None, max_length=100)
    asset_id: Optional[uuid.UUID] = None


class NewMessage(BaseModel):
    body: str = Field(default="", max_length=8000)
    attachments: list[Attach] = Field(default_factory=list, max_length=10)
    #: User ids picked with @ in the composer.
    mentions: list[str] = Field(default_factory=list, max_length=50)
    #: Reply in this message's thread (fork).
    thread_id: Optional[uuid.UUID] = None


def _post(db: Session, ch: ChatChannel, body: NewMessage, user: Optional[User] = None,
          guest: Optional[ChatGuest] = None) -> dict:
    text = body.body.strip()
    parent = None
    if body.thread_id is not None:
        parent = db.query(ChatMessage).filter(ChatMessage.id == body.thread_id).first()
        if not isinstance(parent, ChatMessage) or parent.channel_id != ch.id or parent.deleted_at is not None:
            raise HTTPException(status_code=404, detail="That message isn't here")
        if parent.thread_id is not None:  # a reply to a reply goes in the same thread
            parent = db.query(ChatMessage).filter(ChatMessage.id == parent.thread_id).first()
    if guest is not None and any(a.type != "file" for a in body.attachments):
        raise HTTPException(status_code=403, detail="Guests can attach files only")
    attached = _attachments_in(db, ch, body.attachments)
    if not text and not attached:
        raise HTTPException(status_code=422, detail="Nothing to send")
    allowed = {str(u) for u in _audience(db, ch)}
    mentions = [m for m in dict.fromkeys(body.mentions) if m in allowed]
    data: dict = {}
    if mentions:
        data["mentions"] = mentions
    if attached:
        data["attachments"] = attached
    m = ChatMessage(channel_id=ch.id, user_id=user.id if user else None, guest_id=guest.id if guest else None,
                    body=text, data=data, created_at=_now(), thread_id=parent.id if parent is not None else None)
    db.add(m)
    ch.last_message_at = m.created_at
    if user is not None:
        _mark_read(db, ch, user, m.created_at)
    elif guest is not None:
        guest.last_read_at = m.created_at
    db.commit()
    out = _messages(db, [m])[0]
    _tell(db, ch, {"kind": "message", "message": out})
    if parent is not None:  # the thread's count, for its starter in the channel
        _tell(db, ch, {"kind": "edit", "message": _messages(db, [parent])[0]})
    _push_message(db, ch, m, out, mentions, parent, user)
    for uid in mentions:  # an email if they haven't seen it in a few minutes
        if user is not None and uid == str(user.id):
            continue
        try:
            from ..tasks.email_tasks import send_chat_mention_email
            send_chat_mention_email.apply_async(args=[str(m.id), uid], countdown=180)
        except Exception:  # noqa: BLE001 - no queue: the in-app ping still shows
            pass
    return out


@router.post("/chat/channels/{cid}/messages", status_code=201)
def send(cid: uuid.UUID, body: NewMessage, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _post(db, _channel(db, cid, current_user), body, user=current_user)


@router.post("/chat/channels/{cid}/files", status_code=201)
def upload_file(cid: uuid.UUID, file: UploadFile = File(...), db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    """A file to attach to your next message here."""
    return _store(_channel(db, cid, current_user), file)


@router.get("/projects/{project_id}/chat/items")
def project_items(project_id: uuid.UUID, q: str = "", db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    """Things in the project to attach: newest first, or matching `q`."""
    from ..models.asset import Asset

    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    query = db.query(Asset).filter(Asset.project_id == project_id, Asset.deleted_at.is_(None))
    if q.strip():
        query = query.filter(Asset.name.ilike(f"%{q.strip()[:100]}%"))
    rows = query.order_by(Asset.created_at.desc()).limit(40).all()
    return [{"id": str(a.id), "name": a.name, "asset_type": getattr(a.asset_type, "value", str(a.asset_type))} for a in rows]


class EditMessage(BaseModel):
    body: str = Field(min_length=1, max_length=8000)


def _own(db: Session, mid: uuid.UUID, who: str) -> tuple[ChatMessage, ChatChannel]:
    m = db.query(ChatMessage).filter(ChatMessage.id == mid, ChatMessage.deleted_at.is_(None)).first()
    if not isinstance(m, ChatMessage):
        raise HTTPException(status_code=404, detail="That message is gone")
    mine = (m.user_id and who == f"u:{m.user_id}") or (m.guest_id and who == f"g:{m.guest_id}")
    if not mine:
        raise HTTPException(status_code=403, detail="Only who wrote it can change it")
    ch = db.query(ChatChannel).filter(ChatChannel.id == m.channel_id).first()
    return m, ch


@router.patch("/chat/messages/{mid}")
def edit_message(mid: uuid.UUID, body: EditMessage, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m, ch = _own(db, mid, f"u:{current_user.id}")
    _channel(db, ch.id, current_user)
    return _edit(db, m, ch, body)


def _edit(db: Session, m: ChatMessage, ch: ChatChannel, body: EditMessage) -> dict:
    m.body = body.body.strip()
    m.edited_at = _now()
    db.commit()
    out = _messages(db, [m])[0]
    _tell(db, ch, {"kind": "edit", "message": out})
    return out


@router.delete("/chat/messages/{mid}", status_code=204)
def delete_message(mid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m, ch = _own(db, mid, f"u:{current_user.id}")
    _channel(db, ch.id, current_user)
    _delete(db, m, ch)


def _delete(db: Session, m: ChatMessage, ch: ChatChannel) -> None:
    m.deleted_at = _now()
    db.commit()
    _tell(db, ch, {"kind": "edit", "message": _messages(db, [m])[0]})


class React(BaseModel):
    emoji: str = Field(min_length=1, max_length=16)


def _react(db: Session, mid: uuid.UUID, who: str, emoji: str, on: bool, channel_check) -> dict:
    if emoji not in EMOJI:
        raise HTTPException(status_code=422, detail="Not one of the reactions")
    m = db.query(ChatMessage).filter(ChatMessage.id == mid, ChatMessage.deleted_at.is_(None)).first()
    if not isinstance(m, ChatMessage):
        raise HTTPException(status_code=404, detail="That message is gone")
    ch = channel_check(m.channel_id)
    have = db.query(ChatReaction).filter(ChatReaction.message_id == m.id, ChatReaction.who == who, ChatReaction.emoji == emoji).first()
    if on and not have:
        db.add(ChatReaction(message_id=m.id, who=who, emoji=emoji))
    elif not on and have:
        db.delete(have)
    db.commit()
    out = _messages(db, [m])[0]
    _tell(db, ch, {"kind": "edit", "message": out})
    return out


@router.post("/chat/messages/{mid}/reactions")
def add_reaction(mid: uuid.UUID, body: React, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _react(db, mid, f"u:{current_user.id}", body.emoji, True, lambda cid: _channel(db, cid, current_user))


@router.delete("/chat/messages/{mid}/reactions")
def remove_reaction(mid: uuid.UUID, emoji: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _react(db, mid, f"u:{current_user.id}", emoji, False, lambda cid: _channel(db, cid, current_user))


def _mark_read(db: Session, ch: ChatChannel, user: User, at: datetime) -> None:
    row = db.query(ChatMember).filter(ChatMember.channel_id == ch.id, ChatMember.user_id == user.id).first()
    if not isinstance(row, ChatMember):
        row = ChatMember(channel_id=ch.id, user_id=user.id)
        db.add(row)
    if row.last_read_at is None or row.last_read_at < at:
        row.last_read_at = at


@router.post("/chat/channels/{cid}/read", status_code=204)
def mark_read(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    _mark_read(db, ch, current_user, _now())
    db.commit()
    publish_sync(f"chat-user:{current_user.id}", "chat", {"kind": "read", "channel_id": str(ch.id)})


@router.post("/chat/channels/{cid}/typing", status_code=204)
def typing(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    _tell(db, ch, {"kind": "typing", "who": f"u:{current_user.id}", "name": current_user.name or current_user.email})


# ── Invites and outside people ─────────────────────────────────────────────


def _invite_row(i: ChatInvite, guests: int) -> dict:
    return {"id": str(i.id), "token": i.token, "label": i.label, "guests": guests,
            "created_at": i.created_at.isoformat() if i.created_at else None}


@router.get("/chat/channels/{cid}/invites")
def list_invites(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    if ch.kind != "project":
        return {"invites": [], "guests": []}
    require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    invites = db.query(ChatInvite).filter(ChatInvite.channel_id == ch.id, ChatInvite.revoked_at.is_(None)).all()
    guests = db.query(ChatGuest).filter(ChatGuest.channel_id == ch.id, ChatGuest.removed_at.is_(None)).all()
    counts: dict = {}
    for g in guests:
        counts[g.invite_id] = counts.get(g.invite_id, 0) + 1
    return {"invites": [_invite_row(i, counts.get(i.id, 0)) for i in invites],
            "guests": [{"id": str(g.id), "name": g.name, "email": g.email} for g in guests]}


class NewInvite(BaseModel):
    label: str = Field(default="", max_length=120)


@router.post("/chat/channels/{cid}/invites", status_code=201)
def new_invite(cid: uuid.UUID, body: NewInvite, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    if ch.kind != "project":
        raise HTTPException(status_code=400, detail="Outside people can join a project's channels only")
    require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    i = ChatInvite(channel_id=ch.id, token=secrets.token_urlsafe(24), label=body.label.strip(), created_by=current_user.id)
    db.add(i)
    db.commit()
    return _invite_row(i, 0)


@router.delete("/chat/invites/{iid}", status_code=204)
def revoke_invite(iid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    i = db.query(ChatInvite).filter(ChatInvite.id == iid).first()
    if not isinstance(i, ChatInvite):
        raise HTTPException(status_code=404, detail="That invite is gone")
    ch = _channel(db, i.channel_id, current_user)
    require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    i.revoked_at = _now()
    # Its guests go too.
    for g in db.query(ChatGuest).filter(ChatGuest.invite_id == i.id, ChatGuest.removed_at.is_(None)).all():
        g.removed_at = _now()
    db.commit()
    _tell(db, ch, {"kind": "channel"})


@router.delete("/chat/guests/{gid}", status_code=204)
def remove_guest(gid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    g = db.query(ChatGuest).filter(ChatGuest.id == gid).first()
    if not isinstance(g, ChatGuest):
        raise HTTPException(status_code=404, detail="Not here")
    ch = _channel(db, g.channel_id, current_user)
    require_project_role(db, ch.project_id, current_user, ProjectRole.editor)
    g.removed_at = _now()
    db.commit()
    _tell(db, ch, {"kind": "channel"})


def _invite(db: Session, token: str) -> tuple[ChatInvite, ChatChannel]:
    i = db.query(ChatInvite).filter(ChatInvite.token == token, ChatInvite.revoked_at.is_(None)).first()
    ch = db.query(ChatChannel).filter(ChatChannel.id == i.channel_id, ChatChannel.archived_at.is_(None)).first() \
        if isinstance(i, ChatInvite) else None
    if not isinstance(ch, ChatChannel):
        raise HTTPException(status_code=404, detail="This chat link has been turned off")
    return i, ch


def _guest(db: Session, token: str, cred: Optional[str]) -> tuple[ChatGuest, ChatChannel]:
    i, ch = _invite(db, token)
    gid, _, key = (cred or "").partition(".")
    try:
        g = db.query(ChatGuest).filter(ChatGuest.id == uuid.UUID(gid)).first()
    except ValueError:
        g = None
    if not isinstance(g, ChatGuest) or g.removed_at is not None or g.invite_id != i.id \
            or not secrets.compare_digest(g.key_hash, _hash(key)):
        raise HTTPException(status_code=401, detail="Join the chat first")
    return g, ch


@router.get("/chat/guest/{token}")
def guest_info(token: str, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    i, ch = _invite(db, token)
    project = db.query(Project).filter(Project.id == ch.project_id).first()
    me = None
    if x_chat_guest:
        try:
            g, _ = _guest(db, token, x_chat_guest)
            me = {"who": f"g:{g.id}", "name": g.name}
        except HTTPException:
            me = None
    info = _channel_info(db, ch, None)
    return {**info, "project_name": project.name if isinstance(project, Project) else "", "me": me, "can_manage": False}


class Join(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(default="", max_length=200)


@router.post("/chat/guest/{token}/join", status_code=201)
def guest_join(token: str, body: Join, db: Session = Depends(get_db)):
    i, ch = _invite(db, token)
    key = secrets.token_urlsafe(24)
    g = ChatGuest(channel_id=ch.id, invite_id=i.id, name=body.name.strip()[:80], email=body.email.strip()[:200],
                  key_hash=_hash(key))
    db.add(g)
    db.commit()
    _tell(db, ch, {"kind": "channel"})
    return {"credential": f"{g.id}.{key}", "who": f"g:{g.id}", "name": g.name}


@router.get("/chat/guest/{token}/messages")
def guest_messages(token: str, before: Optional[uuid.UUID] = None, x_chat_guest: Optional[str] = Header(None),
                   db: Session = Depends(get_db)):
    _g, ch = _guest(db, token, x_chat_guest)
    return _page(db, ch, before)


@router.post("/chat/guest/{token}/files", status_code=201)
def guest_upload(token: str, file: UploadFile = File(...), x_chat_guest: Optional[str] = Header(None),
                 db: Session = Depends(get_db)):
    _g, ch = _guest(db, token, x_chat_guest)
    return _store(ch, file)


@router.post("/chat/guest/{token}/messages", status_code=201)
def guest_send(token: str, body: NewMessage, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    return _post(db, ch, body, guest=g)


@router.patch("/chat/guest/{token}/messages/{mid}")
def guest_edit(token: str, mid: uuid.UUID, body: EditMessage, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    m, mch = _own(db, mid, f"g:{g.id}")
    if mch.id != ch.id:
        raise HTTPException(status_code=404, detail="That message is gone")
    return _edit(db, m, ch, body)


@router.delete("/chat/guest/{token}/messages/{mid}", status_code=204)
def guest_delete(token: str, mid: uuid.UUID, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    m, mch = _own(db, mid, f"g:{g.id}")
    if mch.id != ch.id:
        raise HTTPException(status_code=404, detail="That message is gone")
    _delete(db, m, ch)


def _guest_channel(ch: ChatChannel):
    def check(cid):
        if cid != ch.id:
            raise HTTPException(status_code=404, detail="That message is gone")
        return ch
    return check


@router.post("/chat/guest/{token}/messages/{mid}/reactions")
def guest_react(token: str, mid: uuid.UUID, body: React, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    return _react(db, mid, f"g:{g.id}", body.emoji, True, _guest_channel(ch))


@router.delete("/chat/guest/{token}/messages/{mid}/reactions")
def guest_unreact(token: str, mid: uuid.UUID, emoji: str, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    return _react(db, mid, f"g:{g.id}", emoji, False, _guest_channel(ch))


@router.post("/chat/guest/{token}/typing", status_code=204)
def guest_typing(token: str, x_chat_guest: Optional[str] = Header(None), db: Session = Depends(get_db)):
    g, ch = _guest(db, token, x_chat_guest)
    _tell(db, ch, {"kind": "typing", "who": f"g:{g.id}", "name": g.name})


# ── Live streams ───────────────────────────────────────────────────────────


def _sse(name: str, authorize, expires_at: Optional[float] = None) -> StreamingResponse:
    return StreamingResponse(
        event_stream(name, authorize, max_auth_age_seconds=settings.sse_auth_max_age_seconds,
                     recheck_seconds=settings.sse_auth_recheck_seconds, expires_at=expires_at,
                     checked_at=asyncio.get_running_loop().time()),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


def _user_denial(user_id: uuid.UUID, version: int) -> Optional[str]:
    db = SessionLocal()
    try:
        u = db.query(User).filter(User.id == user_id).first()
        if u is None or u.deleted_at is not None or u.status != UserStatus.active or int(u.token_version or 1) != version:
            return "revoked"
        return None
    finally:
        db.close()


@router.get("/events/chat/me")
async def my_stream(token: Optional[str] = Query(None),
                    credentials: Optional[HTTPAuthorizationCredentials] = Depends(optional_bearer_scheme)):
    """Your chat events: new messages, edits, reactions, typing, reads."""
    from .events import _access_claims

    claims = _access_claims(credentials.credentials if credentials else None, token)
    if claims is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")
    uid, ver, exp = claims

    async def authorize(**_kw) -> Optional[str]:
        return await asyncio.to_thread(_user_denial, uid, ver)

    if await authorize() is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed")
    # The bus names a stream after a project; a chat stream has a name of its own.
    return _sse(f"chat-user:{uid}", authorize, exp)


@router.get("/chat/guest/{token}/stream")
async def guest_stream(token: str, g: str = Query(...)):
    def check() -> Optional[str]:
        db = SessionLocal()
        try:
            _guest(db, token, g)
            return None
        except HTTPException:
            return "revoked"
        finally:
            db.close()

    async def authorize(**_kw) -> Optional[str]:
        return await asyncio.to_thread(check)

    if await authorize() is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Join the chat first")
    db = SessionLocal()
    try:
        _g, ch = _guest(db, token, g)
        cid = ch.id
    finally:
        db.close()
    return _sse(f"chat-ch:{cid}", authorize)


# ── Threads, pins, search (fork) ───────────────────────────────────────────


def _message_for(db: Session, mid: uuid.UUID, user: User) -> tuple[ChatMessage, ChatChannel]:
    m = db.query(ChatMessage).filter(ChatMessage.id == mid).first()
    if not isinstance(m, ChatMessage):
        raise HTTPException(status_code=404, detail="That message isn't here")
    return m, _channel(db, m.channel_id, user)


@router.get("/chat/messages/{mid}/thread")
def thread(mid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m, _ch = _message_for(db, mid, current_user)
    if m.thread_id is not None:
        m = db.query(ChatMessage).filter(ChatMessage.id == m.thread_id).first()
    rows = (db.query(ChatMessage).filter(ChatMessage.thread_id == m.id).order_by(ChatMessage.created_at).limit(500).all())
    return {"parent": _messages(db, [m])[0], "replies": _messages(db, rows)}


@router.post("/chat/messages/{mid}/pin", status_code=204)
def pin(mid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m, ch = _message_for(db, mid, current_user)
    m.pinned_at, m.pinned_by = _now(), current_user.id
    db.commit()
    _tell(db, ch, {"kind": "edit", "message": _messages(db, [m])[0]})


@router.delete("/chat/messages/{mid}/pin", status_code=204)
def unpin(mid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    m, ch = _message_for(db, mid, current_user)
    m.pinned_at, m.pinned_by = None, None
    db.commit()
    _tell(db, ch, {"kind": "edit", "message": _messages(db, [m])[0]})


@router.get("/chat/channels/{cid}/pins")
def pins(cid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    ch = _channel(db, cid, current_user)
    rows = (db.query(ChatMessage).filter(ChatMessage.channel_id == ch.id, ChatMessage.pinned_at.isnot(None),
                                         ChatMessage.deleted_at.is_(None))
            .order_by(ChatMessage.pinned_at.desc()).limit(100).all())
    return _messages(db, rows)


@router.get("/chat/search")
def search(q: str = "", mentions: bool = False, cid: Optional[uuid.UUID] = None,
           db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Messages in the chats you're in that contain all of the words in `q`
    (or that @mention you), newest first."""
    visible = [uuid.UUID(c["id"]) for c in list_channels(db=db, current_user=current_user)]
    if cid is not None:
        visible = [c for c in visible if c == cid]
    if not visible:
        return []
    qry = db.query(ChatMessage).filter(ChatMessage.channel_id.in_(visible), ChatMessage.deleted_at.is_(None))
    words = [w for w in q.split() if w][:8]
    for w in words:
        qry = qry.filter(ChatMessage.body.ilike(f"%{w.replace('%', '').replace('_', '')}%"))
    if mentions:
        qry = qry.filter(ChatMessage.data.contains({"mentions": [str(current_user.id)]}))
    if not words and not mentions:
        return []
    rows = qry.order_by(ChatMessage.created_at.desc()).limit(80).all()
    return _messages(db, rows)


def _push_message(db: Session, ch: ChatChannel, m: ChatMessage, out: dict, mentions: list[str],
                  parent: Optional[ChatMessage], user: Optional[User]) -> None:
    """Phones and browsers with push on (fork): a DM to the others in it; an
    @mention to who's named; a thread reply to the people in the thread;
    other channel messages only to those who asked for every message."""
    from ..services import push

    me = str(user.id) if user is not None else None
    author = out.get("author", {}).get("name") or "Someone"
    text = (m.body or "").strip() or ("Sent a file" if (m.data or {}).get("attachments") else "")
    where = "" if ch.kind == "dm" else f" in #{ch.name}"
    base = {"body": text[:200], "url": f"/chat?c={ch.id}" + (f"&m={parent.id}" if parent is not None else ""),
            "tag": f"c{str(ch.id)[:8]}"}
    told: set[str] = set()

    def send(ids, topic: str, title: str) -> None:
        ids = [i for i in ids if i and i != me and i not in told]
        told.update(ids)
        push.queue(ids, topic, {**base, "title": title})

    if ch.kind == "dm":
        send([str(r[0]) for r in db.query(ChatMember.user_id).filter(ChatMember.channel_id == ch.id).all()], "dm", author)
        return
    send(mentions, "mention", f"{author} mentioned you{where}")
    if parent is not None:
        people = {str(parent.user_id)} if parent.user_id else set()
        people |= {str(r[0]) for r in db.query(ChatMessage.user_id).filter(
            ChatMessage.thread_id == parent.id, ChatMessage.user_id.isnot(None)).distinct().all()}
        send(people, "thread", f"{author} replied in a thread{where}")
    send([str(u) for u in _audience(db, ch)], "channel", f"{author}{where}")
