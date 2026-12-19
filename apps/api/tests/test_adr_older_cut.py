"""ADR on an older cut (fork): today's lines, where their picture is in it."""
from types import SimpleNamespace

from apps.api.services import adr_follow


def _cut(picture, start=86400, fps=24):
    return SimpleNamespace(picture=picture, tracks=[{"name": "V1", "kind": "picture"}], fps=fps, start_frame=start, frame_offset=0)


def test_a_line_is_placed_where_its_picture_is_in_the_older_cut():
    now = _cut([{"track": "V1", "in": 86400, "out": 86500, "clip": "56_03* SER", "tape": "56_03", "src": 1000, "src_fps": 24}])
    line = SimpleNamespace(t_in=1.0, t_out=2.0, anchor=adr_follow.anchors_for(now, 1.0, 2.0))
    # In the older cut the same picture came 48 frames (2 s) later, named the old way.
    older = _cut([{"track": "V1", "in": 86400, "out": 86448, "clip": "X", "tape": "X", "src": 0, "src_fps": 24},
                  {"track": "V1", "in": 86448, "out": 86548, "clip": "56_03", "tape": "56_03", "src": 1000, "src_fps": 24}])
    assert adr_follow.placed_in([line], older) == [(3.0, 4.0)]
    # The line itself doesn't move.
    assert (line.t_in, line.t_out) == (1.0, 2.0)


def test_a_line_whose_picture_isnt_in_the_older_cut_has_no_place():
    now = _cut([{"track": "V1", "in": 86400, "out": 86500, "clip": "A", "tape": "A", "src": 1000, "src_fps": 24}])
    line = SimpleNamespace(t_in=1.0, t_out=2.0, anchor=adr_follow.anchors_for(now, 1.0, 2.0))
    older = _cut([{"track": "V1", "in": 86400, "out": 86500, "clip": "B", "tape": "B", "src": 1000, "src_fps": 24}])
    assert adr_follow.placed_in([line], older) == [None]
    assert adr_follow.placed_in([SimpleNamespace(t_in=0, t_out=1, anchor=None)], older) == [None]
