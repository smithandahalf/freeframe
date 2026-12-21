"""One camera per person, Room Health and upgrade turns (fork)."""

import json
import time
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
    """Enough Redis for these tests, including the router's scripts (each
    runs as one step, as in Redis)."""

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

    def exists(self, key):
        return int(key in self.kv)

    def expire(self, key, seconds):
        return True

    def ttl(self, key):
        return 25 if key in self.kv else -2

    def eval(self, script, n, key, *args):
        v = self.kv.get(key)
        if script is live._HOLD:
            since_key, device = args[0], args[1]
            if v is None:
                self.kv[key] = device
                self.kv[since_key] = args[3]
                return 1
            return 1 if v == device else 0
        if script is live._RENEW:
            return 1 if v == args[0] else 0
        if script is live._RELEASE:
            if v == args[0]:
                del self.kv[key]
                return 1
            return 0
        if script is live._TURN:
            if v is None or v == args[0] or json.loads(v)["device"] == args[2]:
                self.kv[key] = args[0]
                return 1
            return 0
        raise AssertionError("unknown script")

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
    with patch.object(live, "get_redis", return_value=fake), patch.object(live.settings, "live_upload_kbps", 20_000):
        yield fake


def body(device, **kw):
    return live._Publisher(device=device, **kw)


def mtx(device=None):
    return {"query": f"device={device}" if device else ""}


def session(r, who, device, **h):
    live._record_health(PID, who, device, h)


# ── One camera per person ──────────────────────────────────────────────────


def test_first_window_holds_the_camera_and_a_second_is_told(r):
    assert live._publisher_answer(PID, UID, body(A))["publisher"] == "mine"
    with pytest.raises(HTTPException) as e:
        live._publisher_answer(PID, UID, body(B))
    assert e.value.status_code == 409
    assert live._publisher_answer(PID, UID, body(A))["publisher"] == "mine"  # a reconnect


def test_moving_the_camera_here_takes_it_and_the_old_window_is_told(r):
    live._publisher_answer(PID, UID, body(A))
    assert live._publisher_answer(PID, UID, body(B, take=True))["publisher"] == "mine"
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


def test_an_old_window_letting_go_cannot_remove_a_newer_hold(r):
    live._publisher_answer(PID, UID, body(A))
    live._publisher_answer(PID, UID, body(B, take=True))  # taken over meanwhile
    live._publisher_answer(PID, UID, body(A, release=True))  # the old one's late goodbye
    assert live._holder(PID, UID) == B
    live._renew(PID, UID, A)  # nor renew it
    assert live._holder(PID, UID) == B


def test_mediamtx_refuses_the_other_window_so_there_is_no_tug_of_war(r):
    live._publisher_answer(PID, UID, body(A))
    assert live._may_send(str(PID), UID, mtx(A)) is True
    assert live._may_send(str(PID), UID, mtx(B)) is False
    live._publisher_answer(PID, UID, body(B, take=True))
    assert live._may_send(str(PID), UID, mtx(A)) is False
    assert live._may_send(str(PID), UID, mtx(B)) is True


def test_a_window_that_crashed_lets_go_when_its_hold_runs_out(r):
    live._publisher_answer(PID, UID, body(A))
    r.delete(live._publisher_key(PID, UID))  # its 20 s ran out
    assert live._publisher_answer(PID, UID, body(B))["publisher"] == "mine"


def test_only_a_page_that_is_sending_renews_its_hold(r):
    renewed = []
    real = live._renew
    with patch.object(live, "_renew", side_effect=lambda *a: (renewed.append(a), real(*a))):
        live._publisher_answer(PID, UID, body(A))
        live._publisher_state(PID, UID, A, "off")  # joined nothing (denied, failed)
        assert renewed == []
        live._publisher_state(PID, UID, A, "live")
        assert len(renewed) == 1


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
        assert live._publisher_answer(PID, UID, body(A))["publisher"] == "mine"


def test_a_watching_window_does_not_overwrite_the_camera_state(r):
    live._touch_presence(PID, UID, "Mike", False, "live", "live", "on")
    live._touch_presence(PID, UID, "Mike", False, "off", "live", "off", holder=False)
    e = json.loads(r.hget(live._presence_key(PID), UID))
    assert (e["cam"], e["video"]) == ("live", "on")


def test_bad_device_ids_are_refused(r):
    with pytest.raises(HTTPException) as e:
        live._publisher_answer(PID, UID, body("x"))
    assert e.value.status_code == 400


# ── Room Health: per viewing session ───────────────────────────────────────


