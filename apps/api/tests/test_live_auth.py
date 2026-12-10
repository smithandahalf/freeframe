"""Live Room: MediaMTX's auth hook lets through exactly who it should.

Every publish and read MediaMTX sees is posted to ``/live/auth``. These drive
``check_access`` with a mocked session and permission check: the token rules
(audience, project, kind, OBS key version) are the logic under test.
"""
import time
import uuid
from unittest.mock import MagicMock, patch

import jwt
import pytest
from fastapi import HTTPException

from apps.api.config import settings
from apps.api.models.project import ProjectRole
from apps.api.models.user import UserStatus
from apps.api.routers import live

PID = str(uuid.uuid4())
UID = str(uuid.uuid4())
OTHER = str(uuid.uuid4())

PROGRAM = f"live-media/p/{PID}/program"
MY_CAM = f"live-media/p/{PID}/cam-{UID}"
THEIR_CAM = f"live-media/p/{PID}/cam-{OTHER}"
GID = "a" * 32
GUEST_CAM = f"live-media/p/{PID}/cam-g-{GID}"
OTHER_GUEST_CAM = f"live-media/p/{PID}/cam-g-{'b' * 32}"

ROLE_RANK = {ProjectRole.viewer: 0, ProjectRole.reviewer: 1, ProjectRole.editor: 2, ProjectRole.owner: 3}


def token(kind="room", pid=PID, sub=UID, aud=live.AUDIENCE, exp=3600, **extra):
    now = int(time.time())
    return jwt.encode(
        {"sub": sub, "pid": pid, "kind": kind, "aud": aud, "iat": now, "exp": now + exp, **extra},
        settings.jwt_secret,
        algorithm="HS256",
    )


@pytest.fixture
def env():
    """A live user whose project role the test sets, and an OBS key at version 3."""
    state = {"role": ProjectRole.editor, "ver": 3}
    db = MagicMock()
    user = MagicMock(status=UserStatus.active)
    db.get.return_value = user

    def fake_role(_db, _pid, _user, minimum, **_kw):
        if ROLE_RANK[state["role"]] < ROLE_RANK[minimum]:
            raise HTTPException(status_code=403)
        return MagicMock(role=state["role"])

    state["guest_ver"] = 0
    with patch.object(live, "require_project_role", side_effect=fake_role), \
         patch.object(live, "_obs_key_version", side_effect=lambda _pid: state["ver"]), \
         patch.object(live, "_guest_version", side_effect=lambda _pid: state["guest_ver"]):
        yield db, state, user


def allowed(db, action, path, tok, where="token"):
    body = {"action": action, "path": path, "protocol": "webrtc"}
    if where == "token":
        body["token"] = tok
    else:
        body["query"] = f"token={tok}"
    return live.check_access(db, body)


def test_any_member_can_watch(env):
    db, state, _ = env
    state["role"] = ProjectRole.viewer
    assert allowed(db, "read", PROGRAM, token())
    assert allowed(db, "read", THEIR_CAM, token())


def test_a_token_in_the_query_string_works_too(env):
    db, _, _ = env
    assert allowed(db, "read", PROGRAM, token(), where="query")


def test_you_publish_your_own_camera_only(env):
    db, state, _ = env
    state["role"] = ProjectRole.viewer
    assert allowed(db, "publish", MY_CAM, token())
    assert not allowed(db, "publish", THEIR_CAM, token())


def test_publishing_the_program_from_a_browser_needs_editor(env):
    db, state, _ = env
    state["role"] = ProjectRole.reviewer
    assert not allowed(db, "publish", PROGRAM, token())
    state["role"] = ProjectRole.editor
    assert allowed(db, "publish", PROGRAM, token())


def test_obs_key_publishes_the_program_while_current(env):
    db, _, _ = env
    assert allowed(db, "publish", PROGRAM, token("obs", ver=3))


def test_a_regenerated_obs_key_revokes_the_old_one(env):
    db, state, _ = env
    state["ver"] = 4
    assert not allowed(db, "publish", PROGRAM, token("obs", ver=3))


