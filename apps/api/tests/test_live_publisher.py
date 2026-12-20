"""One camera per person, Room Health and upgrade turns (fork)."""

import json
import uuid
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from apps.api.routers import live

PID = uuid.uuid4()
UID = str(uuid.uuid4())
A = "device-aaaaaaaa"
B = "device-bbbbbbbb"


class FakeRedis:
    def __init__(self):
        self.kv = {}
        self.h = {}

    def set(self, key, value, nx=False, ex=None):
        if nx and key in self.kv:
            return None
        self.kv[key] = value
        return True

    def get(self, key):
        return self.kv.get(key)

    def delete(self, key):
        self.kv.pop(key, None)

    def expire(self, key, seconds):
        return True

    def hset(self, key, field, value):
        self.h.setdefault(key, {})[field] = value

    def hget(self, key, field):
        return self.h.get(key, {}).get(field)

    def hgetall(self, key):
        return dict(self.h.get(key, {}))

    def hdel(self, key, *fields):
        for f in fields:
            self.h.get(key, {}).pop(f, None)


@pytest.fixture
def r():
    fake = FakeRedis()
    with patch.object(live, "get_redis", return_value=fake):
        yield fake


def body(device, **kw):
    return live._Publisher(device=device, **kw)


def mtx(device=None, uid=UID):
    q = f"device={device}" if device else ""
    return {"query": q}


# ── One camera per person ──────────────────────────────────────────────────


def test_first_window_holds_the_camera_and_a_second_is_told(r):
    assert live._publisher_answer(PID, UID, body(A)) == {"publisher": "mine"}
    with pytest.raises(HTTPException) as e:
        live._publisher_answer(PID, UID, body(B))
    assert e.value.status_code == 409
    # Asking again from the holder is fine (a reconnect).
    assert live._publisher_answer(PID, UID, body(A)) == {"publisher": "mine"}


def test_moving_the_camera_here_takes_it_and_the_old_window_is_told(r):
    live._publisher_answer(PID, UID, body(A))
    assert live._publisher_answer(PID, UID, body(B, take=True)) == {"publisher": "mine"}
    assert live._publisher_state(PID, UID, A) == "elsewhere"
    assert live._publisher_state(PID, UID, B) == "mine"


def test_simultaneous_joins_one_wins(r):
    results = []
    for d in (A, B):
        try:
            results.append(live._publisher_answer(PID, UID, body(d))["publisher"])
        except HTTPException as e:
            results.append(e.status_code)
    assert sorted(map(str, results)) == ["409", "mine"]


def test_mediamtx_refuses_the_other_window_so_there_is_no_tug_of_war(r):
    live._publisher_answer(PID, UID, body(A))
    assert live._may_send(str(PID), UID, mtx(A)) is True
    assert live._may_send(str(PID), UID, mtx(B)) is False
    # Moved: now the old window's reconnects are the ones refused.
    live._publisher_answer(PID, UID, body(B, take=True))
    assert live._may_send(str(PID), UID, mtx(A)) is False
    assert live._may_send(str(PID), UID, mtx(B)) is True


def test_a_window_that_crashed_lets_go_when_its_hold_runs_out(r):
    live._publisher_answer(PID, UID, body(A))
    r.delete(live._publisher_key(PID, UID))  # its 20 s ran out: no polls renewed it
    assert live._publisher_answer(PID, UID, body(B)) == {"publisher": "mine"}


def test_leaving_lets_go_but_only_the_holder_can(r):
    live._publisher_answer(PID, UID, body(A))
    live._publisher_answer(PID, UID, body(B, release=True))  # not the holder: no effect
    assert live._holder(PID, UID) == A
    live._publisher_answer(PID, UID, body(A, release=True))
    assert live._holder(PID, UID) is None


def test_a_reconnect_after_the_hold_lapsed_takes_it_back_if_free(r):
    assert live._may_send(str(PID), UID, mtx(A)) is True
    assert live._holder(PID, UID) == A


def test_an_old_page_without_a_device_sends_only_while_nobody_holds_it(r):
    assert live._may_send(str(PID), UID, mtx()) is True
    live._publisher_answer(PID, UID, body(A))
    assert live._may_send(str(PID), UID, mtx()) is False


def test_without_redis_nothing_is_enforced():
    with patch.object(live, "get_redis", side_effect=RuntimeError("down")):
        assert live._may_send(str(PID), UID, mtx(A)) is True
        assert live._publisher_answer(PID, UID, body(A)) == {"publisher": "mine"}


def test_a_watching_window_does_not_overwrite_the_camera_state(r):
    live._touch_presence(PID, UID, "Mike", False, "live", "live", "on")
    live._touch_presence(PID, UID, "Mike", False, "off", "live", "off", holder=False)
    e = json.loads(r.hget(live._presence_key(PID), UID))
    assert (e["cam"], e["video"]) == ("live", "on")


def test_bad_device_ids_are_refused(r):
    with pytest.raises(HTTPException) as e:
        live._publisher_answer(PID, UID, body("x"))
    assert e.value.status_code == 400
    assert live._valid_device("a/b" * 10) is None


# ── Room Health ────────────────────────────────────────────────────────────


def test_health_is_sanitised():
    h = live._health({"down": "1500.5", "up": -3, "loss": 400, "lan": "1", "relay": "nope", "level": 7, "cam_profile": "x"})
    assert h == {"down": 1500.5, "loss": 100.0, "lan": True}
    assert live._health({}) is None


def test_room_upload_counts_people_outside_the_home_network():
    people = [
        {"health": {"down": 3000, "lan": False}},
        {"health": {"down": 1500}},  # unknown network: counted as outside
        {"health": {"down": 9000, "lan": True}},
        {"name": "no numbers yet"},
    ]
    with patch.object(live.settings, "live_upload_kbps", 20_000):
        room = live._room_upload(people)
    assert room == {"upload_kbps": 4500, "budget_kbps": 20_000, "remote": 2, "reporting": 3}


def test_upgrades_need_headroom_and_take_turns(r):
    room = {"upload_kbps": 10_000, "budget_kbps": 20_000}
    # 17,000 x 0.85 - 10,000 = 7,000 of room: 4,500 extra needs 5,400.
    assert live._upgrade(PID, "u1", 4500, False, room) == "granted"
    assert live._upgrade(PID, "u1", 4500, False, room) == "granted"  # still their turn
    assert live._upgrade(PID, "u2", 1000, False, room) == "wait"  # someone else's turn
    r.delete(f"live:upgrade:{PID}")
    assert live._upgrade(PID, "u2", 7000, False, room) == "wait"  # not enough room
    assert live._upgrade(PID, "u3", 7000, True, room) == "granted"  # on the home network
    assert live._upgrade(PID, "u4", None, False, room) is None


def test_a_poll_answers_publisher_room_and_upgrade(r):
    live._publisher_answer(PID, UID, body(A))
    with patch.object(live, "_streams_and_ok", return_value=([], True)):
        out = live._poll_answer(PID, None, UID, "Mike", False, "off", "live", "on", B, {"down": 2000.0}, 600)
    assert out["publisher"] == "elsewhere"
    assert out["room"]["upload_kbps"] == 2000
    assert out["upgrade"] == "granted"