def test_health_is_sanitised():
    h = live._health({"down": "1500.5", "up": -3, "loss": 400, "lan": "1", "relay": "nope", "level": 7, "cam_profile": "x", "cams_off": "0"})
    assert h == {"down": 1500.5, "loss": 100.0, "lan": True, "cams_off": False}
    assert live._health({}) is None


def test_two_windows_of_one_person_both_count(r):
    """Codex's case: two 6000 kbps windows of one person and a 1600 viewer
    are 13,600, not 7,600."""
    session(r, UID, A, down=6000)
    session(r, UID, B, down=6000)
    session(r, "u2", "device-cccccccc", down=1600)
    room = live._room_upload(PID, live._sessions(PID))
    assert room["upload_kbps"] == 13_600
    assert room["remote"] == 3


def test_the_people_list_stays_one_row_per_person(r):
    live._touch_presence(PID, UID, "Mike", False, "off", "live", "on")
    session(r, UID, A, down=6000)
    session(r, UID, B, down=1600)
    with patch.object(live, "_streams_and_ok", return_value=([], True)):
        out = live._poll_answer(PID, None, UID, "Mike", False, "off", "live", "on", B, {"down": 1600.0}, None)
    assert [p["name"] for p in out["people"]] == ["Mike"]
    assert out["people"][0]["sessions"] == 2
    assert out["room"]["upload_kbps"] == 7600


def test_home_network_sessions_cost_nothing_and_unknown_counts_as_outside(r):
    session(r, "u1", "device-11111111", down=9000, lan=True)
    session(r, "u2", "device-22222222", down=1500)
    room = live._room_upload(PID, live._sessions(PID))
    assert (room["upload_kbps"], room["remote"]) == (1500, 1)


def test_stale_sessions_drop_out(r):
    session(r, "u1", "device-11111111", down=9000)
    key = live._health_key(PID)
    field = next(iter(r.h[key]))
    e = json.loads(r.h[key][field])
    e["at"] = time.time() - 60
    r.h[key][field] = json.dumps(e)
    assert live._room_upload(PID, live._sessions(PID))["upload_kbps"] == 0


# ── Upgrade turns ──────────────────────────────────────────────────────────


def ask(kind, level, kbps):
    return {"kind": kind, "level": level, "kbps": kbps}


def test_the_projected_use_never_passes_the_limit(r):
    """Codex's case: with 13,600 truly in use, a 4,400 upgrade (to 18,000,
    over 17,000) is refused."""
    session(r, UID, A, down=6000)
    session(r, UID, B, down=6000)
    session(r, "u2", "device-cccccccc", down=1600)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, "u2", "device-cccccccc", ask("program", 0, 4400), False, s, room)["status"] == "wait"


def test_a_home_network_program_upgrade_costs_nothing(r):
    session(r, "u1", "device-11111111", down=16_000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    out = live._upgrade(PID, "u2", "device-22222222", ask("program", 0, 4400), True, s, room)
    assert out == {"kind": "program", "level": 0, "status": "granted"}
    assert live._reserved(PID) is None


def test_a_local_camera_upgrade_is_paid_for_by_every_remote_viewer(r):
    """Codex's case: a camera on the home network stepping up still costs
    the upload once per session outside it that receives it."""
    session(r, "sender", "device-55555555", down=0, lan=True)
    for i in range(4):
        session(r, f"viewer{i}", f"device-v{i}vvvvvv", down=4000)  # 16,000 in use
    session(r, "viewer9", "device-v9vvvvvv", down=3000, cams_off=True)  # 19,000; cameras off
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert room["upload_kbps"] == 19_000
    # 250 kbps more per viewer x 4 receiving sessions = 1,000; no room.
    out = live._upgrade(PID, "sender", "device-55555555", ask("camera", 0, 250), True, s, room)
    assert out["status"] == "wait"
    assert live._camera_receivers(s, "sender") == 4


def test_a_camera_upgrade_with_room_reserves_its_full_cost(r):
    session(r, "sender", "device-55555555", lan=True)
    for i in range(3):
        session(r, f"viewer{i}", f"device-v{i}vvvvvv", down=2000)
    s = live._sessions(PID)
    out = live._upgrade(PID, "sender", "device-55555555", ask("camera", 0, 250), True, s, live._room_upload(PID, s))
    assert out["status"] == "granted"
    assert live._reserved(PID)["kbps"] == 750
    # The reservation counts for everyone else's next decision.
    assert live._room_upload(PID, live._sessions(PID))["upload_kbps"] == 6000 + 750


def test_turns_are_one_at_a_time_and_scoped_to_device_kind_and_level(r):
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, "u1", A, ask("program", 1, 900), False, s, room)["status"] == "granted"
    # Someone else waits while it's held.
    assert live._upgrade(PID, "u2", B, ask("program", 1, 900), False, s, live._room_upload(PID, s))["status"] == "wait"
    # The holder asking the same again: the same turn, not extended.
    assert live._upgrade(PID, "u1", A, ask("program", 1, 900), False, s, live._room_upload(PID, s))["status"] == "granted"
    # Never a second reservation alongside the first.
    assert live._room_upload(PID, s)["reserved_kbps"] <= 900


