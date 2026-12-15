"""Conform check (fork)."""
from apps.api.services import conform


def clip(track, a, b, tape, src, speed=1.0):
    return {"track": track, "in": a, "out": b, "tape": tape, "clip": tape, "src": src, "src_fps": 24, "speed": speed}


CUT = [clip("V1", 0, 100, "A001", 1000), clip("V1", 100, 200, "B002", 5000), clip("V2", 150, 170, "VFX_010", 0)]


def test_the_same_edit_matches():
    assert conform.compare_lists(CUT, [dict(c) for c in CUT], 24) == []


def test_top_layer_wins():
    segs = conform.visible(CUT)
    assert [(s["in"], s["out"], s["clip"]["tape"]) for s in segs] == [(0, 100, "A001"), (100, 150, "B002"), (150, 170, "VFX_010"), (170, 200, "B002")]


def test_slip_wrong_source_and_missing():
    online = [clip("V1", 0, 100, "A001", 1002), clip("V1", 100, 200, "C003", 5000)]
    issues = conform.compare_lists(CUT, online, 24)
    kinds = [(i["kind"], i["in"], i["out"]) for i in issues]
    assert ("slip", 0, 100) in kinds and issues[0]["frames"] == 2
    assert ("source", 100, 150) in kinds
    assert ("source", 150, 170) in kinds or ("missing", 150, 170) in kinds


def test_shift_lines_up_a_different_start():
    online = [{**c, "in": c["in"] + 86400, "out": c["out"] + 86400} for c in CUT]
    assert conform.compare_lists(CUT, online, 24, shift=-86400) == []


def test_frames_match_by_eye():
    a = bytes((i * 7) % 256 for i in range(64 * 36))
    assert conform.matches(a, a)
    b = bytes(255 - x for x in a)
    assert not conform.matches(a, b)
    black = bytes(64 * 36)
    assert conform.matches(black, black)
    assert not conform.matches(black, bytes([200]) * (64 * 36))


def test_samples_cover_each_shot():
    s = conform.picture_samples(CUT, 0, 200)
    assert {x["rec"] for x in s} >= {2, 50, 102, 152}


def test_picture_cuts_skip_labels_and_continuing_clips():
    from apps.api.routers import editorial

    tracks = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture", "vfx": True}]
    pic = [
        {"track": "V1", "in": 100, "out": 200, "tape": "A", "src": 1000},
        {"track": "V1", "in": 200, "out": 300, "tape": "A", "src": 1100},  # same take carried on: not a cut
        {"track": "V1", "in": 300, "out": 400, "tape": "B", "src": 50},
        {"track": "V2", "in": 120, "out": 140, "tape": "LABEL", "src": 0},
    ]
    assert editorial.picture_cuts(pic, tracks) == [100, 300]
