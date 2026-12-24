"""The picture change list (fork): visible picture and matching events."""
from apps.api.services import cut_diff as cd

T = [{"name": "V1", "kind": "picture"}, {"name": "V2", "kind": "picture"}, {"name": "V3", "kind": "picture"}]


def c(track, a, b, clip, src, tape="A001", effects=()):
    return {"track": track, "in": a, "out": b, "clip": clip, "tape": tape, "file": "", "src": src,
            "src_fps": 24, "speed": 1.0, "effects": list(effects)}


def diff(old, new):
    return cd.compare(cd.visible(old, T), cd.visible(new, T))


def kinds(r):
    return [(x["kind"], (x["new"] or {}).get("clip"), (x["old"] or {}).get("clip")) for x in r["changes"]]


def test_only_the_top_clip_is_seen_and_a_clip_split_by_a_cutaway_joins_back():
    pic = [c("V1", 0, 100, "A", 1000), c("V2", 40, 60, "X", 9000)]
    v = cd.visible(pic, T)
    assert [(e["clip"], e["rec_in"], e["rec_out"], e["src_in"]) for e in v] == [
        ("A", 0, 40, 1000), ("X", 40, 60, 9000), ("A", 60, 100, 1060)]
    # A clip on V1 covered completely by one on V2 is not in the cut at all.
    assert [e["clip"] for e in cd.visible([c("V1", 0, 100, "A", 1000), c("V2", 0, 100, "B", 2000)], T)] == ["B"]


def test_a_cutaway_laid_over_a_shot_is_added_over_it_and_the_shot_unchanged():
    r = diff([c("V1", 0, 100, "A", 1000)], [c("V1", 0, 100, "A", 1000), c("V2", 40, 60, "X", 9000)])
    assert kinds(r) == [("added", "X", None)]
    assert r["changes"][0]["over"] == "A" and r["counts"]["unchanged"] == 1


def test_the_same_picture_rebuilt_on_other_tracks_is_no_change():
    assert diff([c("V1", 0, 100, "A", 1000)], [c("V3", 0, 100, "A", 1000)])["changes"] == []


def test_trims_moves_and_replacements():
    old = [c("V1", 0, 100, "A", 1000), c("V1", 100, 200, "B", 2000), c("V1", 200, 300, "C", 3000), c("V1", 300, 400, "D", 4000)]
    new = [c("V1", 0, 90, "A", 1000), c("V1", 90, 190, "D", 4000), c("V1", 190, 290, "B", 2000), c("V1", 290, 350, "E", 5000, "B002")]
    r = diff(old, new)
    assert kinds(r) == [("trimmed", "A", "A"), ("moved", "D", "D"), ("replaced", "E", "C")]
    a = r["changes"][0]
    assert (a["head"], a["tail"]) == (0, -10)
    assert r["changes"][1]["shift"] == -210


def test_head_extended_and_removed_and_added_at_the_end():
    old = [c("V1", 0, 100, "A", 1000), c("V1", 100, 150, "B", 2000)]
    new = [c("V1", 0, 104, "A", 996), c("V1", 104, 130, "Z", 7000, "Z9")]
    r = diff(old, new)
    trimmed = [x for x in r["changes"] if x["kind"] == "trimmed"][0]
    assert trimmed["head"] == 4 and trimmed["tail"] == 0
    assert ("replaced", "Z", "B") in kinds(r)


def test_a_title_or_pip_over_a_shot_is_an_overlay_and_the_shot_unchanged():
    old = [c("V1", 0, 100, "A", 1000)]
    new = [c("V1", 0, 100, "A", 1000), c("V2", 20, 60, "Main title", 0, effects=["Matte Key"]),
           c("V3", 70, 90, "PIP shot", 5000, effects=["Picture-in-Picture"])]
    assert [e["clip"] for e in cd.visible(new, T)] == ["A"]
    r = cd.compare_cuts(old, T, new, T)
    assert [(x["kind"], x["new"]["clip"], x.get("overlay")) for x in r["changes"]] == [
        ("added", "Main title", True), ("added", "PIP shot", True)]
    assert r["counts"]["overlay"] == 2 and r["counts"]["unchanged"] == 1


