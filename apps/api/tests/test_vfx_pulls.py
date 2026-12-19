"""VFX pulls (fork): the source frames under each VFX ID, as an EDL."""
from apps.api.services import vfx_pulls as vp

TRACKS = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture"}, {"name": "VFX ID", "kind": "picture", "vfx": True}]
TC = lambda h, m, s, f=0: ((h * 60 + m) * 60 + s) * 24 + f  # noqa: E731
PICTURE = [
    # V1: clip A then clip B, cut at 01:00:10:00.
    {"track": "V1", "in": TC(1, 0, 0), "out": TC(1, 0, 10), "clip": "A001C003", "tape": "A001C003_250101_R1AB.mov",
     "file": "", "src": TC(14, 22, 10), "src_fps": 24, "speed": 1.0, "effects": []},
    {"track": "V1", "in": TC(1, 0, 10), "out": TC(1, 0, 20), "clip": "B002C011", "tape": "B002C011_250102_R2CD.mov",
     "file": "", "src": TC(9, 5, 0), "src_fps": 24, "speed": 1.0, "effects": []},
    # V2 covers the last two seconds of A: it's what's seen there.
    {"track": "V2", "in": TC(1, 0, 8), "out": TC(1, 0, 10), "clip": "C003C001", "tape": "C003C001.mov",
     "file": "", "src": TC(11, 0, 0), "src_fps": 24, "speed": 0.0, "effects": ["Motion Effect"]},
]


def test_one_clip_shot_with_handles():
    shots = [{"shot_id": "DDD_010", "record_in": TC(1, 0, 2), "record_out": TC(1, 0, 4), "handles": None}]
    [e] = vp.build_pulls(shots, PICTURE, TRACKS, ["VFX ID"], 8)
    assert e.clip == "A001C003" and e.parts == 1
    assert e.src_in == TC(14, 22, 12) - 8 and e.src_out == TC(14, 22, 14) + 8
    assert e.rec_in == TC(1, 0, 2) - 8 and e.rec_out == TC(1, 0, 4) + 8


def test_shot_over_a_cut_and_a_top_track():
    shots = [{"shot_id": "DDD_020", "record_in": TC(1, 0, 6), "record_out": TC(1, 0, 12), "handles": 12}]
    events = vp.build_pulls(shots, PICTURE, TRACKS, ["VFX ID"], 8)
    assert [e.clip for e in events] == ["A001C003", "C003C001", "B002C011"]
    assert (events[0].handles_head, events[0].handles_tail) == (12, 0)
    assert (events[-1].handles_head, events[-1].handles_tail) == (0, 12)
    assert events[1].speed == 0.0


def test_edl_lines():
    shots = [{"shot_id": "DDD_010", "record_in": TC(1, 0, 2), "record_out": TC(1, 0, 4), "handles": None}]
    edl = vp.to_edl("Cut VFX pulls", vp.build_pulls(shots, PICTURE, TRACKS, ["VFX ID"], 8), 24)
    lines = edl.split("\r\n")
    assert lines[0] == "TITLE: Cut VFX pulls"
    assert lines[3] == "001  A001C003 V     C        14:22:11:16 14:22:14:08 01:00:01:16 01:00:04:08"
    assert "* FROM CLIP NAME: A001C003" in lines
    assert "* SOURCE FILE: A001C003_250101_R1AB.mov" in lines
    assert any(line.startswith("* LOC: 01:00:02:00 YELLOW  DDD_010") for line in lines)


def test_reel_names_stay_unique():
    used = {}
    assert vp.reel_name("A001C003_250101.mov", used) == "A001C003"
    assert vp.reel_name("A001C003_250199.mov", used) == "A001C002"


def test_handles_stop_where_the_media_does():
    clip = dict(PICTURE[0], avail=[TC(14, 22, 10) - 3, TC(14, 22, 30)])
    shots = [{"shot_id": "DDD_030", "record_in": TC(1, 0, 0), "record_out": TC(1, 0, 2), "handles": 8}]
    [e] = vp.build_pulls(shots, [clip], TRACKS, ["VFX ID"], 8)
    assert (e.handles_head, e.handles_tail) == (3, 8) and (e.wanted_head, e.wanted_tail) == (8, 8)
    assert e.src_in == TC(14, 22, 10) - 3
    edl = vp.to_edl("x", [e], 24)
    assert "* SHORT HANDLES: MEDIA ENDS (WANTED 8/8)" in edl


