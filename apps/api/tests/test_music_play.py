"""A cue's pieces as the cut plays them (fork)."""
from apps.api.services import music_play

FPS = 24


def test_pieces_are_placed_in_their_file_with_their_fades_and_levels():
    uses = [
        {"track": "MX 01", "source": "Song", "in": 100, "out": 200, "fade_in": 12, "fade_out": 0, "src_sec": 10.0,
         "gain": 0.5, "curve": [[50, 1.0], [100, 0.0]]},
        {"track": "MX 01", "source": "Song", "in": 200, "out": 260, "fade_in": 0, "fade_out": 24, "src_sec": 30.0},
        {"track": "MX 02", "source": "Song", "in": 100, "out": 200, "src_sec": 10.0},   # the other half of a stereo pair
        {"track": "DX 01", "source": "Song", "in": 100, "out": 200, "src_sec": 10.0},   # not a music track
        {"track": "MX 01", "source": "Other", "in": 100, "out": 200, "src_sec": 1.0},
    ]
    ps = music_play.pieces(uses, {"MX 01", "MX 02"}, "Song", 100, 260, FPS)
    assert [(p["in"], p["out"], p["sec"]) for p in ps] == [(100, 200, 10.0), (200, 260, 30.0)]
    assert ps[0]["fade_in"] == 12 and ps[0]["gain"] == 0.5 and ps[0]["curve"] == [[50.0, 1.0], [100.0, 0.0]]
    assert ps[1]["fade_out"] == 24 and ps[1]["gain"] == 1.0
    assert music_play.placed(ps)


def test_a_cue_split_at_a_reel_starts_its_piece_later_in_the_file():
    uses = [{"track": "MX 01", "source": "Song", "in": 100, "out": 300, "fade_in": 12, "fade_out": 24, "src_sec": 10.0,
             "curve": [[150, 0.5]]}]
    ps = music_play.pieces(uses, {"MX 01"}, "Song", 196, 300, FPS)
    # 96 frames in: 4 s further into the song; the fade in belongs to the part before.
    assert ps == [{"in": 196, "out": 300, "sec": 14.0, "fade_in": 0, "fade_out": 24, "gain": 1.0,
                   "curve": [[54.0, 0.5]], "track": "MX 01"}]


def test_an_older_import_has_no_place_in_the_file():
    ps = music_play.pieces([{"track": "MX 01", "source": "Song", "in": 0, "out": 10}], {"MX 01"}, "Song", 0, 10, FPS)
    assert ps[0]["sec"] is None and not music_play.placed(ps)
    assert music_play.source_info([{"source": "Song", "src_len": 192.5, "src_tc": [0, 25.0]}], "Song") == {"length": 192.5, "tc": [0, 25.0]}
