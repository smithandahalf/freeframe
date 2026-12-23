"""Playlists signed in one batch, and kept for the viewers they're right for (fork)."""
import threading
import time
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import jwt
import pytest

from apps.api.config import settings
from apps.api.routers import hls_proxy as proxy
from apps.api.services import s3_service
from apps.api.services.playlist_cache import PlaylistCache, playlists
from apps.api.services.presign_batch import derive_get_urls

SEGMENTS = 3000  # 100 minutes at two seconds


def film(n=SEGMENTS):
    return "\n".join(["#EXTM3U", "#EXT-X-VERSION:7", '#EXT-X-MAP:URI="init_0.mp4"']
                     + [x for i in range(n) for x in ("#EXTINF:2.000000,", f"seg_{i:03d}.m4s")]
                     + ["#EXT-X-ENDLIST"])


def token(seconds=86400, prefix="hls/proj/ver"):
    return jwt.encode({"sub": "hls", "pfx": prefix, "exp": datetime.now(timezone.utc) + timedelta(seconds=seconds)},
                      settings.jwt_secret, algorithm=settings.jwt_algorithm)


def fetch(content, tok, path="0/playlist.m3u8"):
    s3 = MagicMock()
    s3.get_object.return_value = {"Body": MagicMock(read=MagicMock(return_value=content.encode()))}
    with patch.object(proxy, "get_s3_client", return_value=s3):
        return proxy.hls_proxy(path, token=tok).body.decode()


@pytest.fixture(autouse=True)
def _fresh():
    playlists.clear()
    playlists.hits = playlists.misses = 0
    yield
    playlists.clear()


@pytest.fixture(params=[
    dict(s3_storage="minio", s3_public_endpoint="http://192.168.1.20:9000"),
    dict(s3_storage="minio", s3_public_endpoint="https://nas.example.ts.net:8443"),
    dict(s3_storage="minio", s3_public_endpoint="https://media.example.com"),
    dict(s3_storage="minio", s3_public_endpoint="https://media.example.com:443"),
    dict(s3_storage="s3", s3_public_endpoint=None),
])
def storage(request, monkeypatch):
    for k, v in request.param.items():
        monkeypatch.setattr(settings, k, v)
    s3_service._get_presign_client.cache_clear()
    yield request.param
    s3_service._get_presign_client.cache_clear()


def test_derived_urls_are_exactly_boto3s(storage):
    """Same key, same second: byte for byte what boto3 gives, at every kind of address."""
    keys = ["hls/p/v/0/seg_000.m4s", "hls/p/v/0/seg_2999.m4s", "hls/p/v/0/a b+c&d=é~(1).m4s", "x.ts"]
    for _ in range(5):  # the clock may turn over between the two
        boto = [s3_service.generate_presigned_get_url(k, expires_in=86000) for k in keys]
        ours = derive_get_urls(boto[0], keys[0], keys, settings.s3_secret_key)
        if len({u.split("X-Amz-Date=")[1][:16] for u in boto}) == 1:
            break
    assert ours == boto


def test_nothing_is_derived_when_the_signature_cannot_be_reproduced():
    key = "hls/p/v/0/seg_000.m4s"
    url = s3_service.generate_presigned_get_url(key, expires_in=60)
    assert derive_get_urls(url, key, [key], "another secret") is None
    assert derive_get_urls(url, "another/key.m4s", [key], settings.s3_secret_key) is None
    assert derive_get_urls("https://s3.example.com/presigned.ts", key, [key], settings.s3_secret_key) is None


def test_the_rewritten_playlist_is_what_it_was(monkeypatch):
    """Against each URL signed by boto3, as before."""
    content = film(20)
    batch = proxy._rewrite_manifest(content, "hls/p/v", "0/playlist.m3u8", "t", 5000)
    monkeypatch.setattr(proxy, "derive_get_urls", lambda *a: None)
    single = proxy._rewrite_manifest(content, "hls/p/v", "0/playlist.m3u8", "t", 5000)
    strip = lambda s: [l.split("X-Amz-Date=")[0] for l in s.split("\n")]
    assert strip(batch) == strip(single)
    assert len(batch) == len(single)


def test_a_second_viewer_gets_the_kept_one():
    content = film(50)
    first = fetch(content, token())
    assert fetch(content, token()) == first
    assert (playlists.misses, playlists.hits) == (1, 1)


def test_the_token_is_checked_before_anything_kept_is_given():
    content = film(50)
    fetch(content, token())
    with pytest.raises(Exception) as e:
        fetch(content, token(-5))
    assert e.value.status_code == 401
    with pytest.raises(Exception) as e:
        fetch(content, token() + "x")
    assert e.value.status_code == 401
    # Another film's token doesn't reach this one's.
    assert "hls/other/ver/0/seg_000.m4s" in fetch(content, token(prefix="hls/other/ver"))


def test_kept_urls_never_outlive_the_viewer():
    content = film(50)
    fetch(content, token(86400))
    for seconds in (86300, 3600, 90, 5):
        tok = token(seconds)
        exp = jwt.decode(tok, settings.jwt_secret, algorithms=[settings.jwt_algorithm])["exp"]
        for line in fetch(content, tok).split("\n"):
            if line.startswith("http"):
                assert proxy._ends_at(line)[0] <= exp


