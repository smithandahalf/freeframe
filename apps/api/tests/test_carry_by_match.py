"""A new cut (fork): what was typed on a cue, and hidden VFX labels, follow
each to what it became, matched as the changes are, not by counting uses."""
from types import SimpleNamespace

import apps.api.routers.editorial as ed


def _row(rin, rout, note, name="Song"):
    return SimpleNamespace(source_name=name, record_in=rin, record_out=rout, cue_number="", notes=note)


def _cue(rin, rout, name="Song"):
    return {"source_name": name, "record_in": rin, "record_out": rout}


def test_notes_stay_with_their_cue_when_a_use_in_the_middle_goes():
    olds = [_row(0, 100, "main title"), _row(500, 600, "bar scene"), _row(900, 1000, "end credits")]
    # The bar scene cut out: everything after it pulled up 300 frames.
    cues = [_cue(0, 100), _cue(600, 700)]
    sync = [[0, 400, 0], [400, 1000, 700]]
    got = ed._cues_came_from(olds, cues, {"cues": [], "sync": sync}, 24)
    assert [g.notes if g else None for g in got] == ["main title", "end credits"]


def test_the_same_cut_again_keeps_every_note_in_place():
    olds = [_row(0, 100, "a"), _row(500, 600, "b")]
    got = ed._cues_came_from(olds, [_cue(0, 100), _cue(500, 600)], None, 24)
    assert [g.notes for g in got] == ["a", "b"]


def test_a_new_use_starts_empty():
    olds = [_row(0, 100, "a")]
    got = ed._cues_came_from(olds, [_cue(0, 100), _cue(5000, 5100)], None, 24)
    assert got[0].notes == "a" and got[1] is None


def _label(sid, a, b):
    return {"track": "VFX", "text": sid, "in": a, "out": b}


def test_a_hidden_vfx_label_stays_hidden_where_it_moved():
    old = [_label("DDD_010", 0, 50), _label("DDD_010", 500, 550), _label("DDD_010", 900, 950)]
    new = [_label("DDD_010", 0, 50), _label("DDD_010", 600, 650)]
    sync = [[0, 400, 0], [400, 1000, 700]]
    # The third place was hidden; the second was cut out.
    assert ed.carry_hidden(old, [900], new, sync, 24) == [600]


def test_the_standard_reframe_is_said_once_not_listed():
    """Fork: the reframe most clips share is the show's extraction, not an
    optical; anything else on those clips still is."""
    tracks = [{"name": "V1", "kind": "picture"}]
    std = {"label": "Reframe", "settings": "Zoom 109.9%"}
    rows = [{"track": "V1", "in": i * 10, "out": i * 10 + 10, "kind": "clip", "clip": "c", "fx": [std]} for i in range(30)]
    rows.append({"track": "V1", "in": 400, "out": 410, "kind": "clip", "clip": "d",
                 "fx": [std, {"label": "Resize", "settings": "Scale 110%"}]})
    out = ed.opticals_view(rows, tracks)
    assert out["standard_framing"] == "Zoom 109.9%" and out["standard_count"] == 31
    assert [[f["label"] for f in r["fx"]] for r in out["rows"]] == [["Resize"]]


def test_an_aaf_that_cannot_be_kept_never_stops_the_import():
    """Fork: storage down, the AAF just isn't kept."""
    from unittest.mock import patch

    asset = SimpleNamespace(id="a", project_id="p")
    with patch("apps.api.services.s3_service.get_s3_client", side_effect=RuntimeError("down")):
        assert ed.keep_aaf("/nonexistent.aaf", asset, "Cut v3.aaf") is None


def test_a_kept_aaf_goes_under_its_project_and_cut():
    from unittest.mock import MagicMock, patch

    asset = SimpleNamespace(id="a", project_id="p")
    s3 = MagicMock()
    with patch("apps.api.services.s3_service.get_s3_client", return_value=s3):
        key = ed.keep_aaf("/tmp/x.aaf", asset, "Cut v3 (final).aaf")
    assert key.startswith("edit-aafs/p/a/") and key.endswith("/Cut_v3_final_.aaf")
    s3.upload_file.assert_called_once()


def test_the_plates_under_a_vfx_shot():
    """Fork: a VFX label's clips underneath, cut to the shot, top track
    first, with source timecode; labels on other tracks aren't shots."""
    tracks = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture"},
              {"name": "V3", "kind": "picture", "vfx": True}, {"name": "V4", "kind": "picture"}]
    picture = [
        {"track": "V1", "in": 0, "out": 100, "clip": "A001", "src": 1000, "src_fps": 24, "speed": 1.0},
        {"track": "V2", "in": 40, "out": 60, "clip": "B002", "src": 500, "src_fps": 24, "speed": 1.0, "effects": ["PaintResize_v2"]},
    ]
    shots = [{"track": "V3", "text": "sh_010", "in": 30, "out": 70}, {"track": "V4", "text": "a subtitle", "in": 0, "out": 10}]
    out = ed.vfx_plates(picture, shots, tracks)
    assert [s["shot_id"] for s in out] == ["SH_010"]
    clips = out[0]["clips"]
    assert [(c["track"], c["clip"], c["in"], c["out"], c["src"]) for c in clips] == [
        ("V2", "B002", 40, 60, 500), ("V1", "A001", 30, 70, 1030)]
    assert clips[0]["effects"] == ["PaintResize_v2"]