def test_no_ask_no_turn(r):
    assert live._upgrade(PID, "u1", A, None, False, [], {"upload_kbps": 0}) is None
    assert live._ask("program", None, 100) is None
    assert live._ask("camera", 0, 0) is None


def test_the_budget_is_the_rooms_upload_estimate(r):
    # Nobody watching HD yet: HD is charged LIVE_HD_KBPS (8,000) less Data
    # saver's 1,600 = 6,400; 1.2x = 7,680.
    session(r, "u1", "device-11111111", down=20_000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert room["budget_kbps"] == 20_000 and room["estimate"]["why"] == "start"
    assert live._upgrade(PID, "u2", B, ask("program", 0, 4400), False, s, room)["status"] == "wait"  # 17,000 limit
    # A host fixes it at 35,000: 35,000 x 0.85 = 29,750, and 20,000 + 7,680 = 27,680 fits.
    r.set(live.UPLOAD_OVERRIDE_KEY, "35000")
    room = live._room_upload(PID, s)
    assert room["budget_kbps"] == 35_000 and room["estimate"]["manual"]
    assert live._upgrade(PID, "u2", B, ask("program", 0, 4400), False, s, room)["status"] == "granted"


def test_a_poll_answers_publisher_room_and_upgrade(r):
    live._publisher_answer(PID, UID, body(A))
    with patch.object(live, "_streams_and_ok", return_value=([], True)):
        out = live._poll_answer(PID, None, UID, "Mike", False, "off", "live", "on", B, {"down": 2000.0}, ask("program", 1, 600))
    assert out["publisher"] == "elsewhere"
    assert out["room"]["upload_kbps"] == 2000
    assert live._reserved(PID)["kbps"] == 600  # counted from the next poll on
    assert out["upgrade"] == {"kind": "program", "level": 1, "status": "granted", "expires_in": 30}
    assert out["publisher_since"] > 0  # the holder's claim time, to tell a takeover from a stale poll


def test_an_hd_upgrade_is_charged_obs_real_bitrate_once_measured_steadily(r):
    """OBS at 12 Mbps, measured by a director watching HD steadily."""
    session(r, "director", "device-dddddddd", down=12_400, level=0, program_kbps=12_000, steady_s=45)
    s = live._sessions(PID)
    assert live._hd_kbps(s) == 12_000 * live.HD_OVERHEAD + live.HD_AUDIO_KBPS
    room = live._room_upload(PID, s)
    out = live._upgrade(PID, "u2", B, ask("program", 0, 4400), False, s, room)
    assert out["status"] == "wait"  # 17,000 limit
    r.set(live.UPLOAD_OVERRIDE_KEY, "35000")
    room = live._room_upload(PID, s)
    out = live._upgrade(PID, "u2", B, ask("program", 0, 4400), False, s, room)
    assert out["status"] == "granted"
    assert live._reserved(PID)["kbps"] == round(live._hd_kbps(s) - live.LITE_KBPS)


def test_partial_or_unsteady_hd_measurements_do_not_lower_the_estimate(r):
    session(r, "a", "device-aaaaaaa1", level=0, program_kbps=900, steady_s=3)  # just switched
    session(r, "b", "device-bbbbbbb1", level=0, program_kbps=2000)  # no steadiness reported
    session(r, "c", "device-ccccccc1", level=1, program_kbps=1500, steady_s=60)  # not HD
    floor = live.settings.live_hd_kbps * live.HD_OVERHEAD + live.HD_AUDIO_KBPS
    assert live._hd_kbps(live._sessions(PID)) == floor
    # A steady but lower reading never goes under LIVE_HD_KBPS either.
    session(r, "d", "device-ddddddd1", level=0, program_kbps=3000, steady_s=60)
    assert live._hd_kbps(live._sessions(PID)) == floor


def test_a_window_cannot_swap_its_outstanding_turn_for_another_kind(r):
    session(r, "viewer", "device-v1vvvvvv", down=2000)
    s = live._sessions(PID)
    assert live._upgrade(PID, "u1", A, ask("program", 1, 900), False, s, live._room_upload(PID, s))["status"] == "granted"
    # Its camera now asks before the program upgrade has run its course.
    out = live._upgrade(PID, "u1", A, ask("camera", 0, 250), False, s, live._room_upload(PID, s))
    assert out["status"] == "wait"
    assert live._reserved(PID)["kind"] == "program"


def test_a_grant_says_how_long_the_server_holds_it(r):
    s = live._sessions(PID)
    out = live._upgrade(PID, "u1", A, ask("program", 1, 900), False, s, live._room_upload(PID, s))
    assert out["expires_in"] == live.UPGRADE_SECONDS
    again = live._upgrade(PID, "u1", A, ask("program", 1, 900), False, s, live._room_upload(PID, s))
    assert again["expires_in"] == 25  # what's left, not a fresh 30 s


def test_a_takeover_is_stamped_so_a_stale_poll_can_be_told_apart(r):
    first = live._publisher_answer(PID, UID, body(A))
    time.sleep(0.002)
    second = live._publisher_answer(PID, UID, body(B, take=True))
    assert second["since"] > first["since"]
    with patch.object(live, "_streams_and_ok", return_value=([], True)):
        out = live._poll_answer(PID, None, UID, "Mike", False, "live", "live", "on", A, None, None)
    assert out["publisher"] == "elsewhere" and out["publisher_since"] == second["since"]


# ── The upload estimate (services/live_upload) ─────────────────────────────


def test_health_carries_strain_and_what_a_session_wants():
    h = live._health({"down": 1000, "strained": True, "wants": "program", "level": 1})
    assert h["strained"] is True and h["wants"] == "program"
    assert "wants" not in live._health({"down": 1, "wants": "everything"})


def test_shared_congestion_lowers_the_rooms_budget_below_the_start(r):
    for i in range(4):
        session(r, f"p{i}", f"device-0000000{i}", down=3500, loss=9 if i < 3 else 0)
    room = live._room_upload(PID, live._sessions(PID))
    assert room["budget_kbps"] < 20_000
    assert room["estimate"]["why"] == "congested" and room["estimate"]["start_kbps"] == 20_000
    assert room["estimate"]["max_kbps"] == 35_000
    assert room["squeeze"] == 2  # congested now: the program sheds too


def test_trouble_at_home_as_well_leaves_the_budget_alone(r):
    for i in range(3):
        session(r, f"p{i}", f"device-0000000{i}", down=3500, loss=9)
    session(r, "h", "device-0000000h", down=9000, lan=True, strained=True)
    room = live._room_upload(PID, live._sessions(PID))
    assert room["budget_kbps"] == 20_000


def test_over_the_ceiling_one_webcam_is_asked_to_shed_first_not_everyone(r):
    session(r, "host", "device-cccccccc", lan=True, cam_profile="standard", up=400)
    for i in range(4):
        session(r, f"p{i}", f"device-0000000{i}", down=4500, level=0)  # 18,000: over 85% of 20,000
    room = live._room_upload(PID, live._sessions(PID))
    assert room["squeeze"] == 0  # no room-wide downgrade
    assert live._shed_for("device-cccccccc")["kind"] == "camera"
    assert all(live._shed_for(f"device-0000000{i}") is None for i in range(4))


def test_with_no_webcam_to_shed_one_program_feed_outside_steps_down(r):
    for i in range(4):
        session(r, f"p{i}", f"device-0000000{i}", down=4500 + i, level=0)
    live._room_upload(PID, live._sessions(PID))
    asked = [i for i in range(4) if live._shed_for(f"device-0000000{i}")]
    assert asked == [3]  # the heaviest, alone
    assert live._shed_for("device-00000003")["kind"] == "program"


def test_severe_congestion_still_sheds_everything_at_once(r):
    for i in range(4):
        session(r, f"p{i}", f"device-0000000{i}", down=5500, loss=12, level=0)
    room = live._room_upload(PID, live._sessions(PID))
    assert room["squeeze"] == 2


def test_rooms_share_one_home_upload(r):
    other = uuid.uuid4()
    live._record_health(other, "x", "device-xxxxxxxx", {"down": 9000})
    session(r, "u1", "device-11111111", down=6000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert room["upload_kbps"] == 15_000 and room["rooms"] == 2
    # 15,000 at home in all: this room's 6,000 alone would have had room.
    assert live._upgrade(PID, "u2", B, ask("program", 1, 2000), False, s, room)["status"] == "wait"


def test_one_upgrade_turn_for_the_whole_home_upload(r):
    other = uuid.uuid4()
    session(r, "u1", "device-11111111", down=1000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, "u2", B, ask("program", 1, 600), False, s, room)["status"] == "granted"
    # Another room's ask waits for this turn.
    assert live._upgrade(other, "u3", "device-33333333", ask("program", 1, 600), False, s, room)["status"] == "wait"


def test_the_shed_answer_reaches_the_window_in_its_poll(r):
    session(r, "host", A, lan=True, cam_profile="high", up=1500)
    for i in range(4):
        session(r, f"p{i}", f"device-0000000{i}", down=4600, level=0)
    with patch.object(live, "_streams_and_ok", return_value=([], True)):
        out = live._poll_answer(PID, None, UID, "Mike", False, "off", "live", "on", A, {"lan": True, "cam_profile": "high", "up": 1500}, None)
    assert out["shed"]["kind"] == "camera"


def test_the_program_comes_back_before_webcams(r):
    session(r, "viewer", "device-vvvvvvvv", down=1600, level=1, wants="program")
    session(r, UID, A, down=1000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, UID, A, ask("camera", 0, 400), False, s, room)["status"] == "wait"
    # Once nobody outside wants their program back, the camera may come up.
    session(r, "viewer", "device-vvvvvvvv", down=1600, level=1)
    s = live._sessions(PID)
    assert live._upgrade(PID, UID, A, ask("camera", 0, 400), False, s, room)["status"] == "granted"


def test_a_refusal_for_room_tells_the_estimate_the_room_wants_more(r):
    session(r, "u1", "device-11111111", down=16_000)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, "u2", B, ask("program", 1, 1200), False, s, room)["status"] == "wait"
    # With what it would cost, so a probe can be sized for it.
    assert float(r.get(live.UPLOAD_WANTED_KEY)) == 1200


def test_a_fixed_figure_wins_and_clearing_it_returns_to_the_estimate(r):
    r.set(live.UPLOAD_OVERRIDE_KEY, "28000")
    room = live._room_upload(PID, [])
    assert room["budget_kbps"] == 28_000 and room["estimate"]["why"] == "manual"
    r.delete(live.UPLOAD_OVERRIDE_KEY)
    assert live._room_upload(PID, [])["budget_kbps"] == 20_000


def test_a_lowered_maximum_applies_to_the_saved_estimate_at_once(r):
    from apps.api.services import live_upload

    saved = live_upload.fresh(20_000)
    saved.update(confirmed=24_000, why="learned")
    r.set(live.UPLOAD_KEY, json.dumps(saved))
    with patch.object(live.settings, "live_upload_max_kbps", 21_000):
        assert live._room_upload(PID, [])["budget_kbps"] == 21_000


def test_a_webcam_in_one_room_is_not_shed_for_another_rooms_viewer(r):
    other = uuid.uuid4()
    session(r, "host", "device-cccccccc", lan=True, cam_profile="high", up=1500)
    live._record_health(other, "far", "device-ffffffff", {"down": 18_000, "level": 0})
    live._room_upload(PID, live._sessions(PID))
    assert live._shed_for("device-cccccccc") is None
    assert live._shed_for("device-ffffffff")["kind"] == "program"


# ── The signed-in poll itself (the HTTP endpoint) ──────────────────────────


def test_a_signed_in_poll_reports_strain_and_what_it_wants_as_a_guest_poll_does(r, client, auth_headers, test_user):
    """Codex's case: the member endpoint dropped strained and wants."""
    sample = {
        "cam": "off", "watch": "live", "video": "on", "device": "device-vvvvvvvv",
        "level": "1", "down": "1600", "loss": "0.4", "strained": "1", "wants": "program",
    }
    with (
        patch.object(live, "_require_enabled"),
        patch.object(live, "require_project_role"),
        patch.object(live, "_streams_and_ok", return_value=([], True)),
    ):
        res = client.get(f"/projects/{PID}/live/streams", params=sample, headers=auth_headers)
    assert res.status_code == 200, res.text
    mine = next(s for s in live._sessions(PID) if s["device"] == "device-vvvvvvvv")
    assert mine["who"] == str(test_user.id)
    assert mine["h"]["strained"] is True and mine["h"]["wants"] == "program"
    # The same numbers as a guest's poll would record.
    assert mine["h"] == live._health({k: v for k, v in sample.items() if k in ("level", "down", "loss", "strained", "wants")})
    # And the program comes back before webcams: someone's camera upgrade
    # waits (no upgrade turn is held: it's the priority that holds it).
    assert live._reserved() is None
    session(r, "host", A, down=500)
    s = live._sessions(PID)
    room = live._room_upload(PID, s)
    assert live._upgrade(PID, "host", A, ask("camera", 0, 400), False, s, room)["status"] == "wait"
