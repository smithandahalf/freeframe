"""Live trackers (fork): which edits tell open pages, and rooms."""
from unittest.mock import patch

from apps.api.routers import collab

A = "11111111-1111-1111-1111-111111111111"


def test_edits_announce_their_tracker():
    seen = []
    with patch.object(collab, "_project_for", return_value="p1"), patch.object(collab, "changed", side_effect=lambda p, *k: seen.append((p, k))):
        collab._publish_for(f"/assets/{A}/cues/abc")
        collab._publish_for(f"/projects/{A}/vfx/DDD_010")
        collab._publish_for(f"/assets/{A}/edit-import")
        collab._publish_for(f"/assets/{A}/continuity/rows")
        collab._publish_for("/tl/tok123/titles")
        collab._publish_for(f"/assets/{A}/comments")  # not a tracker
    assert seen == [("p1", ("music",)), ("p1", ("vfx",)), ("p1", ("vfx", "music", "continuity")),
                    ("p1", ("continuity",)), ("p1", ("titles",))]


def test_rooms_and_colours():
    assert collab.room_of("vfx", "p", "a") == "vfx:a"
    assert collab.room_of("titles", "p") == "titles:p"
    assert collab.color_for("x") == collab.color_for("x")
    assert collab.color_for("x") in collab.COLORS


class _FakeRedis:
    def __init__(self):
        self.h = {}
        self.published = []

    def hget(self, k, f):
        return self.h.get(k, {}).get(f)

    def hset(self, k, f, v):
        self.h.setdefault(k, {})[f] = v

    def hgetall(self, k):
        return dict(self.h.get(k, {}))

    def hdel(self, k, f):
        return self.h.get(k, {}).pop(f, None) is not None

    def expire(self, *a):
        pass

    def publish(self, ch, msg):
        self.published.append(msg)


def test_one_person_many_tabs_and_going_idle():
    r = _FakeRedis()
    with patch.object(collab, "_sync_redis", return_value=r):
        collab.here("vfx:a", "tab1aaaa", "Mia (guest)", "s1", None, True, False, who="g:1")
        collab.here("vfx:a", "tab2bbbb", "Mia (guest)", "s1", None, True, False, who="g:1")
        before = len(r.published)
        collab.here("vfx:a", "tab1aaaa", "Mia (guest)", "s1", None, True, False, who="g:1", active=False)
        ppl = collab.people("vfx:a")
    assert {p["who"] for p in ppl} == {"g:1"} and len(ppl) == 2
    assert len(r.published) == before + 1  # going idle is announced
    assert [p["active"] for p in ppl if p["client"] == "tab1aaaa"] == [False]


def test_guest_identity():
    class Me:
        id = "m1"
    assert collab.guest_who(Me(), "sess", "c") == "g:m1"
    assert collab.guest_who(None, "sess", "c") == collab.guest_who(None, "sess", "other").replace("other", "c")
    assert collab.guest_who(None, None, "tab") == "c:tab"


def test_away_for_long_drops_the_badge_and_returning_brings_it_back():
    r = _FakeRedis()
    t = [1000.0]
    with patch.object(collab, "_sync_redis", return_value=r), patch.object(collab.time, "time", side_effect=lambda: t[0]):
        collab.here("vfx:a", "tab1aaaa", "Mia", "s", None, True, False, who="g:1", active=False)
        t[0] += 60
        collab.here("vfx:a", "tab1aaaa", "Mia", "s", None, True, False, who="g:1", active=False)  # a slow background beat
        t[0] += 100  # longer than an active tab's 30 s, within a background one's allowance
        assert len(collab.people("vfx:a")) == 1
        t[0] = 1000.0 + collab.AWAY_DROP_S + 1
        collab.here("vfx:a", "tab1aaaa", "Mia", "s", None, True, False, who="g:1", active=False)
        assert collab.people("vfx:a") == []
        collab.here("vfx:a", "tab1aaaa", "Mia", "s", None, True, False, who="g:1", active=True)
        assert [p["active"] for p in collab.people("vfx:a")] == [True]