def test_opticals_for_a_cut_imported_before_they_were_read():
    """Fork: from the clips' effect names, speeds, fades and overlaps,
    marked names_only."""
    tracks = [{"name": "V1", "kind": "picture"}]
    picture = [
        {"track": "V1", "in": 0, "out": 50, "clip": "A", "effects": ["PaintResize_v2", "SpatialAdapter"], "speed": 1.0},
        {"track": "V1", "in": 40, "out": 90, "clip": "B", "effects": ["Motion Control"], "speed": 0.5, "fade_out": 6},
    ]
    out = ed.opticals_view([], tracks, picture=picture)
    assert out["names_only"] is True
    got = [(r["in"], r["kind"], [f["label"] + (" " + f["settings"] if f["settings"] else "") for f in r["fx"]]) for r in out["rows"]]
    assert (0, "clip", ["Resize"]) in got
    assert (40, "clip", ["Speed 50%"]) in got
    assert (40, "transition", ["Dissolve 10f"]) in got
    assert (84, "transition", ["Fade out 6f"]) in got


def test_a_title_over_a_shot_is_its_own_cut_list_row():
    """Fork: a title (a nested composition, no timecode) on V2 over a shot
    is a row of its own, not part of the shot; picture sync's cuts leave it
    out."""
    tracks = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture"}]
    picture = [
        {"track": "V1", "in": 0, "out": 200, "clip": "A001", "src": 1000, "src_fps": 24},
        {"track": "V2", "in": 50, "out": 100, "clip": "Three Months Later", "src": None, "src_fps": None},
    ]
    assert ed.picture_cut_names(picture, tracks, graphics=True) == ["Three Months Later", "A001"]
    assert ed.picture_cuts(picture, tracks, graphics=True) == [50, 100]
    assert ed.picture_cuts(picture, tracks) == []


def test_a_crawl_keyed_over_the_last_shot_is_its_own_row():
    """Fork: a clip laid over the tracks below by a key ("over": the end
    crawl) is a Cut list row; picture sync's cuts don't see it."""
    tracks = [{"name": "V1", "kind": "picture"}, {"name": "V3", "kind": "picture"}]
    picture = [
        {"track": "V1", "in": 0, "out": 300, "clip": "126B_03", "src": 5000, "src_fps": 24, "fade_out": 100},
        {"track": "V3", "in": 180, "out": 600, "clip": "Temp Rolling Credits", "src": 86400, "src_fps": 24,
         "effects": ["3DMatte_2"], "over": True},
    ]
    assert ed.picture_cut_names(picture, tracks, graphics=True) == ["Temp Rolling Credits"]
    assert ed.picture_cuts(picture, tracks, graphics=True) == [180]
    assert ed.picture_cuts(picture, tracks) == []


def test_plates_are_what_the_comp_is_made_of_not_everything_below():
    """Fork: a clip that fills the frame under the shot hides the clips
    below it; a keyed one lets them count."""
    tracks = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture"},
              {"name": "V3", "kind": "picture"}, {"name": "V4", "kind": "picture", "vfx": True}]
    picture = [
        {"track": "V1", "in": 0, "out": 100, "clip": "UNDER", "src": 1000, "src_fps": 24},
        {"track": "V2", "in": 0, "out": 100, "clip": "PLATE", "src": 2000, "src_fps": 24},
        {"track": "V3", "in": 0, "out": 100, "clip": "SH_010_comp_v001", "src": 0, "src_fps": 24},
    ]
    shots = [{"track": "V4", "text": "SH_010", "in": 0, "out": 100}]
    got = ed.vfx_plates(picture, shots, tracks)
    assert [c["clip"] for c in got[0]["clips"]] == ["SH_010_comp_v001", "PLATE"]
    assert got[0]["clips"][0]["comp"] is True
    keyed = [{"track": "V2", "in": 0, "out": 100, "kind": "clip", "clip": "PLATE",
              "fx": [{"label": "AniMatte", "settings": "", "keyframed": False}]}]
    got = ed.vfx_plates(picture, shots, tracks, opticals=keyed)
    assert [c["clip"] for c in got[0]["clips"]] == ["SH_010_comp_v001", "PLATE", "UNDER"]
