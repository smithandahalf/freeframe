"""Music cue sheets built from an Avid AAF (fork): the parts that don't need
a file. Reading real AAFs was checked against Avid exports by hand."""
from apps.api.services import aaf_import as aaf

REELS = [{"reel": 1, "frame": 86400}, {"reel": 2, "frame": 100000}]


def use(track, source, a, b):
    return {"track": track, "source": source, "in": a, "out": b}


def test_uses_of_the_same_music_join_across_tracks_and_crossfades():
    uses = [
        use("MX 06", "Love is in the air.wav", 86400, 87000),
        use("MX 07", "Love is in the air.wav", 86900, 88000),  # overlaps on another track
        use("MX 07", "Love is in the air.wav", 88001, 88500),  # one frame later: same cue
        use("MX 01", "Theme.wav", 90000, 91000),
    ]
    cues = aaf.build_cues(uses, REELS, ["MX 01", "MX 06", "MX 07"])
    assert [(c["cue_number"], c["source_name"], c["record_in"], c["record_out"]) for c in cues] == [
        ("1M1", "Love is in the air.wav", 86400, 88500),
        ("1M2", "Theme.wav", 90000, 91000),
    ]


def test_tracks_not_chosen_are_left_out():
    uses = [use("MX 01", "A.wav", 86400, 87000), use("SFX", "Door.wav", 86500, 86600)]
    assert [c["source_name"] for c in aaf.build_cues(uses, REELS, ["MX 01"])] == ["A.wav"]


def test_a_cue_over_a_reel_break_is_split_and_numbered_per_reel():
    uses = [use("MX 01", "A.wav", 99000, 101000), use("MX 01", "B.wav", 102000, 103000)]
    cues = aaf.build_cues(uses, REELS, ["MX 01"])
    assert [(c["cue_number"], c["reel"], c["record_in"], c["record_out"]) for c in cues] == [
        ("1M1", 1, 99000, 100000),
        ("2M1", 2, 100000, 101000),
        ("2M2", 2, 102000, 103000),
    ]


def test_without_reel_breaks_cues_run_m1_m2():
    uses = [use("MX", "A.wav", 0, 10), use("MX", "B.wav", 20, 30)]
    assert [c["cue_number"] for c in aaf.build_cues(uses, [], ["MX"])] == ["M1", "M2"]


def test_mixdowns_and_subsequences_are_flagged():
    uses = [use("MX", "R2_sc018.Copy.01.Sub.04,Audio Mixdown,1", 0, 10), use("MX", "Song.wav", 20, 30)]
    flags = {c["source_name"]: c["needs_review"] for c in aaf.build_cues(uses, [], ["MX"])}
    assert flags == {"R2_sc018.Copy.01.Sub.04,Audio Mixdown,1": True, "Song.wav": False}


def test_titles_guessed_from_source_names():
    assert aaf.clean_title("07 - Alexander Desplat - The Kiss") == "Alexander Desplat - The Kiss"
    assert aaf.clean_title("Love is in the air 05_04_49_04.wav") == "Love is in the air"
    assert aaf.clean_title("DDD theme warm.wav") == "DDD theme warm"


def test_default_tracks_prefer_music_names():
    tracks = [
        {"name": "MX 01", "kind": "sound", "muted": False, "clips": 3},
        {"name": "DIA 1", "kind": "sound", "muted": False, "clips": 9},
        {"name": "MX 02", "kind": "sound", "muted": True, "clips": 2},
        {"name": "VFX ID", "kind": "picture", "muted": False, "clips": 5},
    ]
    assert aaf.default_music_tracks(tracks) == ["MX 01"]
    assert aaf.default_vfx_tracks(tracks, [{"track": "VFX ID", "text": "X", "in": 0, "out": 1}]) == ["VFX ID"]


def test_timecode_and_reels():
    assert aaf.timecode(86400, 24) == "01:00:00:00"
    assert aaf.timecode(108259, 24) == "01:15:10:19"
    assert aaf.reel_of(86399, REELS) == 1
    assert aaf.reel_of(100000, REELS) == 2


def test_reel_locator_names():
    for name, n in (("R2", "2"), ("r 3", "3"), ("Reel 4", "4"), ("R05", "5")):
        assert aaf.REEL_LOCATOR.fullmatch(name).group(1) == n
    assert aaf.REEL_LOCATOR.fullmatch("Reel break here") is None


def test_vfx_shots_from_the_chosen_label_track_in_order():
    shots = [
        {"track": "VFX ID", "text": "DDD_008_010", "in": 101000, "out": 101046},
        {"track": "VFX ID", "text": "DDD_001_010\nsky replacement", "in": 90000, "out": 90507},
        {"track": "TITLES", "text": "MAIN TITLE", "in": 86400, "out": 86500},
        {"track": "VFX ID", "text": "DDD_008_010", "in": 102000, "out": 102017},
    ]
    rows = aaf.build_shots(shots, REELS, ["VFX ID"])
    assert [(r["shot_id"], r["reel"], r["record_in"]) for r in rows] == [
        ("DDD_001_010", 1, 90000),
        ("DDD_008_010", 2, 101000),
        ("DDD_008_010", 2, 102000),
    ]
    assert rows[0]["label"] == "DDD_001_010\nsky replacement"


def test_label_track_is_the_one_with_shot_ids():
    """Captions on picture tracks (dialogue, scene notes) don't make them label
    tracks when another track carries the VFX IDs (fork)."""
    tracks = [{"name": f"V{i}", "kind": "picture", "muted": False, "clips": 10} for i in (1, 6, 7)]
    shots = [
        {"track": "V7", "text": "DDD_001_010", "in": 0, "out": 1},
        {"track": "V7", "text": "DDD_004_010", "in": 2, "out": 3},
        {"track": "V6", "text": "MERKE: Honey, it's just me", "in": 4, "out": 5},
        {"track": "V1", "text": "EXT SCHOOL:\nLIGHTNING HITS", "in": 6, "out": 7},
    ]
    assert aaf.default_vfx_tracks(tracks, shots) == ["V7"]
    assert aaf.VFX_ID.match("AB-012-020A") and aaf.VFX_ID.match("SH0420") and not aaf.VFX_ID.match("HOUSE GLOWS")


def test_stacked_video_tracks_gaps():
    """Avid's stacked video tracks: 'show the layer below' pieces are gaps."""
    assert "ScopeReference" in aaf.GAPS and "Filler" in aaf.GAPS


def test_cues_carry_their_pieces_only_when_the_music_offset_is_known():
    """Fork: newly imported music knows which part of the song each piece
    plays; the cue keeps its pieces for matching (the cue sheet rebuild
    leaves them out of the stored row)."""
    uses = [
        {"track": "MX", "source": "A.wav", "in": 0, "out": 50, "src_in": 100},
        {"track": "MX", "source": "A.wav", "in": 50, "out": 80, "src_in": 400},
    ]
    cues = aaf.build_cues(uses, [], ["MX"])
    assert cues[0]["segs"] == [[0, 50, 100], [50, 80, 400]]
    uses[1].pop("src_in")
    assert "segs" not in aaf.build_cues(uses, [], ["MX"])[0]
