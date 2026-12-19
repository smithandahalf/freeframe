"""Opticals list (fork): only what's seen, highest track first, with source
timecode; a muted title's fades aren't opticals."""
from apps.api.routers import editorial as ed

TRACKS = [{"name": f"V{n}", "kind": "picture", "muted": False} for n in range(1, 7)] + \
         [{"name": "V7", "kind": "picture", "muted": False, "vfx": True}]


def _p(track, a, b, clip, src=1000, **kw):
    return {"track": track, "in": a, "out": b, "clip": clip, "tape": clip, "file": "", "src": src, "src_fps": 24,
            "speed": 1.0, "effects": [], **kw}


def _o(track, a, b, kind, clip, label, settings=""):
    return {"track": track, "in": a, "out": b, "kind": kind, "clip": clip,
            "fx": [{"name": label, "label": label, "settings": settings, "keyframed": False}]}


def test_a_clip_under_one_that_fills_the_frame_isnt_listed_but_a_comp_doesnt_cover():
    picture = [_p("V1", 0, 100, "01_05*"), _p("V2", 0, 100, "A_0038C012"), _p("V6", 0, 100, "DDD_001_010_comp_v001")]
    opticals = [_o("V1", 10, 40, "clip", "01_05*", "Stabilize"), _o("V2", 0, 100, "clip", "A_0038C012", "Resize", "Keyframed"),
                _o("V6", 0, 100, "effect", "DDD_001_010_comp_v001", "3D Warp", "Scale 113%")]
    shots = [{"track": "V7", "text": "DDD_001_010", "in": 0, "out": 100}]
    rows = ed.opticals_view(opticals, TRACKS, picture=picture, shots=shots)["rows"]
    assert [(r["track"], r["clip"]) for r in rows] == [("V6", "DDD_001_010_comp_v001"), ("V2", "A_0038C012")]
    assert rows[1]["src"] == 1000 and rows[1]["tape"] == "A_0038C012"


def test_a_resize_that_leaves_room_lets_the_clip_under_it_show():
    picture = [_p("V1", 0, 100, "BG"), _p("V2", 0, 100, "PIP")]
    opticals = [_o("V1", 0, 100, "clip", "BG", "Color Correction"), _o("V2", 0, 100, "clip", "PIP", "Resize", "Scale 50%")]
    rows = ed.opticals_view(opticals, TRACKS, picture=picture)["rows"]
    assert [r["track"] for r in rows] == ["V2", "V1"]


def test_partly_covered_still_listed():
    picture = [_p("V1", 0, 100, "A"), _p("V2", 0, 50, "B")]
    opticals = [_o("V1", 0, 100, "clip", "A", "Speed", "50%")]
    assert len(ed.opticals_view(opticals, TRACKS, picture=picture)["rows"]) == 1


def test_a_muted_titles_fades_arent_opticals():
    picture = [_p("V1", 0, 200, "A")]
    opticals = [_o("V6", 10, 15, "transition", "", "Fade in", "5f"), _o("V6", 40, 45, "transition", "", "Fade out", "5f"),
                _o("V1", 195, 200, "transition", "A", "Fade out", "5f")]
    rows = ed.opticals_view(opticals, TRACKS, picture=picture)["rows"]
    assert [(r["track"], r["fx"][0]["label"]) for r in rows] == [("V1", "Fade out")]


def test_an_effect_on_filler_is_kept_and_its_fade_too():
    picture = [_p("V1", 0, 200, "A")]
    opticals = [_o("V3", 20, 60, "effect", "", "Paint"), _o("V3", 20, 25, "transition", "", "Fade in", "5f")]
    rows = ed.opticals_view(opticals, TRACKS, picture=picture)["rows"]
    assert {r["kind"] for r in rows} == {"effect", "transition"}


def test_starting_together_the_highest_track_comes_first():
    picture = [_p("V4", 0, 20, "R23R_01*"), _p("V5", 0, 20, "DDD_023_010-v03", over=True)]
    opticals = [_o("V4", 0, 20, "clip", "R23R_01*", "Speed", "85%"), _o("V5", 0, 20, "effect", "DDD_023_010-v03", "3D Warp")]
    rows = ed.opticals_view(opticals, TRACKS, picture=picture)["rows"]
    assert [r["track"] for r in rows] == ["V5", "V4"]


def test_an_old_comp_under_a_reshoot_is_dropped_unless_the_reshoot_lets_it_show():
    shots = [{"track": "V7", "text": "DDD_023_010", "in": 0, "out": 20}]
    comp = _o("V5", 0, 20, "effect", "DDD_023_010-v03", "3D Warp", "Scale 114%")
    picture = [_p("V5", 0, 20, "DDD_023_010-v03", over=True), _p("V6", 0, 20, "23_01* SER")]
    rows = ed.opticals_view([comp], TRACKS, picture=picture, shots=shots)["rows"]
    assert rows == []
    # The reshoot resized small: the comp shows around it.
    shrunk = [comp, _o("V6", 0, 20, "clip", "23_01* SER", "Resize", "Scale 60%")]
    rows = ed.opticals_view(shrunk, TRACKS, picture=picture, shots=shots)["rows"]
    assert [r["track"] for r in rows] == ["V6", "V5"]

