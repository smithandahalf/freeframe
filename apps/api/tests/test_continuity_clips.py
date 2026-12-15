"""Continuity from the cut's clip names (fork): each production names clips
its own way, and the naming is worked out from the clips."""
from apps.api.services import continuity as c


def _scenes(*numbers):
    return [{"number": n, "heading": f"INT. ROOM {n} - DAY", "script_index": 0, "blocks": [], "characters": []} for n in numbers]


def _clips(*names, length=5.0):
    return [{"a": i * length, "b": (i + 1) * length, "clip": n} for i, n in enumerate(names)]


def test_23a_4_style_is_found_and_23a_is_scene_23_when_the_script_has_no_23a():
    scenes = _scenes("22", "23", "24")
    clips = _clips("23A_4", "23B_2", "22_1", "24_3")
    pattern, share = c.clip_naming(clips, scenes)
    assert pattern == "23A_4" and share == 1.0
    parts = c.place_by_clips(clips, scenes, pattern)
    assert [p["start"] for p in parts[1]] == [0.0]  # 23A and 23B together: one stretch of 23
    assert parts[0][0]["start"] == 10.0 and parts[2][0]["start"] == 15.0


def test_other_productions_naming():
    scenes = _scenes("12", "13")
    clips = _clips("A001_S12_T3", "B002_S13_T1")
    assert c.clip_naming(clips, scenes)[0] == "S23A_T4"
    clips = _clips("Sc12-T3", "Sc13-T1")
    assert c.clip_naming(clips, scenes)[1] == 1.0


def test_a_scene_cut_into_two_places_gets_both():
    scenes = _scenes("5", "6")
    parts = c.place_by_clips(_clips("5_1", "6_2", "5_3"), scenes, "23A_4")
    assert len(parts[0]) == 2 and len(parts[1]) == 1


def test_camera_roll_names_are_not_scenes():
    scenes = _scenes("1", "2")
    pattern, share = c.clip_naming(_clips("A001C003_230412_R1AB", "B002C010_230412_R2CD"), scenes)
    assert share == 0.0
