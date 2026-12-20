"""Live Room stream list (fork): a MediaMTX API hiccup isn't everyone
going off air. The last good list stands in for a while, and the answer
says it couldn't check; polls share one request for a moment."""
import uuid
from unittest.mock import MagicMock, patch

from apps.api.routers import live

PID = uuid.uuid4()
PROGRAM = {"name": f"live-media/p/{PID}/program", "ready": True}


def _reset():
    live._paths_cache.update(items=None, ok_at=0.0, tried_at=float("-inf"), ok=False)


def _client(answers):
    c = MagicMock()

    def get(*a, **k):
        a_ = answers.pop(0)
        if isinstance(a_, Exception):
            raise a_
        r = MagicMock()
        r.raise_for_status.return_value = None
        r.json.return_value = {"items": a_}
        return r

    c.get.side_effect = get
    return c


def test_a_failed_api_call_keeps_the_last_good_list():
    _reset()
    c = _client([[PROGRAM], RuntimeError("down")])
    with patch.object(live, "_client", return_value=c):
        assert live._path_items(now=100.0) == ([PROGRAM], True)
        items, fresh = live._path_items(now=110.0)
    assert items == [PROGRAM] and fresh is False


def test_too_old_a_list_is_not_trusted():
    _reset()
    c = _client([[PROGRAM], RuntimeError("down")])
    with patch.object(live, "_client", return_value=c):
        live._path_items(now=100.0)
        assert live._path_items(now=100.0 + live.PATHS_STALE_SECONDS + 5) == (None, False)


def test_polls_close_together_share_one_request():
    _reset()
    c = _client([[PROGRAM]])
    with patch.object(live, "_client", return_value=c):
        live._path_items(now=200.0)
        live._path_items(now=200.5)
        live._path_items(now=201.0)
    assert c.get.call_count == 1


def test_the_poll_says_when_it_could_not_check():
    _reset()
    c = _client([RuntimeError("down")])
    db = MagicMock()
    with patch.object(live, "_client", return_value=c):
        streams, ok = live._streams_and_ok(PID, db)
    assert streams == [] and ok is False


def test_names_come_from_one_query():
    _reset()
    u1, u2 = uuid.uuid4(), uuid.uuid4()
    items = [PROGRAM, {"name": f"live-media/p/{PID}/cam-{u1}", "ready": True}, {"name": f"live-media/p/{PID}/cam-{u2}", "ready": True}]
    c = _client([items])
    db = MagicMock()
    db.query.return_value.filter.return_value.all.return_value = [
        MagicMock(id=u1, name="Mike"), MagicMock(id=u2, name="Kate")]
    db.query.return_value.filter.return_value.all.return_value[0].name = "Mike"
    db.query.return_value.filter.return_value.all.return_value[1].name = "Kate"
    with patch.object(live, "_client", return_value=c):
        streams, ok = live._streams_and_ok(PID, db)
    assert ok and [s["name"] for s in streams] == ["Program", "Kate", "Mike"]
    assert db.query.call_count == 1


def test_a_failure_is_never_reported_fresh_and_expires():
    """The reviewer's sequence: success, failure, a poll just after the
    failure, a failure after the 30 s, and a poll just after that."""
    _reset()
    c = _client([[PROGRAM], RuntimeError("down"), RuntimeError("down")])
    with patch.object(live, "_client", return_value=c):
        assert live._path_items(now=100.0) == ([PROGRAM], True)
        assert live._path_items(now=110.0) == ([PROGRAM], False)
        assert live._path_items(now=110.5) == ([PROGRAM], False)
        assert live._path_items(now=135.0) == (None, False)
        assert live._path_items(now=135.5) == (None, False)
    # The polls just after a failure didn't ask MediaMTX again.
    assert c.get.call_count == 3


def test_never_having_had_a_list_is_cached_as_a_failure_too():
    _reset()
    c = _client([RuntimeError("down")])
    with patch.object(live, "_client", return_value=c):
        assert live._path_items(now=5.0) == (None, False)
        assert live._path_items(now=5.5) == (None, False)
    assert c.get.call_count == 1


def test_many_polls_during_an_outage_ask_once():
    import threading

    _reset()
    calls = []

    def get(*a, **k):
        calls.append(1)
        raise RuntimeError("down")

    c = MagicMock()
    c.get.side_effect = get
    results = []
    with patch.object(live, "_client", return_value=c):
        threads = [threading.Thread(target=lambda: results.append(live._path_items(now=50.0))) for _ in range(20)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    assert len(calls) == 1 and all(r == (None, False) for r in results)


def test_a_recovery_is_fresh_again():
    _reset()
    c = _client([[PROGRAM], RuntimeError("down"), [PROGRAM]])
    with patch.object(live, "_client", return_value=c):
        live._path_items(now=100.0)
        live._path_items(now=110.0)
        assert live._path_items(now=112.0) == ([PROGRAM], True)
