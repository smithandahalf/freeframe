"""The turnover timeline (fork): collapsed to V1 where one shot fills the
frame, layers kept where they make the picture, comps on top."""
import io
import zipfile

from apps.api.services import turnover as tv

TRACKS = [{"name": f"V{n}", "kind": "picture"} for n in (1, 2, 3)] + [{"name": "V4", "kind": "picture", "vfx": True}]


def _clip(track, a, b, name, src, **kw):
    return {"track": track, "in": a, "out": b, "clip": name, "tape": name, "file": "", "src": src, "src_fps": 24,
            "speed": 1.0, **kw}


def test_one_shot_on_top_goes_to_v1_and_a_key_keeps_its_tracks():
    picture = [
        _clip("V1", 0, 100, "A", 1000),
        _clip("V2", 20, 40, "B", 2000),          # covers A: on V1 there
        _clip("V1", 100, 200, "C", 3000),
        _clip("V3", 120, 150, "D", 4000),        # keyed over C: layers kept
    ]
    opticals = [{"track": "V3", "in": 120, "out": 150, "kind": "clip", "clip": "D",
                 "fx": [{"label": "Matte Key", "settings": "", "keyframed": False}]}]
    lay = tv.layout(picture, opticals, TRACKS, [], 24)
    v1 = [(e["in"], e["out"], e["row"]["clip"]) for e in lay["tracks"][0]["events"]]
    assert v1 == [(0, 20, "A"), (20, 40, "B"), (40, 100, "A"), (100, 200, "C")]
    v3 = [(e["in"], e["out"], e["row"]["clip"]) for e in lay["tracks"][2]["events"]]
    assert v3 == [(120, 150, "D")]
    assert lay["layered"] == 1
    # The A after B picks up where it left off in the source.
    assert lay["tracks"][0]["events"][2]["src"] == 1040


def test_comps_go_on_their_own_track_above_the_plates():
    picture = [_clip("V1", 0, 100, "PLATE", 1000), _clip("V2", 0, 100, "SH_010_comp_v002", 0)]
    shots = [{"track": "V4", "text": "SH_010", "in": 0, "out": 100}]
    lay = tv.layout(picture, [], TRACKS, shots, 24)
    assert [t["name"] for t in lay["tracks"]] == ["V1", "V2"]
    assert lay["tracks"][0]["events"][0]["row"]["clip"] == "PLATE"
    assert lay["tracks"][1]["vfx"] and lay["tracks"][1]["events"][0]["kind"] == "comp"


def test_edls_one_per_track_with_reel_names_picked():
    picture = [_clip("V1", 86400, 86424, "A001_C002", 1000, tape="ROLL_A001", fade_in=6),
               _clip("V1", 86424, 86472, "A001_C003", 2000, tape="ROLL_A001", speed=0.5)]
    lay = tv.layout(picture, [], TRACKS, [], 24)
    z = zipfile.ZipFile(io.BytesIO(tv.edl_zip(lay, "Reel 1", "clip", short=True)))
    assert sorted(z.namelist()) == ["README.txt", "Reel_1_V1.edl"]
    text = z.read("Reel_1_V1.edl").decode()
    assert "001  BL       V     C        00:00:00:00 00:00:00:00 01:00:00:00 01:00:00:00" in text
    assert "001  A001_C00 V     D    006" in text      # the fade up, reel cut to 8
    assert "M2   A001_C00       012.0" in text        # half speed
    assert "* FROM CLIP NAME:  A001_C003" in text
