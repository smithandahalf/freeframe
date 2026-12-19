"""Avid's * on a clip name (fork): the same clip, older import or newer."""
def test_avids_star_doesnt_make_a_clip_a_different_one():
    from apps.api.services import cut_diff

    tracks = [{"name": "V1", "kind": "picture"}]
    old = [{"track": "V1", "in": 0, "out": 89, "clip": "28_02", "tape": "28_02", "src": 1000, "src_fps": 24},
           {"track": "V1", "in": 89, "out": 170, "clip": "23_01 SER", "tape": "", "src": 5000, "src_fps": 24}]
    new = [{**old[0], "clip": "28_02*"}, {**old[1], "clip": "23_01* SER"}]
    r = cut_diff.compare_cuts(old, tracks, new, tracks)
    assert r["counts"] == {"unchanged": 2}


def test_an_adr_anchor_finds_its_clip_with_or_without_the_star():
    from apps.api.services import adr_follow

    events = [{"rec_in": 0, "rec_out": 100, "key": "28_02|28_02", "clip": "28_02", "src_in": 1000, "src_out": 1100, "speed": 1.0}]
    assert adr_follow.rec_for(events, {"key": "28_02|28_02*", "clip": "28_02*", "src": 1010}) == 10


def test_a_clip_renamed_in_the_bin_is_still_the_same_clip():
    from apps.api.services import cut_diff

    tracks = [{"name": "V1", "kind": "picture"}]
    old = [{"track": "V1", "in": 0, "out": 665, "clip": "56_03", "tape": "56_03", "src": 1000, "src_fps": 24},
           {"track": "V1", "in": 665, "out": 928, "clip": "56A_05", "tape": "56A_05", "src": 9000, "src_fps": 24}]
    new = [{**old[0], "clip": "56_03* SER"}, {**old[1], "clip": "56A_05* SER"}]
    assert cut_diff.compare_cuts(old, tracks, new, tracks)["counts"] == {"unchanged": 2}
    # Another take off the same roll, at other source frames, is still a change.
    other = [{**old[0], "src": 50000}, old[1]]
    assert cut_diff.compare_cuts(old, tracks, other, tracks)["counts"].get("replaced") == 1


def test_an_adr_anchor_kept_with_the_old_key_finds_its_clip():
    from apps.api.services import adr_follow

    events = [{"rec_in": 0, "rec_out": 100, "key": "56_03|", "clip": "56_03* SER", "src_in": 1000, "src_out": 1100, "speed": 1.0}]
    assert adr_follow.rec_for(events, {"key": "56_03|56_03", "clip": "56_03", "src": 1010}) == 10
