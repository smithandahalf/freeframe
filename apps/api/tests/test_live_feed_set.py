"""Live Room: a project member sets a person's feed (fork)."""
import json
import uuid
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.routers import live


class _R:
    def __init__(self):
        self.h = {}

    def hset(self, k, f, v):
        self.h.setdefault(k, {})[f] = v

    def hdel(self, k, *fs):
        for f in fs:
            self.h.get(k, {}).pop(f, None)

    def hgetall(self, k):
        return dict(self.h.get(k, {}))

    def expire(self, *a):
        pass


PID = uuid.uuid4()


def _call(r, who, **body):
    with patch.object(live, "_require_enabled"), \
         patch.object(live, "require_project_role"), \
         patch.object(live, "get_redis", return_value=r):
        return live.live_set_feed(PID, who, live._FeedSet(**body), db=MagicMock(), user=MagicMock())


def test_set_then_clear_and_people_carry_it():
    r = _R()
    assert _call(r, "g-abc", quality="cell", relay=True) == {"set": {"quality": "cell", "relay": True}}
    now = live.time.time()
    r.hset(live._presence_key(PID), "g-abc", json.dumps({"id": "g-abc", "name": "Pat (guest)", "guest": True, "at": now}))
    with patch.object(live, "get_redis", return_value=r):
        people = live._people(PID)
    assert people[0]["set"] == {"quality": "cell", "relay": True}
    assert _call(r, "g-abc") == {"set": None}
    with patch.object(live, "get_redis", return_value=r):
        assert "set" not in live._people(PID)[0]


def test_odd_ids_are_refused():
    with pytest.raises(HTTPException):
        _call(_R(), "x:y/z", quality="hd")
