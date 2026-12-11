"""Cloudflare TURN for the Live Room (fork)."""
import json
from unittest.mock import MagicMock, patch

from apps.api.routers import live


class _R:
    def __init__(self):
        self.d = {}

    def get(self, k):
        return self.d.get(k)

    def set(self, k, v, ex=None):
        self.d[k] = v


def _settings(**kw):
    s = MagicMock()
    s.live_stun_urls = "stun:stun.l.google.com:19302"
    s.cloudflare_turn_key_id = kw.get("key", "")
    s.cloudflare_turn_api_token = kw.get("token", "")
    return s


def test_off_without_keys():
    with patch.object(live, "settings", _settings()):
        assert live._ice_servers() == [{"urls": ["stun:stun.l.google.com:19302"]}]


def test_asks_cloudflare_once_and_caches():
    turn = [{"urls": ["turn:turn.cloudflare.com:3478?transport=udp"], "username": "u", "credential": "c"}]
    resp = MagicMock()
    resp.json.return_value = {"iceServers": turn}
    r = _R()
    with patch.object(live, "settings", _settings(key="k", token="t")), \
         patch("apps.api.services.redis_service.get_redis", return_value=r), \
         patch.object(live.httpx, "post", return_value=resp) as post:
        a = live._ice_servers()
        b = live._ice_servers()
    assert a == b == [{"urls": ["stun:stun.l.google.com:19302"]}] + turn
    post.assert_called_once()
    assert post.call_args.kwargs["headers"] == {"Authorization": "Bearer t"}
    assert json.loads(r.d[live.TURN_CACHE_KEY]) == turn


def test_cloudflare_down_means_no_relay_not_an_error():
    with patch.object(live, "settings", _settings(key="k", token="t")), \
         patch("apps.api.services.redis_service.get_redis", side_effect=RuntimeError), \
         patch.object(live.httpx, "post", side_effect=RuntimeError("down")):
        assert live._ice_servers() == [{"urls": ["stun:stun.l.google.com:19302"]}]