def test_a_recut_temp_joins_into_one_plate():
    # One clip, cut into three pieces under one VFX ID, out of order.
    clip = PICTURE[0]
    pieces = [
        dict(clip, **{"in": TC(1, 1, 0), "out": TC(1, 1, 1), "src": TC(14, 22, 15)}),
        dict(clip, **{"in": TC(1, 1, 1), "out": TC(1, 1, 2), "src": TC(14, 22, 11)}),
        dict(clip, **{"in": TC(1, 1, 2), "out": TC(1, 1, 3), "src": TC(14, 22, 13), "speed": 0.5}),
    ]
    shots = [{"key": "7", "shot_id": "DDD_040", "record_in": TC(1, 1, 0), "record_out": TC(1, 1, 3), "handles": 8}]
    events = vp.build_pulls(shots, pieces, TRACKS, ["VFX ID"], 8)
    assert len(events) == 3
    [plate] = vp.join_plates(events)
    assert len(plate.pieces) == 3 and plate.plate == ""
    # Every source frame used (14:22:11:00 to the end of the 14:22:15 piece), plus 8 frames each side.
    assert plate.src_in == TC(14, 22, 11) - 8
    assert plate.src_out == TC(14, 22, 16) + 8
    edl = vp.to_edl("x", [plate], 24)
    assert edl.count("* PIECE ") == 3 and "SPEED 50%" in edl
    s = vp.summary([plate], 24)["7"]
    assert s["recut"] and s["speed"] and s["plates"] == 1 and s["pieces"] == 3


def test_two_clips_under_one_label_are_two_plates():
    shots = [{"key": "3", "shot_id": "DDD_020", "record_in": TC(1, 0, 6), "record_out": TC(1, 0, 12), "handles": 12}]
    plates = vp.join_plates(vp.build_pulls(shots, PICTURE, TRACKS, ["VFX ID"], 8))
    assert [p.plate for p in plates] == ["A", "B", "C"]


def test_keyed_plates_under_a_comp_are_each_pulled():
    """DDD_029_050: the vendor's comp on top (no source to pull), over three
    plates each superimposed on the one below. Each plate is pulled, the
    comp isn't."""
    tracks = [{"name": f"V{i}", "kind": "picture"} for i in range(1, 7)] + [{"name": "V7", "kind": "picture", "vfx": True}]
    a, b = TC(1, 17, 59, 23), TC(1, 18, 2, 11)
    clip = lambda track, name, src, over=True, fx=("Superimpose_2",): {  # noqa: E731
        "track": track, "in": a, "out": b, "clip": name, "tape": name, "file": "", "src": src, "src_fps": 24,
        "speed": 1.0, "effects": list(fx), "over": over}
    picture = [
        clip("V2", "V29F_02", TC(20, 19, 19, 11)),
        clip("V3", "V29F_05", TC(20, 33, 36, 21)),
        clip("V4", "V29F_04", TC(20, 30, 28, 20)),
        clip("V6", "DDD_029_050_comp_v002_ds", 32, fx=("FlipHoriz_2", "SBlend_v2")),
    ]
    shots = [{"shot_id": "DDD_029_050", "record_in": a, "record_out": b, "handles": None, "key": "k"}]
    events = vp.join_plates(vp.build_pulls(shots, picture, tracks, ["V7"], 8))
    assert [(e.plate, e.clip) for e in events] == [("A", "V29F_04"), ("B", "V29F_05"), ("C", "V29F_02")]
    assert all(e.src_in is not None and (e.handles_head, e.handles_tail) == (8, 8) for e in events)
    assert events[0].src_in == TC(20, 30, 28, 20) - 8


def test_an_opaque_clip_still_hides_whats_under_it():
    shots = [{"shot_id": "DDD_030", "record_in": TC(1, 0, 8), "record_out": TC(1, 0, 10), "handles": 0}]
    events = vp.build_pulls(shots, PICTURE, TRACKS, ["VFX ID"], 8)
    assert [e.clip for e in events] == ["C003C001"]