def test_obs_key_cannot_watch_or_publish_a_camera(env):
    db, _, _ = env
    assert not allowed(db, "read", PROGRAM, token("obs", ver=3))
    assert not allowed(db, "publish", MY_CAM, token("obs", ver=3))


def test_obs_key_dies_with_its_creators_edit_rights(env):
    db, state, _ = env
    state["role"] = ProjectRole.reviewer
    assert not allowed(db, "publish", PROGRAM, token("obs", ver=3))


def test_a_token_for_another_project_is_refused(env):
    db, _, _ = env
    assert not allowed(db, "read", PROGRAM, token(pid=str(uuid.uuid4())))


def test_a_session_token_is_not_a_room_token(env):
    db, _, _ = env
    session_like = jwt.encode({"sub": UID, "exp": int(time.time()) + 60}, settings.jwt_secret, algorithm="HS256")
    assert not allowed(db, "read", PROGRAM, session_like)
    assert not allowed(db, "read", PROGRAM, token(aud="something-else"))


def test_expired_or_missing_tokens_are_refused(env):
    db, _, _ = env
    assert not allowed(db, "read", PROGRAM, token(exp=-10))
    assert not live.check_access(db, {"action": "read", "path": PROGRAM})


def test_removed_or_deactivated_users_are_refused(env):
    db, state, user = env
    user.status = UserStatus.deactivated
    assert not allowed(db, "read", PROGRAM, token())
    db.get.return_value = None
    assert not allowed(db, "read", PROGRAM, token())


def test_paths_outside_the_room_and_other_actions_are_refused(env):
    db, _, _ = env
    assert not allowed(db, "read", f"live-media/p/{PID}/secret", token())
    assert not allowed(db, "read", f"p/{PID}/program", token())
    assert not live.check_access(db, {"action": "api", "path": PROGRAM, "token": token()})
    assert not live.check_access(db, {"action": "playback", "path": PROGRAM, "token": token()})


def test_hook_answers_401_when_live_is_off(client):
    with patch.object(settings, "live_enabled", False):
        r = client.post("/live/auth", json={"action": "read", "path": PROGRAM, "token": token()})
    assert r.status_code == 401


def test_hook_answers_200_for_an_allowed_read(client):
    with patch.object(settings, "live_enabled", True), \
         patch.object(live, "check_access", return_value=True):
        r = client.post("/live/auth", json={"action": "read", "path": PROGRAM, "token": "x"})
    assert r.status_code == 200


# ─── Guests (a director with a link, not a project member) ──────────────────

def guest(**extra):
    claims = {"gid": GID, "ver": 0}
    claims.update(extra)
    return token("guest", **claims)


def test_a_guest_watches_everything_in_the_room(env):
    db, _, _ = env
    assert allowed(db, "read", PROGRAM, guest())
    assert allowed(db, "read", THEIR_CAM, guest())
    assert allowed(db, "read", OTHER_GUEST_CAM, guest())


def test_a_guest_sends_its_own_camera_and_nothing_else(env):
    db, _, _ = env
    assert allowed(db, "publish", GUEST_CAM, guest())
    assert not allowed(db, "publish", OTHER_GUEST_CAM, guest())
    assert not allowed(db, "publish", PROGRAM, guest())
    assert not allowed(db, "publish", MY_CAM, guest())


def test_revoking_guest_links_shuts_guests_out(env):
    db, state, _ = env
    state["guest_ver"] = 1
    assert not allowed(db, "read", PROGRAM, guest())


def test_a_guest_is_out_once_the_inviter_cannot_edit(env):
    db, state, _ = env
    state["role"] = ProjectRole.reviewer
    assert not allowed(db, "read", PROGRAM, guest())


def test_an_invite_itself_is_not_a_room_token(env):
    db, _, _ = env
    assert not allowed(db, "read", PROGRAM, token("invite", ver=0))


def test_members_cannot_publish_to_a_guest_camera(env):
    db, _, _ = env
    assert not allowed(db, "publish", GUEST_CAM, token())


