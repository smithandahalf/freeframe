"""Picture sync found on the worker (fork): services/picture_sync."""
from apps.api.services import picture_sync as ps

FLAT_A = bytes([20] * 64)
FLAT_B = bytes([200] * 64)


def _around(late: int) -> list[bytes]:
    """11 frames whose cut comes `late` frames after the middle one."""
    return [FLAT_A if k < late else FLAT_B for k in range(-ps.SPAN, ps.SPAN + 1)]


def test_a_cut_on_time_late_and_early():
    assert ps.vote(_around(0)) == 0
    assert ps.vote(_around(2)) == 2
    assert ps.vote(_around(-3)) == -3


def test_no_clear_cut_gives_no_vote():
    assert ps.vote([FLAT_A] * 11) is None
    fade = [bytes([20 + 18 * k] * 64) for k in range(11)]  # a dissolve
    assert ps.vote(fade) is None
    assert ps.vote(_around(0)[:5]) is None


def test_most_cuts_must_agree():
    assert ps.decide([2, 2, 2, 1]) == (2, 4, 3)
    assert ps.decide([2, 1, 0])[0] is None  # no majority
    assert ps.decide([2, 2])[0] is None  # too few
    assert ps.decide([]) == (None, 0, 0)


def test_cuts_spread_through_the_cut():
    picked = ps.pick(list(range(0, 1000, 10)), limit=12)
    assert len(picked) == 12 and picked[0] == 0 and picked[-1] > 500


def test_the_videos_own_start_when_near_the_aafs():
    assert ps.timeline_base("01:00:00:02", 24, 86400, 24) == (86402, 24.0)
    # A review copy stamped 00:00:00:00 isn't the same timeline.
    assert ps.timeline_base("00:00:00:00", 24, 86400, 24) == (86400, 24.0)
    assert ps.timeline_base(None, None, 86400, 23.976) == (86400, 23.976)


def test_unchecked_cuts_are_queued_a_few_at_a_time(monkeypatch):
    import uuid
    from unittest.mock import MagicMock

    from apps.api.tasks import conform_tasks

    ids = [uuid.uuid4() for _ in range(5)]
    db = MagicMock()
    db.query.return_value.join.return_value.filter.return_value.order_by.return_value.limit.return_value.all.return_value = [(i,) for i in ids]
    monkeypatch.setattr("apps.api.database.SessionLocal", lambda: db)
    tried = {ids[1]}  # couldn't be read this week
    monkeypatch.setattr(ps, "status", lambda sid: {"state": "unsure" if sid in tried else "idle"})
    queued = []
    monkeypatch.setattr(ps, "queue", lambda sid, force=False: queued.append(sid))
    assert conform_tasks.picture_sync_unchecked(limit=3) == 3
    assert queued == [ids[0], ids[2], ids[3]]


def test_the_streams_own_delay_counts_as_the_browser_sees_it():
    assert ps.stream_frames(None, 24) == 0
    assert ps.stream_frames(0.0, 24) == 0
    assert ps.stream_frames(0.0213, 24) == 1  # AAC priming, half a frame: the frame before shows
    assert ps.stream_frames(0.0833, 24) == 2  # two B-frames of delay
    assert ps.stream_frames(0.01, 24) == 0
