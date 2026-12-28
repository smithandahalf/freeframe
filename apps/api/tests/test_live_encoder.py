"""Live Room: what makes the lighter copies, chosen and told (fork)."""
import json
import uuid
from unittest.mock import MagicMock, patch

import pytest

from apps.api.config import settings
from apps.api.routers import live

PID = str(uuid.uuid4())
LITE = f"live-media/p/{PID}/program-lite"
CELL = f"live-media/p/{PID}/program-cell"


class _R:
    def __init__(self):
        self.h, self.v, self.ttl = {}, {}, {}

    def hset(self, k, f, v):
        self.h.setdefault(k, {})[f] = v

    def hgetall(self, k):
        return dict(self.h.get(k, {}))

    def get(self, k):
        return self.v.get(k)

    def set(self, k, v, ex=None):
        self.v[k], self.ttl[k] = v, ex

    def expire(self, *a):
        pass


@pytest.fixture
def r(monkeypatch):
    fake = _R()
    monkeypatch.setattr(live, "get_redis", lambda: fake)
    monkeypatch.setattr(settings, "live_enabled", True)
    monkeypatch.setattr(settings, "live_encoder", "automatic")
    return fake


def publish(path, query, ip="127.0.0.1", protocol="rtsp"):
    return live.check_access(MagicMock(), {"action": "publish", "path": path, "protocol": protocol, "ip": ip, "query": query})


def on_air(*paths):
    return patch.object(live, "_path_items", return_value=([{"name": p, "ready": True} for p in paths], True))


def test_it_starts_automatic_and_a_choice_stays(r):
    assert live._encoder_mode() == "automatic"
    with on_air():
        live.set_live_encoder(live._EncoderSet(mode="software"), user=MagicMock())
    assert live._encoder_mode() == "software"
    # No expiry: updates and rebuilds keep it.
    assert r.ttl[live.ENCODER_MODE_KEY] is None


def test_the_environment_decides_until_someone_chooses(r, monkeypatch):
    monkeypatch.setattr(settings, "live_encoder", "Software")
    assert live._encoder_mode() == "software"
    r.set(live.ENCODER_MODE_KEY, "hardware")
    assert live._encoder_mode() == "hardware"
    monkeypatch.setattr(settings, "live_encoder", "nonsense")
    r.v.clear()
    assert live._encoder_mode() == "automatic"


def test_what_runs_is_what_published(r):
    assert publish(LITE, "encoder=full&why=ok")
    assert publish(CELL, "encoder=software&why=failed")
    with on_air(LITE, CELL, f"live-media/p/{PID}/program"):
        got = live._encoder_answer()
    assert got["running"] == [
        {"copy": "lite", "encoder": "full", "why": "ok"},
        {"copy": "cell", "encoder": "software", "why": "failed"},
    ]
    assert got["last"]["encoder"] == "software"
    # Off air again: not said to be running.
    with on_air():
        assert live._encoder_answer()["running"] == []


def test_an_odd_word_is_not_noted_and_nothing_else_gets_in(r):
    assert publish(LITE, "encoder=<script>&why=ok")
    assert publish(LITE, "")
    assert r.h == {}
    assert not publish(LITE, "encoder=full", ip="203.0.113.9")
    assert not publish(LITE, "encoder=full", protocol="webrtc")
    assert not publish(f"live-media/p/{PID}/program", "encoder=full")
    assert r.h == {}


def test_a_track_after_the_query_is_left_off(r):
    assert publish(LITE, "encoder=encode&why=ok/streamid=0")
    assert json.loads(r.h[live.ENCODER_RUNNING_KEY][LITE])["why"] == "ok"


def test_redis_down_never_stops_a_copy(monkeypatch):
    def down():
        raise ConnectionError

    monkeypatch.setattr(live, "get_redis", down)
    monkeypatch.setattr(settings, "live_encoder", "automatic")
    assert publish(LITE, "encoder=full&why=ok")
    assert live._encoder_mode() == "automatic"


def test_the_script_gets_one_word_and_the_outside_gets_nothing(client, r):
    got = client.get("/live/encoder")
    assert (got.status_code, got.text) == (200, "automatic")
    assert client.get("/live/encoder", headers={"X-Forwarded-For": "203.0.113.9"}).status_code == 404


def test_only_an_admin_sees_or_sets_it(client, auth_headers, test_user, r):
    test_user.is_superadmin = False
    assert client.get("/instance/live-encoder", headers=auth_headers).status_code == 403
    assert client.put("/instance/live-encoder", headers=auth_headers, json={"mode": "software"}).status_code == 403
    test_user.is_superadmin = True
    with on_air():
        assert client.put("/instance/live-encoder", headers=auth_headers, json={"mode": "software"}).json()["mode"] == "software"
        assert client.put("/instance/live-encoder", headers=auth_headers, json={"mode": "magic"}).status_code == 422
