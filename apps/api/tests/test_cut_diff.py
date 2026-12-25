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


def both_ways(old, new):
    """The comparison each way, checked to say the same thing: one's links are
    the other's, turned round."""
    there, back = cd.compare_cuts(old, T, new, T), cd.compare_cuts(new, T, old, T)
    assert sorted(there["links"]) == sorted([c_, d, a, b, w] for a, b, c_, d, w in back["links"])
    return there, back


def listed(r):
    return [(x["kind"], (x["new"] or x["old"])["clip"], x["at"], x["length"]) for x in r["changes"]]


def test_a_shot_split_by_a_cutaway_and_whole_again():
    """Codex's case on #426: every frame of A survives, so all of it goes
    together and none of it is removed or trimmed."""
    split = [c("V1", 0, 48, "A", 0), c("V1", 48, 60, "B", 500, "B001"), c("V1", 60, 108, "A", 48)]
    whole = [c("V1", 0, 96, "A", 0)]
    out, in_ = both_ways(split, whole)
    assert out["links"] == [[0, 48, 0, 48, 1], [48, 96, 60, 108, 1]]
    assert listed(out) == [("removed", "B", 48, -12)] and out["counts"] == {"removed": 1, "unchanged": 1}
    assert in_["links"] == [[0, 48, 0, 48, 1], [60, 108, 48, 96, 1]]
    assert listed(in_) == [("added", "B", 48, 12)] and in_["counts"] == {"added": 1, "unchanged": 1}


def test_a_cutaway_laid_over_a_shot_and_taken_off_again():
    whole = [c("V1", 0, 100, "A", 1000)]
    over = whole + [c("V2", 40, 60, "X", 9000, "X001")]
    out, in_ = both_ways(over, whole)
    assert out["links"] == [[0, 40, 0, 40, 1], [60, 100, 60, 100, 1]] == in_["links"]
    assert listed(out) == [("removed", "X", 40, -20)]
    assert listed(in_) == [("added", "X", 40, 20)]


def test_several_cutaways_and_a_trim_either_way():
    split = [c("V1", 0, 30, "A", 100), c("V1", 30, 40, "B", 0, "B1"), c("V1", 40, 70, "A", 130), c("V1", 70, 85, "C", 0, "C1"),
             c("V1", 85, 120, "A", 160), c("V1", 120, 150, "D", 0, "D1")]
    # Whole, with 5 off its head and 6 more at its tail.
    whole = [c("V1", 0, 96, "A", 105), c("V1", 96, 126, "D", 0, "D1")]
    out, in_ = both_ways(split, whole)
    assert out["links"] == [[0, 25, 5, 30, 1], [25, 55, 40, 70, 1], [55, 90, 85, 120, 1], [96, 126, 120, 150, 1]]
    a, a2 = (next(x for x in r["changes"] if x["kind"] == "trimmed") for r in (out, in_))
    assert (a["head"], a["tail"], a["length"]) == (-5, 6, 1) and (a2["head"], a2["tail"], a2["length"]) == (5, -6, -1)
    assert [(k, n) for k, n, *_ in listed(out) if k != "trimmed"] == [("removed", "B"), ("removed", "C")]
    assert [(k, n) for k, n, *_ in listed(in_) if k != "trimmed"] == [("added", "B"), ("added", "C")]


def test_a_cutaway_taken_out_is_not_replaced_by_the_next_shot_along():
    old = [c("V1", 0, 48, "A", 0), c("V1", 48, 60, "B", 500, "B1"), c("V1", 60, 108, "A", 48), c("V1", 108, 150, "C", 0, "C1")]
    new = [c("V1", 0, 96, "A", 0), c("V1", 96, 116, "N", 0, "N1"), c("V1", 116, 158, "C", 0, "C1")]
    out, in_ = both_ways(old, new)
    assert listed(out) == [("removed", "B", 48, -12), ("added", "N", 96, 20)]
    assert listed(in_) == [("added", "B", 48, 12), ("removed", "N", 108, -20)]


