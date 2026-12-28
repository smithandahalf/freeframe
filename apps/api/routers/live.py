"""Live Room: a watchable program feed (OBS over WHIP) plus webcams.

MediaMTX does the media. This router does everything that needs to know who
someone is:

* ``GET  /projects/{id}/live``          a short-lived room token, the streams
                                         that are on air, and the ICE servers
* ``POST /projects/{id}/live/obs-key``   the WHIP server URL and bearer token
                                         to paste into OBS (editors and up);
                                         asking again revokes the old key
* ``POST /projects/{id}/live/guest-link``  a link that lets someone who is
                                         not a project member join (editors);
                                         ``.../guest-link/revoke`` ends them all
* ``POST /live/guest/{invite}``          a guest joining with a name: a room
                                         token for watching and one webcam
* ``POST /live/auth``                    MediaMTX's HTTP auth hook: every
                                         publish and every read is checked here

Stream paths are ``live-media/p/<project>/program`` for the OBS feed,
``live-media/p/<project>/cam-<user>`` for a member's webcam and
``live-media/p/<project>/cam-g-<id>`` for a guest's. The ``live-media`` prefix
is the URL prefix Traefik routes to MediaMTX, kept in the path name so the
WHIP/WHEP ``Location`` headers MediaMTX writes are valid without rewriting.

Tokens are JWTs with their own audience, so a room token is never accepted
as a session token or the other way round. Membership is re-checked on every
connection, so removing someone from the project takes them out of the room
the next time their browser connects.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import threading
import time
import uuid
from typing import Literal
from urllib.parse import parse_qs

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.project import Project, ProjectRole
from ..models.user import User, UserStatus
from ..services import live_upload
from ..services.permissions import require_project_role
from ..services.redis_service import get_redis
from .users import require_admin

logger = logging.getLogger(__name__)

router = APIRouter(tags=["live"])

AUDIENCE = "freeframe-live"
PREFIX = "live-media"
ROOM_TOKEN_SECONDS = 12 * 3600
OBS_KEY_SECONDS = 180 * 24 * 3600
GUEST_LINK_SECONDS = 14 * 24 * 3600

_PATH = re.compile(
    rf"^{PREFIX}/p/(?P<pid>[0-9a-f-]{{36}})/(?:(?P<program>program(?P<lite>-lite|-cell)?)|cam-(?P<uid>[0-9a-f-]{{36}})|cam-g-(?P<gid>[0-9a-f]{{32}}))$"
)


MTX_API_USER = "freeframe-api"


def _mtx_api_password() -> str:
    """The password for MediaMTX's control API. Derived from the app's secret,
    so nothing extra has to be configured: MediaMTX hands whatever a caller
    sends to /live/auth, and only this app can produce the right value."""
    return hmac.new(settings.jwt_secret.encode(), b"mediamtx-control-api", hashlib.sha256).hexdigest()


def _mtx_auth() -> tuple[str, str]:
    return (MTX_API_USER, _mtx_api_password())


def _require_enabled() -> None:
    if not settings.live_enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Live Room is not enabled")


def _version(kind: str, project_id: uuid.UUID | str) -> int:
    """The current version of a project's OBS key or guest links. Bumping it
    revokes every key or link signed with an older one."""
    try:
        return int(get_redis().get(f"live:{kind}-ver:{project_id}") or 0)
    except Exception:  # Redis down: nothing versioned verifies, rather than anything
        logger.warning("live: could not read the %s version", kind, exc_info=True)
        return -1


def _obs_key_version(project_id: uuid.UUID) -> int:
    return _version("obs-key", project_id)


def _guest_version(project_id: uuid.UUID | str) -> int:
    return _version("guest", project_id)


def _guest_name(gid: str) -> str:
    try:
        return get_redis().get(f"live:guest-name:{gid}") or "Guest"
    except Exception:
        return "Guest"


def _sign(claims: dict, seconds: int) -> str:
    now = int(time.time())
    return jwt.encode(
        {**claims, "aud": AUDIENCE, "iat": now, "exp": now + seconds},
        settings.jwt_secret,
        algorithm="HS256",
    )


TURN_TTL_SECONDS = 86_400
TURN_CACHE_KEY = "live:cf_turn_ice"


def _cloudflare_turn() -> list[dict]:
    """Short-lived Cloudflare TURN credentials (fork), shared by everyone for
    most of a day: asked for with a day's lifetime and cached for 20 hours,
    so a viewer is never handed ones about to run out. Nothing when not
    configured or when Cloudflare cannot be reached: viewers then connect
    as before, directly or not at all."""
    key_id = settings.cloudflare_turn_key_id.strip()
    token = settings.cloudflare_turn_api_token.strip()
    if not key_id or not token:
        return []
    r = None
    try:
        from ..services.redis_service import get_redis

        r = get_redis()
        cached = r.get(TURN_CACHE_KEY)
        if cached:
            return json.loads(cached)
    except Exception:  # noqa: BLE001 - no cache: ask Cloudflare
        r = None
    try:
        resp = httpx.post(
            f"https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers",
            headers={"Authorization": f"Bearer {token}"},
            json={"ttl": TURN_TTL_SECONDS},
            timeout=5,
        )
        resp.raise_for_status()
        servers = resp.json().get("iceServers") or []
        if isinstance(servers, dict):
            servers = [servers]
        servers = [s for s in servers if isinstance(s, dict) and s.get("urls")]
    except Exception:  # noqa: BLE001
        logger.warning("live: Cloudflare TURN credentials unavailable", exc_info=True)
        return []
    if r is not None and servers:
        try:
            r.set(TURN_CACHE_KEY, json.dumps(servers), ex=TURN_CACHE_SECONDS)
        except Exception:  # noqa: BLE001
            pass
    return servers


def _ice_servers() -> list[dict]:
    urls = [u.strip() for u in settings.live_stun_urls.split(",") if u.strip()]
    return ([{"urls": urls}] if urls else []) + _cloudflare_turn()


TURN_CACHE_SECONDS = 20 * 3600


def _expires_in() -> int:
    """How long the room credentials handed out now stay good (fork): the
    room token's 12 hours, or less when the cached TURN credentials run out
    sooner. The page fetches fresh ones before then."""
    left = ROOM_TOKEN_SECONDS
    if settings.cloudflare_turn_key_id.strip() and settings.cloudflare_turn_api_token.strip():
        try:
            ttl = get_redis().ttl(TURN_CACHE_KEY)
            if isinstance(ttl, int) and ttl > 0:
                # Cached for 20 of their 24 hours: valid for what's left of
                # the cache plus those 4 hours.
                left = min(left, ttl + TURN_TTL_SECONDS - TURN_CACHE_SECONDS)
        except Exception:  # noqa: BLE001 - no cache: freshly made, a full day
            pass
    return max(60, int(left))


# MediaMTX's path list (fork), shared by every poll in this process for a
# moment: each person in a room polls every few seconds, and the list is the
# same for all of them. One request at a time fetches it; the others wait
# for that answer. When MediaMTX's API fails, the last good list stands in
# for a while (media keeps flowing even when the control API hiccups), and
# the answer says it couldn't check, so nobody's picture is torn down for it.
PATHS_FRESH_SECONDS = 1.5
PATHS_STALE_SECONDS = 30.0
_paths_lock = threading.Lock()
# items: the last good list; ok_at: when it came; tried_at: the last attempt,
# good or not; ok: whether that attempt worked.
_paths_cache: dict = {"items": None, "ok_at": 0.0, "tried_at": float("-inf"), "ok": False}
_mtx_client: httpx.Client | None = None


def _client() -> httpx.Client:
    global _mtx_client
    if _mtx_client is None:
        _mtx_client = httpx.Client(timeout=3)
    return _mtx_client


def _path_items(now: float | None = None) -> tuple[list[dict] | None, bool]:
    """(MediaMTX's paths, fresh): the list as of the last good answer, and
    whether that answer is current. (None, False): never got one, or the
    last is too old to trust."""
    now = time.monotonic() if now is None else now
    with _paths_lock:
        c = _paths_cache
        # The last attempt, good or failed, answers for a moment: polls close
        # together share it, and a MediaMTX that's down isn't asked again by
        # every poll.
        if now - c["tried_at"] >= PATHS_FRESH_SECONDS:
            c["tried_at"] = now
            try:
                r = _client().get(f"{settings.live_api_url}/v3/paths/list", params={"itemsPerPage": 1000}, auth=_mtx_auth())
                r.raise_for_status()
                c.update(items=r.json().get("items", []), ok_at=now, ok=True)
            except Exception:
                logger.warning("live: MediaMTX API unreachable", exc_info=True)
                c["ok"] = False
        return _cached_answer(c, now)


def _cached_answer(c: dict, now: float) -> tuple[list[dict] | None, bool]:
    if c["ok"]:
        return c["items"], True
    # The last attempt failed: the last good list, while it's recent enough.
    if c["items"] is not None and now - c["ok_at"] < PATHS_STALE_SECONDS:
        return c["items"], False
    return None, False


def _streams_and_ok(project_id: uuid.UUID, db: Session) -> tuple[list[dict], bool]:
    """The project's paths that have a publisher, and whether that's
    current. False: MediaMTX's API didn't answer; the list is the last
    known one (or empty, with nothing to go on), and a browser should keep
    what it shows rather than take it as everything having stopped."""
    items, fresh = _path_items()
    if items is None:
        return [], False
    picked = []
    for item in items:
        m = _PATH.match(item.get("name", ""))
        if not m or m["pid"] != str(project_id) or not item.get("ready") or m["lite"]:
            continue
        picked.append((item, m))
    # Everyone's name in one query, not one per camera.
    uids = {uuid.UUID(m["uid"]) for _, m in picked if m["uid"] and not m["gid"]}
    names = {str(u.id): u.name for u in db.query(User).filter(User.id.in_(uids)).all()} if uids else {}
    out = []
    for item, m in picked:
        entry = {"path": item["name"], "kind": "program" if m["program"] else "cam", "user_id": m["uid"]}
        if m["gid"]:
            entry["name"] = f"{_guest_name(m['gid'])} (guest)"
        elif m["uid"]:
            entry["name"] = names.get(m["uid"]) or "Guest"
        else:
            entry["name"] = "Program"
        out.append(entry)
    out.sort(key=lambda e: (e["kind"] != "program", e["name"].lower()))
    return out, fresh


def _streams(project_id: uuid.UUID, db: Session) -> list[dict]:
    return _streams_and_ok(project_id, db)[0]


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
        "expires_in": _expires_in(),
        "can_manage": role in (ProjectRole.owner, ProjectRole.editor),
        "streams": _streams(project_id, db),
    }


# ── Presence ──────────────────────────────────────────────────────────────
#
# Who is in the room, camera or not. Streams alone only show people whose
# media got through; someone whose network blocks it would be invisible.
# Each browser reports itself with every streams poll (every few seconds);
# an entry not refreshed for PRESENCE_TTL seconds has left.

PRESENCE_TTL = 15

# ── One camera per person (fork) ──────────────────────────────────────────
# A person may watch from as many windows and devices as they like, but
# only one of them sends their camera and microphone: the holder, named by
# a random id each page load makes (its "device"). The holder renews its
# hold with every poll; a window that crashed or closed without saying so
# lets go within PUBLISHER_TTL. MediaMTX's auth hook refuses a publish to
# someone's camera from anything but the holder, so two windows can't keep
# taking the camera from each other.
PUBLISHER_TTL = 20
_DEVICE = re.compile(r"^[A-Za-z0-9-]{8,64}$")


def _publisher_key(project_id, who: str) -> str:
    return f"live:publisher:{project_id}:{who}"


def _valid_device(device: str | None) -> str | None:
    return device if device and _DEVICE.match(device) else None


# Hold, renew and release are each one Redis step (a script), so a window
# letting go can never remove a newer window's hold taken at the same moment.
_HOLD = """
local v = redis.call('get', KEYS[1])
if not v then
  redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
  redis.call('set', KEYS[2], ARGV[3], 'EX', 86400)
  return 1
end
if v == ARGV[1] then redis.call('expire', KEYS[1], ARGV[2]) return 1 end
return 0
"""
_RENEW = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) end
return 0
"""
_RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
"""


def _since_key(project_id, who: str) -> str:
    return f"live:publisher-since:{project_id}:{who}"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _hold(project_id, who: str, device: str, take: bool = False) -> bool | None:
    """Claim (or keep) the camera for `device`. True: it holds it. False:
    another device does. None: no Redis (nothing enforced, as before).
    A new holder is stamped with when it took it (publisher_since), so a
    window can tell being superseded from a poll answered before its claim."""
    try:
        r = get_redis()
        key = _publisher_key(project_id, who)
        if take:
            r.set(key, device, ex=PUBLISHER_TTL)
            r.set(_since_key(project_id, who), _now_ms(), ex=86_400)
            return True
        return bool(r.eval(_HOLD, 2, key, _since_key(project_id, who), device, PUBLISHER_TTL, _now_ms()))
    except Exception:
        logger.warning("live: could not check who sends a camera", exc_info=True)
        return None


def _renew(project_id, who: str, device: str) -> None:
    try:
        get_redis().eval(_RENEW, 1, _publisher_key(project_id, who), device, PUBLISHER_TTL)
    except Exception:
        pass


def _holder_since(project_id, who: str) -> int | None:
    try:
        v = get_redis().get(_since_key(project_id, who))
        return int(v) if v else None
    except Exception:
        return None


def _holder(project_id, who: str) -> str | None:
    try:
        return get_redis().get(_publisher_key(project_id, who)) or None
    except Exception:
        return None


def _release(project_id, who: str, device: str) -> None:
    try:
        get_redis().eval(_RELEASE, 1, _publisher_key(project_id, who), device)
    except Exception:
        pass


_SENDING = {"connecting", "live", "failed"}


def _publisher_state(project_id, who: str, device: str | None, cam: str | None = None) -> str:
    """For a poll: "mine" (this device holds the camera), "elsewhere"
    (another of theirs does), or "none". A hold is renewed only by a page
    that's actually sending (or trying to): one that failed to join, or
    never got its camera, lets it lapse within PUBLISHER_TTL."""
    holder = _holder(project_id, who)
    if not holder:
        return "none"
    if device and holder == device:
        if cam in _SENDING:
            _renew(project_id, who, device)
        return "mine"
    return "elsewhere"


# ── Room Health (fork) ────────────────────────────────────────────────────
# Each poll carries a few numbers about how that window or device is doing
# (sanitised here). They're kept per viewing session (person and device),
# since every window that watches costs the home upload separately; the
# People list shows each person's most recent. The room's upload estimate
# is what the sessions outside the home network receive, plus whatever an
# upgrade turn has reserved.
#
# Auto asks before stepping up: the program (extra kbps for this viewer;
# nothing to the upload from the home network) or its webcam (extra kbps
# per viewer, times every session outside the home network that receives
# it, wherever the sender is). One turn for the whole room at a time, held
# for 30 s with its reservation counted, and only while the estimate leaves
# 1.2x the cost under 85% of the upload. A turn is for one device, kind
# and level only.
UPGRADE_SECONDS = 30
HEALTH_TTL = 15


def _health_key(project_id) -> str:
    return f"live:health:{project_id}"


def _num(v, hi: float = 1_000_000) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f < 0:
        return None
    return round(min(f, hi), 1)


def _health(raw: dict | None) -> dict | None:
    if not raw:
        return None
    out: dict = {}
    for k in ("down", "up", "loss", "rtt", "program_kbps", "steady_s"):
        v = _num(raw.get(k), 100 if k == "loss" else 1_000_000)
        if v is not None:
            out[k] = v
    lvl = raw.get("level")
    if lvl in (0, 1, 2, "0", "1", "2"):
        out["level"] = int(lvl)
    for k in ("lan", "relay", "cams_off", "strained"):
        v = raw.get(k)
        if v in (True, False, "1", "0", "true", "false"):
            out[k] = v in (True, "1", "true")
    cam = raw.get("cam_profile")
    if cam in ("high", "standard", "economy"):
        out["cam_profile"] = cam
    if raw.get("wants") in ("program", "camera"):
        out["wants"] = raw["wants"]
    return out or None


def _record_health(project_id, who: str, device: str | None, health: dict | None) -> None:
    if not health or not device:
        return
    try:
        r = get_redis()
        r.hset(_health_key(project_id), f"{who}|{device}", json.dumps({"who": who, "h": health, "at": time.time()}))
        r.expire(_health_key(project_id), 3600)
        r.hset(ACTIVE_KEY, str(project_id), str(time.time()))
        r.expire(ACTIVE_KEY, 3600)
    except Exception:
        pass


def _sessions(project_id) -> list[dict]:
    """Every viewing session's latest numbers: {who, device, h, at}."""
    try:
        r = get_redis()
        raw = r.hgetall(_health_key(project_id)) or {}
    except Exception:
        return []
    now = time.time()
    out, stale = [], []
    for field, value in raw.items():
        try:
            e = json.loads(value)
        except (TypeError, ValueError):
            stale.append(field)
            continue
        if now - float(e.get("at", 0)) > HEALTH_TTL:
            stale.append(field)
            continue
        out.append({"who": e.get("who"), "device": str(field).split("|", 1)[-1], "h": e.get("h") or {}, "at": e.get("at", 0)})
    if stale:
        try:
            r.hdel(_health_key(project_id), *stale)
        except Exception:
            pass
    return out


# One upgrade turn for the whole home upload, whichever room it's in.
UPGRADE_KEY = "live:upgrade"


def _reserved(project_id=None) -> dict | None:
    try:
        raw = get_redis().get(UPGRADE_KEY)
        return json.loads(raw) if raw else None
    except Exception:
        return None


UPLOAD_KEY = "live:upload"  # the learned estimate (one home upload)
UPLOAD_OVERRIDE_KEY = "live:upload-override"  # a host's fixed figure
UPLOAD_WANTED_KEY = "live:upload-wanted"  # an upgrade refused for room, lately


ACTIVE_KEY = "live:active"  # project id -> when its room last reported
SHED_KEY = "live:shed"  # the one thing asked to shed, lately
SHED_RECENT_KEY = "live:shed-recent"  # device -> when last asked


def _all_sessions() -> list[dict]:
    """Every active room's sessions, each with its project ("pid"): the home
    upload is one, whichever room the traffic belongs to."""
    try:
        r = get_redis()
        active = r.hgetall(ACTIVE_KEY) or {}
    except Exception:
        return []
    now = time.time()
    out, gone = [], []
    for pid, at in active.items():
        try:
            if now - float(at) > HEALTH_TTL:
                gone.append(pid)
                continue
        except (TypeError, ValueError):
            gone.append(pid)
            continue
        for sess in _sessions(pid):
            out.append({**sess, "pid": str(pid)})
    if gone:
        try:
            r.hdel(ACTIVE_KEY, *gone)
        except Exception:
            pass
    return out


def _estimate(home: list[dict]) -> dict:
    """The home upload the rooms may plan with (services/live_upload):
    {kbps, why, start, max, manual, obs}. A host's fixed figure (for the
    whole home upload, every room) wins; otherwise the learned estimate,
    from every active room's sessions together, stepped at most once every
    2 s by whichever poll gets there first. Redis trouble: the start."""
    start, top = settings.live_upload_kbps, max(settings.live_upload_kbps, settings.live_upload_max_kbps)
    now = time.time()
    obs = live_upload.observe(home, now)
    base = {"start": start, "max": top, "obs": obs}
    try:
        r = get_redis()
        fixed = r.get(UPLOAD_OVERRIDE_KEY)
        if fixed:
            return {**base, "kbps": int(fixed), "why": "manual", "manual": True}
        raw = r.get(UPLOAD_KEY)
        state = json.loads(raw) if raw else live_upload.fresh(start)
        if r.set(f"{UPLOAD_KEY}:step", "1", nx=True, ex=2):
            want = r.get(UPLOAD_WANTED_KEY)
            state = live_upload.step(state, obs, now, start, top, float(want) if want else None)
            r.set(UPLOAD_KEY, json.dumps(state), ex=7 * 86400)
        # Today's settings apply at once (a lowered maximum, too).
        state = live_upload.clamp(state, start, top)
    except Exception:
        return {**base, "kbps": start, "why": "start", "manual": False}
    return {**base, "kbps": int(live_upload.budget(state)), "why": state.get("why", "start"), "manual": False}


def _shed(home: list[dict], obs: dict, kbps: float) -> None:
    """Over the ceiling: ask one thing to step down, webcams first, then a
    program feed outside the home, one step every few seconds and reassessed
    each time (services/live_upload.choose_shed). The target finds out from
    its next poll."""
    try:
        r = get_redis()
        raw = r.get(SHED_KEY)
        prev = json.loads(raw) if raw else None
        recent = {k: float(v) for k, v in (r.hgetall(SHED_RECENT_KEY) or {}).items()}
        now = time.time()
        pick = live_upload.choose_shed(home, obs, kbps, now, prev, recent)
        if pick:
            r.set(SHED_KEY, json.dumps(pick), ex=30)
            r.hset(SHED_RECENT_KEY, pick["device"], str(now))
            r.expire(SHED_RECENT_KEY, 600)
    except Exception:
        pass


def _shed_for(device: str | None) -> dict | None:
    """Whether this window was asked to shed a step: {kind, id}."""
    if not device:
        return None
    try:
        raw = get_redis().get(SHED_KEY)
        pick = json.loads(raw) if raw else None
    except Exception:
        return None
    if not pick or pick.get("device") != device or time.time() - float(pick.get("at", 0)) > 20:
        return None
    return {"kind": pick["kind"], "id": pick["id"]}


def _room_upload(project_id, sessions: list[dict]) -> dict:
    """The home upload in use (every active room: what every session outside
    the home network receives, unknown network counting as outside, plus an
    upgrade turn's reservation), and the upload the rooms may plan with.
    remote and reporting are this room's."""
    home = _all_sessions()
    # This room's own sessions count even before the active list has them.
    seen = {(x.get("pid"), x["device"]) for x in home}
    home += [{**x, "pid": str(project_id)} for x in sessions if (str(project_id), x["device"]) not in seen]
    used = sum(float(x["h"].get("down", 0) or 0) for x in home if not x["h"].get("lan"))
    remote = sum(1 for x in sessions if not x["h"].get("lan"))
    rooms = len({x.get("pid") for x in home})
    turn = _reserved(project_id)
    reserved = float(turn.get("kbps", 0)) if turn else 0.0
    est = _estimate(home)
    obs = est["obs"]
    _shed(home, obs, est["kbps"])
    return {
        "upload_kbps": round(used + reserved),
        "budget_kbps": est["kbps"],
        "remote": remote,
        "reporting": len(sessions),
        "reserved_kbps": round(reserved),
        "rooms": rooms,
        "estimate": {"why": est["why"], "start_kbps": est["start"], "max_kbps": est["max"], "manual": est["manual"]},
        # Severe congestion only: everything sheds at once (sound never).
        # Otherwise shedding is one thing at a time (_shed).
        "squeeze": 2 if live_upload.severe(obs, est["kbps"]) else 0,
    }


def _camera_receivers(sessions: list[dict], who: str) -> int:
    """Sessions outside the home network that receive this person's camera:
    everyone else's (a person's own windows don't show their camera), less
    those who turned other people's cameras off."""
    return sum(1 for s in sessions if s["who"] != who and not s["h"].get("lan") and not s["h"].get("cams_off"))


# One turn at a time: taken if free, kept by the same ask, replaced only by
# the same device asking for something else; never someone else's.
_TURN = """
local v = redis.call('get', KEYS[1])
if not v then redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) return 1 end
if v == ARGV[1] then return 1 end
local cur = cjson.decode(v)
if cur['device'] == ARGV[3] then redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) return 1 end
return 0
"""


LITE_KBPS = 1600  # Data saver, picture and sound (live/mediamtx.yml)
# Sound (Opus, stereo, up to 256) and RTP/UDP/SRTP packet overhead on top
# of what a viewer's counters show for the picture.
HD_OVERHEAD = 1.08
HD_AUDIO_KBPS = 256


def _hd_kbps(sessions: list[dict]) -> float:
    """What one more HD viewer costs: OBS's bitrate as HD viewers actually
    receive it, never less than LIVE_HD_KBPS, plus sound and overhead.
    Only measurements from HD viewers whose program has played steadily
    (no new freezes, loss under 1%) for 20 s or more count: a viewer just
    switching, stalled or partway through isn't representative."""
    steady = [
        s["h"]["program_kbps"]
        for s in sessions
        if s["h"].get("level") == 0 and s["h"].get("steady_s", 0) >= 20 and "program_kbps" in s["h"]
    ]
    measured = sorted(steady)[len(steady) // 2] if steady else 0.0
    return max(float(settings.live_hd_kbps), measured) * HD_OVERHEAD + HD_AUDIO_KBPS


def _upgrade(project_id, who: str, device: str | None, ask: dict | None, lan: bool, sessions: list[dict], room: dict) -> dict | None:
    """May this session's Auto step up? {kind, level, status}.
    ask: {kind: "program" | "camera", level, kbps (per viewer)}."""
    if not ask or not device:
        return None
    kind, level, per = ask["kind"], ask["level"], ask["kbps"]
    if kind == "program" and level == 0:
        # HD is OBS's own stream, whatever bitrate OBS is set to: what HD
        # viewers actually receive, not the page's guess.
        per = max(per, _hd_kbps(sessions) - LITE_KBPS)
    cost = (0.0 if lan else per) if kind == "program" else per * _camera_receivers(sessions, who)
    answer = {"kind": kind, "level": level}
    if cost <= 0:
        return {**answer, "status": "granted"}
    turn = _reserved(project_id)
    mine = bool(turn and turn.get("device") == device)
    same = mine and turn.get("kind") == kind and turn.get("level") == level
    # Someone else's turn, or my own for something else that hasn't run its
    # course (its upgrade may not show in the measurements yet): wait.
    if turn and not same:
        return {**answer, "status": "wait"}
    # The program comes back before webcams: a camera waits while someone
    # outside the home network wants their program back up.
    if kind == "camera" and any(
        s["h"].get("wants") == "program" and not s["h"].get("lan") and s["device"] != device for s in sessions
    ):
        return {**answer, "status": "wait"}
    # Without my own reservation (reused, or replaced by this ask).
    used = room["upload_kbps"] - (float(turn.get("kbps", 0)) if mine else 0)
    if room.get("budget_kbps", settings.live_upload_kbps) * 0.85 - used < cost * 1.2:
        # Refused for room: the estimate may try enough higher for this.
        try:
            get_redis().set(UPLOAD_WANTED_KEY, str(round(cost)), ex=30)
        except Exception:
            pass
        return {**answer, "status": "wait"}
    value = (
        json.dumps(turn, sort_keys=True)
        if same
        else json.dumps({"who": who, "device": device, "kind": kind, "level": level, "kbps": round(cost)}, sort_keys=True)
    )
    key = UPGRADE_KEY
    try:
        r = get_redis()
        if same:
            # The same ask again: the same turn, not a new 30 s.
            left = r.ttl(key)
            if not left or left <= 0:
                return {**answer, "status": "wait"}
            return {**answer, "status": "granted", "expires_in": int(left)}
        ok = r.eval(_TURN, 1, key, value, UPGRADE_SECONDS, device)
    except Exception:
        return {**answer, "status": "granted", "expires_in": UPGRADE_SECONDS}
    return {**answer, "status": "granted", "expires_in": UPGRADE_SECONDS} if ok else {**answer, "status": "wait"}


def _ask(kind: str, level, kbps) -> dict | None:
    lvl = _num(level, 10)
    per = _num(kbps)
    if lvl is None or not per:
        return None
    return {"kind": kind, "level": int(lvl), "kbps": per}


_CAM_STATES = {"off", "connecting", "live", "failed"}
_WATCH_STATES = {"connecting", "live", "failed", "waiting", "off"}  # off: feed switched off by the viewer
_VIDEO_STATES = {"on", "off"}  # off: camera off or audio only (fork)


def _presence_key(project_id: uuid.UUID | str) -> str:
    return f"live:presence:{project_id}"


def _touch_presence(
    project_id,
    who: str,
    name: str,
    guest: bool,
    cam: str | None,
    watch: str | None,
    video: str | None = None,
    health: dict | None = None,
    holder: bool = True,
) -> None:
    entry = {
        "id": who,
        "name": name,
        "guest": guest,
        "cam": cam if cam in _CAM_STATES else "off",
        "watch": watch if watch in _WATCH_STATES else "connecting",
        "video": video if video in _VIDEO_STATES else "on",
        "at": time.time(),
    }
    try:
        r = get_redis()
        if not holder:
            # Another window or device of theirs sends the camera: its camera
            # state stands, this one only says how its watching is going.
            try:
                prev = json.loads(r.hget(_presence_key(project_id), who) or "null") or {}
            except (TypeError, ValueError):
                prev = {}
            for k in ("cam", "video"):
                if k in prev:
                    entry[k] = prev[k]
        r.hset(_presence_key(project_id), who, json.dumps(entry))
        r.expire(_presence_key(project_id), 3600)
    except Exception:
        logger.warning("live: could not record presence", exc_info=True)


def _people(project_id) -> list[dict]:
    try:
        r = get_redis()
        raw = r.hgetall(_presence_key(project_id)) or {}
    except Exception:
        return []
    now = time.time()
    people, stale = [], []
    for who, value in raw.items():
        try:
            e = json.loads(value)
        except (TypeError, ValueError):
            stale.append(who)
            continue
        if now - float(e.get("at", 0)) > PRESENCE_TTL:
            stale.append(who)
            continue
        e.pop("at", None)
        people.append(e)
    if stale:
        try:
            r.hdel(_presence_key(project_id), *stale)
        except Exception:
            pass
    # What a project member has set for each person's feed (fork).
    try:
        sets = r.hgetall(_feed_key(project_id)) or {}
    except Exception:
        sets = {}
    for e in people:
        raw_set = sets.get(e.get("id")) or sets.get(str(e.get("id")).encode())
        if raw_set:
            try:
                e["set"] = json.loads(raw_set)
            except (TypeError, ValueError):
                pass
    people.sort(key=lambda e: (e.get("guest", False), str(e.get("name", "")).lower()))
    return people


def _feed_key(project_id) -> str:
    return f"live:feed:{project_id}"


class _FeedSet(BaseModel):
    quality: Literal["hd", "lite", "cell"] | None = None
    relay: bool = False


@router.post("/projects/{project_id}/live/people/{who}/feed")
def live_set_feed(
    project_id: uuid.UUID,
    who: str,
    body: _FeedSet,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Set what one person in the room gets of the program (fork): a fixed
    quality and/or Cloudflare's relay. Nothing set means their own choice.
    Project editors and owners only; the person's next poll picks it up."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.editor)
    if not re.fullmatch(r"[A-Za-z0-9-]{1,80}", who):
        raise HTTPException(status_code=422, detail="Unknown person")
    r = get_redis()
    if body.quality is None and not body.relay:
        r.hdel(_feed_key(project_id), who)
        return {"set": None}
    value = {"quality": body.quality, "relay": body.relay}
    r.hset(_feed_key(project_id), who, json.dumps(value))
    r.expire(_feed_key(project_id), 12 * 3600)
    return {"set": value}


@router.get("/projects/{project_id}/live/streams")
def live_streams(
    project_id: uuid.UUID,
    cam: str | None = None,
    watch: str | None = None,
    video: str | None = None,
    device: str | None = None,
    level: int | None = None,
    down: float | None = None,
    up: float | None = None,
    loss: float | None = None,
    rtt: float | None = None,
    lan: str | None = None,
    relay: str | None = None,
    cam_profile: str | None = None,
    cams_off: str | None = None,
    program_kbps: float | None = None,
    steady_s: float | None = None,
    strained: str | None = None,
    wants: str | None = None,
    want_program: float | None = None,
    want_program_level: int | None = None,
    want_camera: float | None = None,
    want_camera_level: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """What is on air and who is here; also reports the caller as present,
    with how their connection is doing (Room Health), and answers whether
    their Auto may step up."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.viewer)
    health = _health(
        {
            "level": level, "down": down, "up": up, "loss": loss, "rtt": rtt, "lan": lan, "relay": relay,
            "cam_profile": cam_profile, "cams_off": cams_off, "program_kbps": program_kbps, "steady_s": steady_s,
            "strained": strained, "wants": wants,
        }
    )
    ask = _ask("program", want_program_level, want_program) or _ask("camera", want_camera_level, want_camera)
    return _poll_answer(project_id, db, str(user.id), user.name, False, cam, watch, video, device, health, ask)


def _poll_answer(project_id, db, who, name, guest, cam, watch, video, device, health, ask) -> dict:
    device = _valid_device(device)
    publisher = _publisher_state(project_id, who, device, cam)
    _touch_presence(project_id, who, name, guest, cam, watch, video, holder=publisher != "elsewhere")
    _record_health(project_id, who, device, health)
    streams, ok = _streams_and_ok(project_id, db)
    sessions = _sessions(project_id)
    people = _people(project_id)
    # Each person's most recent numbers for the list; how many windows.
    latest: dict = {}
    for s in sessions:
        if s["who"] not in latest or s["at"] > latest[s["who"]]["at"]:
            latest[s["who"]] = s
    for p in people:
        s = latest.get(p.get("id"))
        if s:
            p["health"] = s["h"]
            n = sum(1 for x in sessions if x["who"] == p.get("id"))
            if n > 1:
                p["sessions"] = n
    room = _room_upload(project_id, sessions)
    out = {"streams": streams, "streams_ok": ok, "people": people, "publisher": publisher, "room": room}
    if publisher == "elsewhere":
        since = _holder_since(project_id, who)
        if since:
            out["publisher_since"] = since
    turn = _upgrade(project_id, who, device, ask, bool((health or {}).get("lan")), sessions, room)
    if turn:
        out["upgrade"] = turn
    shed = _shed_for(device)
    if shed:
        out["shed"] = shed
    return out


class _Publisher(BaseModel):
    device: str
    #: Take the camera from another window or device of mine.
    take: bool = False
    #: Let it go (leaving, or the page closing).
    release: bool = False


def _publisher_answer(project_id, who: str, body) -> dict:
    device = _valid_device(body.device)
    if not device:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Bad device")
    if body.release:
        _release(project_id, who, device)
        return {"publisher": "none"}
    held = _hold(project_id, who, device, take=body.take)
    if held is False:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="elsewhere")
    out: dict = {"publisher": "mine"}
    since = _holder_since(project_id, who)
    if since:
        out["since"] = since
    return out


@router.post("/projects/{project_id}/live/publisher")
def live_publisher(
    project_id: uuid.UUID,
    body: _Publisher,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Send my camera from this window (fork): 409 when another of mine
    already does, unless taking it over."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.viewer)
    return _publisher_answer(project_id, str(user.id), body)


class _UploadSet(BaseModel):
    # None: back to the learned estimate.
    kbps: int | None = Field(default=None, ge=1_000, le=10_000_000)


@router.post("/projects/{project_id}/live/upload")
def live_set_upload(
    project_id: uuid.UUID,
    body: _UploadSet,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Fix the home upload the rooms plan with, or (kbps null) go back to
    the learned estimate (fork). Editors and owners only. The figure is for
    the whole home upload: every live room on this server uses it, not just
    this project's."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.editor)
    r = get_redis()
    if body.kbps is None:
        r.delete(UPLOAD_OVERRIDE_KEY)
    else:
        r.set(UPLOAD_OVERRIDE_KEY, str(body.kbps), ex=30 * 86400)
    return {"kbps": body.kbps, "scope": "home"}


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


@router.post("/projects/{project_id}/live/guest-link")
def live_guest_link(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """A join link for someone outside the project, such as a director.

    The guest can watch everything in the room and send one webcam, nothing
    else: no assets, no comments. The link works until it expires, until
    the person who made it can no longer edit the project, or until the
    links are revoked.
    """
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.editor)
    ver = _guest_version(project_id)
    if ver < 0:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Could not make a link")
    invite = _sign(
        {"sub": str(user.id), "pid": str(project_id), "kind": "invite", "ver": ver}, GUEST_LINK_SECONDS
    )
    return {"url": f"{settings.frontend_origin}/live/{invite}", "expires_in_days": GUEST_LINK_SECONDS // 86400}


@router.post("/projects/{project_id}/live/guest-link/revoke", status_code=status.HTTP_204_NO_CONTENT)
def live_guest_link_revoke(
    project_id: uuid.UUID,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Ends every guest link for the project, and drops guests already in."""
    _require_enabled()
    require_project_role(db, project_id, user, ProjectRole.editor)
    try:
        get_redis().incr(f"live:guest-ver:{project_id}")
    except Exception:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Could not revoke")
    _kick_guests(project_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _kick_guests(project_id: uuid.UUID) -> None:
    """Close the WebRTC sessions of guests already in the room. Their next
    reconnect fails the auth hook."""
    try:
        r = httpx.get(f"{settings.live_api_url}/v3/webrtcsessions/list", params={"itemsPerPage": 1000}, auth=_mtx_auth(), timeout=3)
        r.raise_for_status()
        for sess in r.json().get("items", []):
            q = parse_qs(sess.get("query") or "")
            path = sess.get("path") or ""
            if not path.startswith(f"{PREFIX}/p/{project_id}/"):
                continue
            # A guest's sessions: its own camera, and anything it reads.
            claims = _claims((q.get("token") or [None])[0]) if q else None
            if "/cam-g-" in path or (claims and claims.get("kind") == "guest"):
                httpx.post(f"{settings.live_api_url}/v3/webrtcsessions/kick/{sess['id']}", auth=_mtx_auth(), timeout=3)
    except Exception:
        logger.warning("live: could not drop guest sessions", exc_info=True)


def _claims(token: str | None) -> dict | None:
    if not token:
        return None
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=["HS256"], audience=AUDIENCE)
    except jwt.PyJWTError:
        return None


def _valid_invite(db: Session, claims: dict | None, kinds: tuple[str, ...]) -> tuple[uuid.UUID, User] | None:
    """The project and inviting user behind a guest invite or guest token,
    while the links are unrevoked and the inviter can still edit."""
    if not claims or claims.get("kind") not in kinds:
        return None
    try:
        pid = uuid.UUID(claims["pid"])
        inviter = db.get(User, uuid.UUID(claims["sub"]))
    except (KeyError, ValueError):
        return None
    if not inviter or inviter.status == UserStatus.deactivated:
        return None
    if claims.get("ver") != _guest_version(pid):
        return None
    try:
        require_project_role(db, pid, inviter, ProjectRole.editor)
    except HTTPException:
        return None
    return pid, inviter


class _GuestJoin(BaseModel):
    name: str = Field(min_length=1, max_length=60)


@router.post("/live/guest/{invite}")
def live_guest_join(invite: str, body: _GuestJoin, db: Session = Depends(get_db)):
    _require_enabled()
    claims = _claims(invite)
    found = _valid_invite(db, claims, ("invite",))
    if not found:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This link has expired or was turned off")
    pid, _inviter = found
    name = " ".join(body.name.split())[:60] or "Guest"
    gid = uuid.uuid4().hex
    try:
        get_redis().set(f"live:guest-name:{gid}", name, ex=ROOM_TOKEN_SECONDS)
    except Exception:
        logger.warning("live: could not store a guest name", exc_info=True)
    project = db.get(Project, pid)
    token = _sign(
        {"sub": claims["sub"], "pid": str(pid), "kind": "guest", "gid": gid, "ver": claims["ver"]},
        ROOM_TOKEN_SECONDS,
    )
    return {
        "token": token,
        "base": f"/{PREFIX}/p/{pid}",
        "my_cam": f"/{PREFIX}/p/{pid}/cam-g-{gid}",
        "ice_servers": _ice_servers(),
        "expires_in": _expires_in(),
        "can_manage": False,
        "project_name": project.name if project else "Live Room",
        "streams": _streams(pid, db),
    }


class _GuestRenew(BaseModel):
    token: str


@router.post("/live/guest-renew")
def live_guest_renew(body: _GuestRenew, db: Session = Depends(get_db)):
    """Fresh credentials for a guest already in the room (fork): the same
    guest (same camera path and name), while their link is still on and
    their current token still good. A link turned off, or a token already
    run out, means joining again."""
    _require_enabled()
    claims = _claims(body.token)
    found = _valid_invite(db, claims, ("guest",))
    if not found or not claims.get("gid"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This link has expired or was turned off")
    pid, _inviter = found
    gid = str(claims["gid"])
    try:
        r = get_redis()
        name = r.get(f"live:guest-name:{gid}")
        if name:
            r.expire(f"live:guest-name:{gid}", ROOM_TOKEN_SECONDS)
    except Exception:
        logger.warning("live: could not refresh a guest name", exc_info=True)
    token = _sign(
        {"sub": claims["sub"], "pid": str(pid), "kind": "guest", "gid": gid, "ver": claims["ver"]},
        ROOM_TOKEN_SECONDS,
    )
    return {"token": token, "ice_servers": _ice_servers(), "expires_in": _expires_in()}


class _GuestStreams(BaseModel):
    token: str
    cam: str | None = None
    watch: str | None = None
    video: str | None = None
    device: str | None = None
    health: dict | None = None
    #: {kind: "program" | "camera", level, kbps}: Auto would step up.
    want: dict | None = None


@router.post("/live/guest-streams")
def live_guest_streams(body: _GuestStreams, db: Session = Depends(get_db)):
    """What is on air, for a guest (who has a room token but no session)."""
    _require_enabled()
    claims = _claims(body.token)
    found = _valid_invite(db, claims, ("guest",))
    if not found:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This link has expired or was turned off")
    gid = claims["gid"]
    return _poll_answer(
        found[0], db, f"g-{gid}", f"{_guest_name(gid)} (guest)", True, body.cam, body.watch, body.video,
        body.device, _health(body.health),
        _ask(str((body.want or {}).get("kind")), (body.want or {}).get("level"), (body.want or {}).get("kbps"))
        if (body.want or {}).get("kind") in ("program", "camera")
        else None,
    )


class _GuestPublisher(_Publisher):
    token: str


@router.post("/live/guest-publisher")
def live_guest_publisher(body: _GuestPublisher, db: Session = Depends(get_db)):
    """A guest's camera from this window (fork); as live_publisher."""
    _require_enabled()
    claims = _claims(body.token)
    found = _valid_invite(db, claims, ("guest",))
    if not found:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This link has expired or was turned off")
    return _publisher_answer(found[0], f"g-{claims['gid']}", body)


def _token_from(body: dict) -> str | None:
    """MediaMTX passes a Bearer header as ``token``; a ``?token=`` (what a
    browser that cannot set headers would use) arrives in ``query``."""
    if body.get("token"):
        return body["token"]
    if body.get("password"):
        return body["password"]
    q = parse_qs(body.get("query") or "")
    return (q.get("token") or [None])[0]


_LOOPBACK = {"127.0.0.1", "::1"}


def _may_send(project_id: str, who: str, body: dict) -> bool:
    """Only the window or device holding someone's camera may send it (fork).
    It says which it is with ?device= on its WHIP request. One that holds
    nothing yet (a reconnect after the hold lapsed) takes it if it's free.
    A request without a device (a page from before this change) may send
    only while nobody holds the camera."""
    q = parse_qs(body.get("query") or "")
    device = _valid_device((q.get("device") or [None])[0])
    if not device:
        return not _holder(project_id, who)
    return _hold(project_id, who, device) is not False


def check_access(db: Session, body: dict) -> bool:
    """Whether MediaMTX should let this publish or read through."""
    action = body.get("action")
    if action == "api":
        # MediaMTX's control API: only this app, with its derived password.
        return hmac.compare_digest(str(body.get("user") or ""), MTX_API_USER) and hmac.compare_digest(
            str(body.get("password") or ""), _mtx_api_password()
        )
    if action not in ("publish", "read"):
        return False
    m = _PATH.match(body.get("path") or "")
    if not m:
        return False
    if body.get("protocol") == "rtsp":
        # RTSP listens only on MediaMTX's own loopback: the one client is its
        # encoder, reading a program and publishing its lighter copies (-lite,
        # -cell). Anything else over RTSP is refused.
        if body.get("ip") not in _LOOPBACK or not m["program"]:
            return False
        if action == "publish" and m["lite"]:
            _note_encoder(body.get("path") or "", body)
            return True
        return action == "read" and not m["lite"]
    if action == "publish" and m["lite"]:
        return False  # only the encoder above makes the lighter copies
    token = _token_from(body)
    if not token:
        return False
    claims = _claims(token)
    if not claims or claims.get("pid") != m["pid"]:
        return False
    if claims.get("kind") == "guest":
        # A guest watches anything in the room and sends its own camera only,
        # for as long as its link would still be honoured.
        if not _valid_invite(db, claims, ("guest",)):
            return False
        if action == "read":
            return True
        if not (bool(m["gid"]) and m["gid"] == claims.get("gid")):
            return False
        return _may_send(m["pid"], f"g-{m['gid']}", body)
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
            # Your own camera, nobody else's, and from one window at a time.
            if not m["uid"] or m["uid"] != str(uid):
                return False
            if not _may_send(m["pid"], m["uid"], body):
                return False
            minimum = ProjectRole.viewer
    else:
        return False

    try:
        require_project_role(db, uuid.UUID(m["pid"]), user, minimum)
    except HTTPException:
        return False
    return True


# ── What makes the lighter copies (fork) ──────────────────────────────────
# live/encode.sh, in MediaMTX's container, makes Data saver and Cellular on
# the Intel iGPU or in software. An admin's choice is kept in Redis (on disk,
# in its own volume, like a host's fixed upload figure), so updates and
# rebuilds leave it alone. The script says which way it went as it publishes
# (?encoder=&why=), so what's shown is what's running.
ENCODER_MODE_KEY = "live:encoder-mode"
ENCODER_RUNNING_KEY = "live:encoder-running"  # path -> {encoder, why, at}
ENCODER_LAST_KEY = "live:encoder-last"
ENCODER_MODES = ("automatic", "hardware", "software")
_ENCODERS = {"full", "encode", "software"}
_ENCODER_WHYS = {"ok", "chosen", "no-device", "no-encoder", "failed"}


def _encoder_mode() -> str:
    try:
        mode = get_redis().get(ENCODER_MODE_KEY)
    except Exception:
        mode = None
    for m in (mode, settings.live_encoder.strip().lower()):
        if m in ENCODER_MODES:
            return m
    return "automatic"


def _note_encoder(path: str, body: dict) -> None:
    """Which way a lighter copy is being made, as its encoder publishes it."""
    q = parse_qs(body.get("query") or "")
    encoder, why = (q.get("encoder") or [""])[0], (q.get("why") or [""])[0]
    # (Some RTSP clients put their track after the query.)
    encoder, why = encoder.split("/")[0], why.split("/")[0]
    if encoder not in _ENCODERS:
        return
    value = json.dumps({"encoder": encoder, "why": why if why in _ENCODER_WHYS else None, "at": time.time()})
    try:
        r = get_redis()
        r.hset(ENCODER_RUNNING_KEY, path, value)
        r.expire(ENCODER_RUNNING_KEY, 7 * 86400)
        r.set(ENCODER_LAST_KEY, value)
    except Exception:
        logger.warning("live: could not note the encoder", exc_info=True)


@router.get("/live/encoder", include_in_schema=False)
def live_encoder_mode(request: Request):
    """The choice, as one word, for live/encode.sh on the host's loopback.
    Not for the outside: anything that came through the proxy gets a 404."""
    if not settings.live_enabled or request.headers.get("x-forwarded-for") or request.headers.get("cf-ray"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return Response(_encoder_mode(), media_type="text/plain")


def _encoder_answer() -> dict:
    items, fresh = _path_items() if settings.live_enabled else ([], False)
    raw, last = {}, None
    try:
        r = get_redis()
        raw = r.hgetall(ENCODER_RUNNING_KEY) or {}
        last = json.loads(r.get(ENCODER_LAST_KEY) or "null")
    except Exception:
        pass
    running = []
    for item in items or []:
        m = _PATH.match(item.get("name", ""))
        if not m or not m["lite"] or not item.get("ready"):
            continue
        try:
            how = json.loads(raw.get(item["name"]) or "{}")
        except (TypeError, ValueError):
            how = {}
        running.append({"copy": "lite" if m["lite"] == "-lite" else "cell", "encoder": how.get("encoder"), "why": how.get("why")})
    running.sort(key=lambda e: (e["copy"] != "lite", str(e["encoder"])))
    return {"enabled": settings.live_enabled, "mode": _encoder_mode(), "checked": fresh, "running": running, "last": last}


class _EncoderSet(BaseModel):
    mode: Literal["automatic", "hardware", "software"]


@router.get("/instance/live-encoder")
def get_live_encoder(user: User = Depends(require_admin)):
    """Admins: how the Live Room's lighter copies are to be made, and how
    each one on air is being made now (fork)."""
    return _encoder_answer()


@router.put("/instance/live-encoder")
def set_live_encoder(body: _EncoderSet, user: User = Depends(require_admin)):
    """Admins: Automatic, Hardware or Software (fork). A copy already on air
    goes on as it is; the next one to start follows this."""
    try:
        get_redis().set(ENCODER_MODE_KEY, body.mode)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Couldn't save that just now") from exc
    return _encoder_answer()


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
