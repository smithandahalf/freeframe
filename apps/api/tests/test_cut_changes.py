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


def test_each_use_of_a_piece_of_music_is_compared_on_its_own():
    """Fork: three uses of one song, one cut shorter: only that cue says so."""
    from apps.api.services.cut_changes import compare_uses

    def cue(rin, rout):
        return {"source_name": "Song", "record_in": rin, "record_out": rout}

    before = [cue(0, 100), cue(500, 600), cue(900, 1000)]
    after = [cue(0, 100), cue(500, 511), cue(900, 1000)]
    out = compare_uses(before, after, "source_name")
    assert out["items"] == {"Song#1": {"kind": "shorter", "delta": -89}}
    assert out["unchanged"] == 2
