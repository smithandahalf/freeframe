"""Live Room presence: everyone in the room shows, camera or not.

Streams alone only show people whose media got through, so someone whose
network blocked it looked like nobody was there. Each streams poll records
the caller; entries not refreshed within PRESENCE_TTL drop out.
"""
import uuid
from unittest.mock import patch

from apps.api.routers import live

PID = uuid.uuid4()


class FakeRedis:
    def __init__(self):
        self.h = {}

    def hset(self, key, field, value):
        self.h.setdefault(key, {})[field] = value

    def hgetall(self, key):
        return dict(self.h.get(key, {}))

    def hdel(self, key, *fields):
        for f in fields:
            self.h.get(key, {}).pop(f, None)

    def expire(self, key, seconds):
        pass


def test_present_people_are_listed_with_their_state():
    r = FakeRedis()
    with patch.object(live, "get_redis", return_value=r):
        live._touch_presence(PID, "u1", "Mike", False, "live", "live")
        live._touch_presence(PID, "g-abc", "Kate (guest)", True, "failed", "failed")
        people = live._people(PID)
    assert [(p["name"], p["cam"], p["watch"]) for p in people] == [
        ("Mike", "live", "live"),
        ("Kate (guest)", "failed", "failed"),  # guests after members
    ]


def test_unknown_states_are_normalised():
    r = FakeRedis()
    with patch.object(live, "get_redis", return_value=r):
        live._touch_presence(PID, "u1", "Mike", False, "<script>", None)
        (p,) = live._people(PID)
    assert p["cam"] == "off" and p["watch"] == "connecting"


def test_people_who_stop_polling_drop_out():
    r = FakeRedis()
    with patch.object(live, "get_redis", return_value=r), patch.object(live.time, "time", return_value=1000.0):
        live._touch_presence(PID, "u1", "Mike", False, "off", "live")
    with patch.object(live, "get_redis", return_value=r), \
         patch.object(live.time, "time", return_value=1000.0 + live.PRESENCE_TTL + 1):
        assert live._people(PID) == []
    assert r.hgetall(live._presence_key(PID)) == {}  # and are cleaned up


def test_redis_down_means_no_people_not_an_error():
    with patch.object(live, "get_redis", side_effect=RuntimeError("down")):
        live._touch_presence(PID, "u1", "Mike", False, "off", "live")
        assert live._people(PID) == []


def test_camera_picture_state_is_carried_and_normalised():
    r = FakeRedis()
    with patch.object(live, "get_redis", return_value=r):
        live._touch_presence(PID, "u1", "Mike", False, "live", "live", "off")
        live._touch_presence(PID, "u2", "Kate", False, "live", "live", "<img>")
        live._touch_presence(PID, "u3", "Old browser", False, "live", "live")
        people = {p["name"]: p["video"] for p in live._people(PID)}
    assert people == {"Mike": "off", "Kate": "on", "Old browser": "on"}


# ── Credentials renewal (fork) ────────────────────────────────────────────


def test_credentials_last_the_token_or_less_when_relay_runs_out_sooner():
    r = FakeRedis()
    r.ttl = lambda key: 3600  # an hour left of the 20-hour cache
    with patch.object(live, "get_redis", return_value=r), patch.object(
        live.settings, "cloudflare_turn_key_id", "k"
    ), patch.object(live.settings, "cloudflare_turn_api_token", "t"):
        assert live._expires_in() == 3600 + 4 * 3600
    with patch.object(live.settings, "cloudflare_turn_key_id", ""):
        assert live._expires_in() == live.ROOM_TOKEN_SECONDS


def test_a_guest_renews_as_the_same_guest():
    import jwt

    r = FakeRedis()
    old = live._sign({"sub": str(uuid.uuid4()), "pid": str(PID), "kind": "guest", "gid": "abc", "ver": 0}, 60)
    with patch.object(live, "_require_enabled"), patch.object(
        live, "_valid_invite", return_value=(PID, object())
    ), patch.object(live, "get_redis", return_value=r), patch.object(live, "_ice_servers", return_value=[]), patch.object(
        live, "_expires_in", return_value=100
    ):
        out = live.live_guest_renew(live._GuestRenew(token=old), db=None)
    claims = jwt.decode(out["token"], live.settings.jwt_secret, algorithms=["HS256"], audience=live.AUDIENCE)
    assert claims["gid"] == "abc" and claims["kind"] == "guest" and claims["pid"] == str(PID)
    assert claims["exp"] - claims["iat"] == live.ROOM_TOKEN_SECONDS
    assert out["expires_in"] == 100


def test_a_guest_whose_link_was_turned_off_cannot_renew():
    import pytest
    from fastapi import HTTPException

    with patch.object(live, "_require_enabled"), patch.object(live, "_valid_invite", return_value=None):
        with pytest.raises(HTTPException) as e:
            live.live_guest_renew(live._GuestRenew(token="x"), db=None)
    assert e.value.status_code == 403