def test_affected_vfx_and_music():
    r = diff([c("V1", 0, 100, "A", 1000)], [c("V1", 0, 80, "A", 1000)])
    cd.affected(r["changes"], [{"shot_id": "AB_010", "record_in": 50, "record_out": 90}],
                [], [{"cue_number": "1M1", "record_in": 0, "record_out": 40}])
    assert r["changes"][0]["vfx"] == ["AB_010"] and r["changes"][0]["music"] == ["1M1"]


def test_a_cue_s_scene_comes_from_the_continuity_it_runs_through():
    from apps.api.routers.editorial import scene_hints, scene_text

    rows = [
        {"key": "0|11|EXT. PIER - DAY", "number": "11", "heading": "EXT. PIER - DAY", "start": 0, "end": 40, "summary": "Jack arrives."},
        {"key": "0|12|INT. DINER - NIGHT", "number": "12", "heading": "INT. DINER - NIGHT", "start": 40, "end": 100},
        {"key": "0|13|EXT. STREET - NIGHT", "number": "13", "heading": "EXT. STREET - NIGHT", "start": 100, "end": 160},
        {"key": "0|14|unplaced", "number": "14", "heading": "INT. CAR", "start": None, "end": None},
    ]
    edits = {"0|12|INT. DINER - NIGHT": {"summary": "Maya waits for Jack."}}
    # A cue from 39.5 s to 101 s: just brushes 11 and 13 (under 2 s), plays over 12.
    hints = scene_hints(rows, edits, 39.5, 101)
    assert [h["number"] for h in hints] == ["12"]
    assert scene_text(hints) == "Sc 12 INT. DINER - NIGHT: Maya waits for Jack."
    assert scene_text(scene_hints(rows, edits, 30, 120)) == (
        "Sc 11 EXT. PIER - DAY: Jack arrives. / Sc 12 INT. DINER - NIGHT: Maya waits for Jack. / Sc 13 EXT. STREET - NIGHT")


def test_a_reversed_or_frozen_clip_in_both_cuts_is_unchanged():
    """A clip played backwards runs from its source in down to its out; held
    on one frame it covers none. Both still match themselves (fork)."""
    def ev(clip, ri, ro, si, so, speed):
        return {"rec_in": ri, "rec_out": ro, "clip": clip, "tape": clip, "file": "", "src_in": si, "src_out": so,
                "track": "V1", "speed": speed, "effects": [], "layered": False, "key": f"{clip.lower()}|{clip.lower()}",
                "src_fps": 24}

    cut = [ev("A", 0, 100, 1000, 1100, 1.0), ev("B", 100, 404, 188725, 188421, -1.0), ev("C", 404, 410, 500, 500, 0.0),
           ev("D", 410, 500, 9000, 9090, 1.0)]
    assert cd.compare(cut, [dict(e) for e in cut])["changes"] == []


def test_a_resize_is_the_picture_not_an_overlay():
    """Avid's Resize (PaintResize) reframes a clip that still fills the frame
    (fork): it's compared as picture, so an unchanged cut has no changes."""
    assert not cd.see_through({"effects": ["PaintResize_v2", "SpatialAdapter"]})
    assert cd.see_through({"effects": ["Title"]})
    tracks = [{"name": "V1", "kind": "picture"}]
    pic = [
        {"in": 0, "out": 100, "clip": "A", "tape": "A", "src": 1000, "track": "V1", "effects": []},
        {"in": 100, "out": 200, "clip": "126_03", "tape": "126_03", "src": 5000, "track": "V1", "effects": ["PaintResize_v2"]},
        {"in": 200, "out": 300, "clip": "C", "tape": "C", "src": 9000, "track": "V1", "effects": []},
    ]
    later = [dict(p, **{"in": p["in"] + 268, "out": p["out"] + 268}) for p in pic]
    later.insert(0, {"in": 0, "out": 268, "clip": "New", "tape": "New", "src": 1, "track": "V1", "effects": []})
    out = cd.compare_cuts(pic, tracks, later, tracks)
    assert [c["kind"] for c in out["changes"]] == ["added"]
    assert not any(c.get("overlay") for c in out["changes"])