def test_guest_join_needs_a_current_invite(client):
    with patch.object(settings, "live_enabled", True), \
         patch.object(live, "_valid_invite", return_value=None):
        r = client.post(f"/live/guest/{token('invite', ver=0)}", json={"name": "Dana"})
    assert r.status_code == 403


def test_guest_join_hands_out_a_guest_token_for_its_own_camera(client, mock_db):
    redis = MagicMock()
    mock_db.get.return_value = MagicMock(name="Project")
    with patch.object(settings, "live_enabled", True), \
         patch.object(live, "_valid_invite", return_value=(uuid.UUID(PID), MagicMock())), \
         patch.object(live, "get_redis", return_value=redis), \
         patch.object(live, "_streams", return_value=[]):
        r = client.post(f"/live/guest/{token('invite', ver=0)}", json={"name": "  Dana   Director "})
    assert r.status_code == 200
    body = r.json()
    claims = jwt.decode(body["token"], settings.jwt_secret, algorithms=["HS256"], audience=live.AUDIENCE)
    assert claims["kind"] == "guest"
    assert body["my_cam"] == f"/live-media/p/{PID}/cam-g-{claims['gid']}"
    redis.set.assert_called_once()
    assert redis.set.call_args.args[1] == "Dana Director"


# ─── Data saver: the program's lighter copy ─────────────────────────────────

LITE = f"live-media/p/{PID}/program-lite"


def test_everyone_who_can_watch_can_watch_the_lighter_copy(env):
    db, state, _ = env
    state["role"] = ProjectRole.viewer
    assert allowed(db, "read", LITE, token())
    # A guest's link holds while its inviter (the same mocked user) can edit.
    state["role"] = ProjectRole.editor
    assert allowed(db, "read", LITE, guest())


def test_nobody_publishes_the_lighter_copy_over_webrtc(env):
    db, _, _ = env
    assert not allowed(db, "publish", LITE, token())
    assert not allowed(db, "publish", LITE, token("obs", ver=3))


def test_the_loopback_encoder_reads_the_program_and_publishes_the_copy(env):
    db, _, _ = env
    rtsp = {"protocol": "rtsp", "ip": "127.0.0.1"}
    assert live.check_access(db, {**rtsp, "action": "read", "path": PROGRAM})
    assert live.check_access(db, {**rtsp, "action": "publish", "path": LITE})
    # ...and nothing else, and only from loopback.
    assert not live.check_access(db, {**rtsp, "action": "publish", "path": PROGRAM})
    assert not live.check_access(db, {**rtsp, "action": "read", "path": MY_CAM})
    assert not live.check_access(db, {"protocol": "rtsp", "ip": "172.18.0.4", "action": "read", "path": PROGRAM})


CELL = f"live-media/p/{PID}/program-cell"


def test_the_cellular_copy_follows_the_same_rules(env):
    db, state, _ = env
    state["role"] = ProjectRole.viewer
    assert allowed(db, "read", CELL, token())
    assert not allowed(db, "publish", CELL, token("obs", ver=3))
    rtsp = {"protocol": "rtsp", "ip": "127.0.0.1"}
    assert live.check_access(db, {**rtsp, "action": "publish", "path": CELL})
    assert not live.check_access(db, {**rtsp, "action": "read", "path": CELL})
    # Only the two named copies: no other suffix gets through.
    assert not allowed(db, "read", f"live-media/p/{PID}/program-hd", token())


# ─── MediaMTX control API (it listens on the host now, so it asks the hook) ──

def test_the_control_api_takes_only_the_apps_derived_credentials(env):
    db, _, _ = env
    user, password = live._mtx_auth()
    assert live.check_access(db, {"action": "api", "user": user, "password": password})
    assert not live.check_access(db, {"action": "api", "user": user, "password": "guess"})
    assert not live.check_access(db, {"action": "api", "user": "admin", "password": password})
    assert not live.check_access(db, {"action": "api"})
    # A room token is no key to the control API.
    assert not live.check_access(db, {"action": "api", "token": token()})


def test_the_control_api_password_follows_the_app_secret():
    first = live._mtx_api_password()
    with patch.object(settings, "jwt_secret", "a-different-secret"):
        assert live._mtx_api_password() != first
