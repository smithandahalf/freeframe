"""ADR lines follow recuts (fork)."""
from types import SimpleNamespace

from apps.api.services import adr_follow as af


def _imp(picture, start=86400, fps=24):
    return SimpleNamespace(fps=fps, start_frame=start, frame_offset=0, tracks=[{"name": "V1", "kind": "picture"}],
                           picture=picture)


def _clip(clip, rec_in, rec_out, src):
    return {"in": rec_in, "out": rec_out, "clip": clip, "src": src, "track": "V1", "tape": "", "file": ""}


def test_a_line_moves_with_its_shot_when_the_cut_changes():
    old = _imp([_clip("23A_4", 86400, 86400 + 240, 1000), _clip("24_1", 86400 + 240, 86400 + 480, 5000)])
    # 24_1 is now first, 23A_4 moved 10 s later.
    new = _imp([_clip("24_1", 86400, 86400 + 240, 5000), _clip("23A_4", 86400 + 240, 86400 + 480, 1000)])
    anchors = af.anchors_for(old, 2.0, 4.0)          # inside 23A_4
    line = SimpleNamespace(t_in=2.0, t_out=4.0, anchor=anchors, check="")
    events = af._events(new)
    ra = af.rec_for(events, anchors["in"])
    assert af.to_t(new, ra) == 12.0
    assert af.to_t(new, af.rec_for(events, anchors["out"]) + 1) == 14.0
    assert line.anchor["in"]["clip"] == "23A_4"


def test_a_line_whose_shot_was_cut_is_flagged():
    old = _imp([_clip("23A_4", 86400, 86400 + 240, 1000)])
    new = _imp([_clip("99_1", 86400, 86400 + 240, 7000)])
    anchors = af.anchors_for(old, 1.0, 2.0)
    assert af.rec_for(af._events(new), anchors["in"]) is None