def test_sync_says_where_the_same_picture_is_in_each_cut():
    """Ganging the players (fork): a shot that moved later by 268 frames
    shows the same picture 268 frames earlier in the old cut."""
    tracks = [{"name": "V1", "kind": "picture"}]
    pic = [{"in": 0, "out": 100, "clip": "A", "tape": "A", "src": 1000, "track": "V1", "effects": []},
           {"in": 100, "out": 200, "clip": "B", "tape": "B", "src": 5000, "track": "V1", "effects": []}]
    later = [dict(p, **{"in": p["in"] + 268, "out": p["out"] + 268}) for p in pic]
    later.insert(0, {"in": 0, "out": 268, "clip": "New", "tape": "New", "src": 1, "track": "V1", "effects": []})
    out = cd.compare_cuts(pic, tracks, later, tracks)
    assert out["sync"] == [[268, 368, 0], [368, 468, 100]]


def links(old, new):
    return cd.compare_cuts(old, T, new, T)["links"]


def sp(clip_, speed):
    return dict(clip_, speed=speed)


def test_links_say_how_far_each_cuts_shot_goes():
    """For players kept on the same picture (fork): only the frames both cuts
    have of a shot go together."""
    old = [c("V1", 0, 100, "A", 1000), c("V1", 100, 200, "B", 2000), c("V1", 200, 300, "C", 3000)]
    # A loses 8 at its tail; B gains 5 at its head and 12 at its tail; C as it was.
    new = [c("V1", 0, 92, "A", 1000), c("V1", 92, 209, "B", 1995), c("V1", 209, 309, "C", 3000)]
    got = links(old, new)
    assert got == [[0, 92, 0, 92, 1], [97, 197, 100, 200, 1], [209, 309, 200, 300, 1]]
    # Frame for frame, by the source each cut plays there.
    src = lambda cut, f: next(p["src"] + f - p["in"] for p in cut if p["in"] <= f < p["out"])
    for a, b, o, _z, _w in got:
        assert all(src(new, a + k) == src(old, o + k) for k in range(b - a))


def test_links_for_a_shot_removed_added_moved_or_replaced():
    old = [c("V1", 0, 100, "A", 1000), c("V1", 100, 150, "Gone", 2000), c("V1", 150, 250, "C", 3000), c("V1", 250, 300, "D", 4000)]
    new = [c("V1", 0, 50, "D", 4000), c("V1", 50, 150, "A", 1000), c("V1", 150, 250, "C", 3000), c("V1", 250, 270, "In", 9000)]
    assert links(old, new) == [[0, 50, 250, 300, 1], [50, 150, 0, 100, 1], [150, 250, 150, 250, 1]]
    # Swapped for another: they go together, and it's said they aren't the same picture.
    assert links([c("V1", 0, 100, "A", 1000), c("V1", 100, 150, "X", 5000), c("V1", 150, 200, "B", 2000)],
                 [c("V1", 0, 100, "A", 1000), c("V1", 100, 180, "Y", 6000), c("V1", 180, 230, "B", 2000)]) == [
        [0, 100, 0, 100, 1], [100, 180, 100, 150, 0], [180, 230, 150, 200, 1]]


def test_links_keep_a_shot_together_under_a_cutaway_in_either_cut():
    plain = [c("V1", 0, 100, "A", 1000)]
    over = plain + [c("V2", 40, 60, "X", 9000)]
    assert links(plain, over) == [[0, 40, 0, 40, 1], [60, 100, 60, 100, 1]]
    assert links(over, plain) == [[0, 40, 0, 40, 1], [60, 100, 60, 100, 1]]


def test_links_for_speed_changes_reverses_and_freezes():
    a = c("V1", 0, 100, "A", 1000)
    # The same speed in both: still frame for frame, a trimmed head counted at that speed.
    assert links([sp(a, 2.0)], [sp(c("V1", 0, 90, "A", 1020), 2.0)]) == [[0, 90, 10, 100, 1]]
    assert links([sp(a, -1.0)], [sp(c("V1", 0, 90, "A", 990), -1.0)]) == [[0, 90, 10, 100, 1]]
    # Another speed: the same shot, but no frame for frame.
    assert links([a], [sp(c("V1", 0, 50, "A", 1000), 2.0)]) == [[0, 50, 0, 100, 2]]
