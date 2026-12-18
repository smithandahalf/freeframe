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



def _cue(rin, rout, src=None, name="Song", cue=None):
    c = {"source_name": name, "record_in": rin, "record_out": rout}
    if src is not None:
        c["segs"] = [[rin, rout, src]]
    if cue:
        c["cue_number"] = cue
    return c


def test_each_use_of_a_piece_of_music_is_compared_on_its_own():
    """Fork: three uses of one song, one cut shorter: only that cue says so."""
    from apps.api.services.cut_changes import match

    before = [_cue(0, 100), _cue(500, 600), _cue(900, 1000)]
    after = [_cue(0, 100), _cue(500, 511), _cue(900, 1000)]
    out = match(before, after, "source_name")
    assert out["items"] == {"Song@500": {"kind": "shorter", "delta": -89, "from": 500}}
    assert out["unchanged"] == 2


def test_a_use_removed_in_the_middle_does_not_shift_the_rest():
    """Fork: the middle use gone and the picture after it pulled up 300
    frames: the last use still matches its old self, unchanged."""
    from apps.api.services.cut_changes import match

    before = [_cue(0, 100, cue="1M1"), _cue(500, 600, cue="1M2"), _cue(900, 1000, cue="1M3")]
    after = [_cue(0, 100), _cue(600, 700)]
    sync = [[0, 400, 0], [400, 1000, 700]]
    out = match(before, after, "source_name", sync=sync)
    assert out["items"] == {}
    assert out["unchanged"] == 2
    assert out["removed"] == [{"name": "Song", "frames": 100, "record_in": 500, "cue": "1M2"}]
    assert out["matched"] == {"Song@0": "Song@0", "Song@600": "Song@900"}


def test_which_part_of_the_music_tells_two_uses_apart():
    """Fork: two uses far from where they were, with nothing in the picture
    to go by: the music each plays pairs them with their old selves."""
    from apps.api.services.cut_changes import match

    before = [_cue(0, 100, src=0), _cue(5000, 5200, src=5000)]
    after = [_cue(20000, 20200, src=5000), _cue(30000, 30100, src=0)]
    out = match(before, after, "source_name")
    assert out["matched"] == {"Song@20000": "Song@5000", "Song@30000": "Song@0"}
    # Far from where they were: paired, but flagged to check.
    assert {k: v["kind"] for k, v in out["items"].items()} == {"Song@20000": "same", "Song@30000": "same"}
    assert all(v["unsure"] for v in out["items"].values())


def test_pieces_that_run_on_are_not_a_re_edit():
    """Fork: a cue cut from two pieces that carry straight on is the same as
    one piece."""
    from apps.api.services.cut_changes import match

    before = [{"source_name": "Song", "record_in": 0, "record_out": 100, "segs": [[0, 40, 500], [40, 100, 540]]}]
    after = [{"source_name": "Song", "record_in": 50, "record_out": 150, "segs": [[50, 150, 500]]}]
    assert match(before, after, "source_name")["items"] == {}


def test_re_edited_inside_at_the_same_length():
    from apps.api.services.cut_changes import match

    before = [{"source_name": "Song", "record_in": 0, "record_out": 100, "segs": [[0, 50, 0], [50, 100, 50]]}]
    after = [{"source_name": "Song", "record_in": 0, "record_out": 100, "segs": [[0, 50, 0], [50, 100, 80]]}]
    out = match(before, after, "source_name")
    assert out["items"]["Song@0"]["kind"] == "re-edited"


def test_a_pairing_by_hand_stands():
    from apps.api.services.cut_changes import match

    before = [_cue(0, 100), _cue(500, 600)]
    after = [_cue(0, 100), _cue(500, 600)]
    out = match(before, after, "source_name", pairs={"Song@0": "Song@500", "Song@500": "new"})
    assert out["matched"] == {"Song@0": "Song@500", "Song@500": None}
    assert out["items"]["Song@500"]["kind"] == "new"
    assert out["removed"][0]["record_in"] == 0


def test_too_close_to_call_is_flagged():
    """Fork: two uses of one song an equal way off, different lengths:
    flagged rather than guessed silently."""
    from apps.api.services.cut_changes import match

    before = [_cue(10000, 10100), _cue(10100, 10150)]
    after = [_cue(10040, 10120)]
    out = match(before, after, "source_name", sync=[[0, 1, 0]])
    assert out["items"]["Song@10040"].get("unsure") is True