def test_the_same_frames_used_twice_are_a_shot_of_their_own():
    """Not a piece of the first use: that one taken out is a change."""
    once = [c("V1", 0, 48, "A", 0), c("V1", 48, 90, "B", 0, "B1")]
    twice = once + [c("V1", 90, 120, "A", 10)]
    out, in_ = both_ways(twice, once)
    assert listed(out) == [("removed", "A", 90, -30)] and out["links"] == [[0, 90, 0, 90, 1]] or out["links"] == [
        [0, 48, 0, 48, 1], [48, 90, 48, 90, 1]]
    assert listed(in_) == [("added", "A", 90, 30)]


def test_a_title_over_the_far_half_of_a_shot_rides_with_it():
    title = dict(effects=["Matte Key"])
    split = [c("V1", 0, 48, "A", 0), c("V1", 48, 60, "B", 500, "B1"), c("V1", 60, 108, "A", 48), c("V2", 70, 90, "Title", 0, **title)]
    whole = [c("V1", 0, 96, "A", 0), c("V2", 58, 78, "Title", 0, **title)]
    out, in_ = both_ways(split, whole)
    assert listed(out) == [("removed", "B", 48, -12)] and listed(in_) == [("added", "B", 48, 12)]


def test_pieces_at_another_speed_go_with_their_own_part():
    split = [c("V1", 0, 48, "A", 0), c("V1", 48, 60, "B", 500, "B1"), c("V1", 60, 108, "A", 48)]
    whole = [sp(c("V1", 0, 48, "A", 0), 2.0)]
    out, _ = both_ways(split, whole)
    assert out["links"] == [[0, 24, 0, 48, 2], [24, 48, 60, 108, 2]]


def test_random_recuts_lose_nothing_either_way():
    """Two cuts of the same shots, each with cutaways cut in or laid over at
    random: every frame they share is linked, frame for frame, both ways, and
    nothing that's still in the cut is listed as gone."""
    import random

    def cut(rng, shots, tag):
        pic, at = [], 0
        for name, src, length in shots:
            a = src + rng.randrange(0, 12)
            b = src + length - rng.randrange(0, 12)
            for k in range(rng.randrange(0, 3)):
                m = rng.randrange(a + 3, a + 3 + max(1, (b - a) // 3))
                if b - m < 6:
                    break
                way = rng.random()
                pic.append(c("V1", at, at + m - a, name, a, name))
                at += m - a
                long = rng.randrange(3, 20)
                if way < 0.6:
                    pic.append(c("V1", at, at + long, f"{tag}{name}{k}", 0, f"{tag}{name}{k}"))
                    at += long
                a = m
                if way >= 0.6 and b - a > long + 4:
                    # Laid over: the shot runs on under it.
                    pic.append(c("V2", at, at + long, f"{tag}o{name}{k}", 0, f"{tag}o{name}{k}"))
            pic.append(c("V1", at, at + b - a, name, a, name))
            at += b - a
        return pic

    def frames(pic):
        return {f: (e["clip"], e["src_in"] + f - e["rec_in"]) for e in cd.visible(pic, T) for f in range(e["rec_in"], e["rec_out"])}

    for seed in range(400):
        rng = random.Random(seed)
        shots = [(f"S{i}", 1000 * i, rng.randrange(40, 160)) for i in range(5)]
        old, new = cut(rng, shots, "o"), cut(rng, shots, "n")
        out, back = both_ways(old, new)
        was, now = frames(old), frames(new)
        linked_new, linked_old = {}, set()
        for a, b, o, _d, what in out["links"]:
            if what != cd.SAME:
                continue
            for k in range(b - a):
                assert now[a + k] == was[o + k], seed
                assert a + k not in linked_new and o + k not in linked_old, seed
                linked_new[a + k] = o + k
                linked_old.add(o + k)
        shared = set(was.values()) & set(now.values())
        assert {now[f] for f in linked_new} == shared, seed
        for r, here in ((out, linked_old), (back, set(linked_new))):
            for x in r["changes"]:
                if x["kind"] in ("removed", "replaced"):
                    e = x["old"]
                    assert not here & set(range(e["rec_in"], e["rec_out"])), (seed, x)
