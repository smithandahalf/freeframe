"""Cut history (fork): what changed between two cuts."""
from apps.api.services.cut_changes import compare


def _shot(sid, a, b):
    return {"shot_id": sid, "record_in": a, "record_out": b}


def test_new_removed_longer_shorter_and_recut_shots_add_up():
    before = [_shot("A", 0, 50), _shot("B", 100, 120), _shot("C", 200, 260), _shot("D", 300, 310), _shot("D", 400, 410)]
    after = [_shot("A", 0, 50), _shot("B", 100, 130), _shot("C", 200, 240), _shot("D", 300, 320), _shot("E", 500, 548)]
    out = compare(before, after, "shot_id")
    assert out["items"] == {
        "B": {"kind": "longer", "delta": 10},
        "C": {"kind": "shorter", "delta": -20},
        "E": {"kind": "new", "delta": 48},
    }
    assert out["removed"] == []
    assert out["unchanged"] == 2  # A, and D (two 10f pieces, now one 20f)


def test_removed_music_is_listed():
    out = compare(
        [{"source_name": "Song.wav", "record_in": 0, "record_out": 240}],
        [],
        "source_name",
    )
    assert out == {"items": {}, "removed": [{"name": "Song.wav", "frames": 240}], "unchanged": 0}