def test_nor_end_noticeably_before_the_viewers_access():
    content = film(50)
    fetch(content, token(3600))
    line = next(l for l in fetch(content, token(86400)).split("\n") if l.startswith("http"))
    assert proxy._ends_at(line)[0] > time.time() + 86400 - 15 * 60 - 5


def test_each_storage_address_has_its_own(monkeypatch):
    monkeypatch.setattr(settings, "s3_public_endpoints_by_host", "nas.example.ts.net=https://nas.example.ts.net:8443")
    monkeypatch.setattr(s3_service, "_is_aws_s3", lambda: False)
    content, tok = film(50), token()
    local = fetch(content, tok)
    t = s3_service.use_endpoint_for_request("nas.example.ts.net")
    try:
        away = fetch(content, tok)
        assert fetch(content, tok) == away
    finally:
        s3_service.reset_endpoint(t)
    assert "https://nas.example.ts.net:8443/" in away
    assert "nas.example.ts.net" not in local
    assert fetch(content, tok) == local


def test_a_remade_stream_is_noticed_at_once():
    tok = token()
    fetch(film(50), tok)
    assert "seg_050.m4s" in fetch(film(51), tok)


def test_a_playlist_with_the_viewers_token_in_it_is_never_kept():
    master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n0/playlist.m3u8\n"
    a, b = token(80000), token(80001)
    assert a in fetch(master, a, "master.m3u8")
    out = fetch(master, b, "master.m3u8")
    assert b in out and a not in out
    assert playlists.size_bytes == 0


def test_a_playlist_signed_one_by_one_is_not_kept(monkeypatch):
    monkeypatch.setattr(proxy, "derive_get_urls", lambda *a: None)
    real, n = s3_service.generate_presigned_get_url, iter(range(10**6))

    def later(key, expires_in):  # each a second after the last
        date = f"X-Amz-Date=20300101T00{next(n) % 60:02d}00Z"
        import re
        return re.sub(r"X-Amz-Date=\w+", date, real(key, expires_in=expires_in))

    monkeypatch.setattr(proxy, "generate_presigned_get_url", later)
    fetch(film(10), token())
    assert playlists.size_bytes == 0


def test_at_once_it_is_made_once():
    cache, made = PlaylistCache(), []
    end = int(time.time()) + 86400

    def make():
        made.append(1)
        time.sleep(0.1)
        return b"x", end

    got = []
    ts = [threading.Thread(target=lambda: got.append(cache.get("k", end, make))) for _ in range(12)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert got == [b"x"] * 12
    assert len(made) == 1
    assert cache._making == {}


def test_what_cannot_be_kept_is_not_waited_for_in_a_row():
    cache = PlaylistCache()
    end = int(time.time()) + 86400

    def make():
        time.sleep(0.1)
        return b"x", None

    ts = [threading.Thread(target=lambda: cache.get("k", end, make)) for _ in range(10)]
    t0 = time.perf_counter()
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert time.perf_counter() - t0 < 0.6
    assert cache._making == {}


def test_a_failure_leaves_nothing_behind():
    cache = PlaylistCache()

    def make():
        raise RuntimeError("storage")

    with pytest.raises(RuntimeError):
        cache.get("k", int(time.time()) + 100, make)
    assert cache._making == {}
    assert cache.get("k", int(time.time()) + 100, lambda: (b"y", int(time.time()) + 100)) == b"y"


def test_memory_is_bounded_and_the_ended_are_dropped():
    clock = [1000.0]
    cache = PlaylistCache(max_bytes=250, now=lambda: clock[0])
    for k in "abc":
        cache.get(k, 100000, lambda: (b"x" * 100, 100000))
    assert cache.size_bytes == 200
    cache.get("b", 100000, lambda: pytest.fail("b was kept"))
    cache.get("d", 1100, lambda: (b"x" * 100, 1100))  # c, used longest ago, goes
    cache.get("b", 100000, lambda: pytest.fail("b was used last"))
    clock[0] = 1200
    cache.get("b", 100000, lambda: pytest.fail("b was kept"))
    assert cache.size_bytes == 100


def test_measured_for_a_feature(capsys):
    """How long a 100-minute film's playlist takes. Printed, not asserted, but for a wide margin."""
    content = film()
    keys = [k for _, k in proxy._signed_references(content, "hls/proj/ver", "0/playlist.m3u8").values()]
    t0 = time.perf_counter()
    for k in keys:
        s3_service.generate_presigned_get_url(k, expires_in=86400)
    before = time.perf_counter() - t0
    tok = token()
    t0 = time.perf_counter()
    body = fetch(content, tok)
    cold = time.perf_counter() - t0
    t0 = time.perf_counter()
    fetch(content, tok)
    warm = time.perf_counter() - t0
    with capsys.disabled():
        print(f"\nPLAYLIST {len(keys)} URLs, {len(body) / 1024:.0f} KB: one by one {before * 1000:.0f} ms, "
              f"batch (cold) {cold * 1000:.0f} ms, kept (warm) {warm * 1000:.0f} ms")
    assert cold < before / 3
