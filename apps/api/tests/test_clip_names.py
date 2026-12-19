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
