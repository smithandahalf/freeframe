"""Media Composer marker text: what Tools > Markers > Import Markers reads.

Six tab-separated fields per line: name, timecode, track, colour, comment,
duration in frames. Media Composer rejects overlapping markers on a track,
so a long marker stops short of the next one.
"""
from datetime import datetime, timezone

from apps.api.services.comment_export import (
    CommentRow,
    avid_track_is_valid,
    build_markers,
    snap_fps,
    tc_to_frames,
    to_avid_markers,
)

SPEC24 = snap_fps(24.0)
START = tc_to_frames("01:00:00:00", SPEC24)


def _row(i, *, parent=None, tc=None, tc_end=None, resolved=False, body="Note", author="Dana"):
    return CommentRow(
        id=f"c{i}", parent_id=parent, author_name=author,
        author_email=f"{author.lower()}@x.io", body=body,
        timecode_start=tc, timecode_end=tc_end, resolved=resolved,
        created_at=datetime(2026, 12, 9, 12, 0, i, tzinfo=timezone.utc),
        version_number=1,
    )


def _lines(rows, **kw):
    return to_avid_markers(build_markers(rows, SPEC24), SPEC24, START, **kw).splitlines()


def test_six_tab_separated_fields_at_sequence_timecode():
    (line,) = _lines([_row(1, tc=10.5, body="Trim the head")])
    assert line.split("\t") == ["Dana", "01:00:10:12", "V1", "Red", "Dana: Trim the head", "1"]


def test_resolved_notes_are_green_and_open_ones_red():
    lines = _lines([_row(1, tc=1.0), _row(2, tc=2.0, resolved=True)])
    assert [l.split("\t")[3] for l in lines] == ["Red", "Green"]


def test_replies_fold_into_the_comment_on_one_line():
    (line,) = _lines([
        _row(1, tc=1.0, body="Music too loud"),
        _row(2, parent="c1", author="Mike", body="Dipped 3 dB"),
    ])
    assert line.split("\t")[4] == "Dana: Music too loud | Mike: Dipped 3 dB"


def test_tabs_and_newlines_in_a_note_cannot_break_the_line():
    (line,) = _lines([_row(1, tc=1.0, body="one\ttwo\nthree")])
    fields = line.split("\t")
    assert len(fields) == 6
    assert fields[4] == "Dana: one two three"


def test_ranges_keep_their_length_but_never_overlap_the_next_marker():
    lines = _lines([_row(1, tc=1.0, tc_end=5.0), _row(2, tc=3.0)])
    first, second = (l.split("\t") for l in lines)
    assert first[5] == "48"   # cut back from 96 to end where the next starts
    assert second[5] == "1"


def test_same_frame_notes_become_one_marker_with_both_names():
    (line,) = _lines([_row(1, tc=2.0, body="A"), _row(2, tc=2.0, body="B", author="Mike")])
    name, _, _, _, comment, _ = line.split("\t")
    assert name == "Dana, Mike"
    assert comment == "Dana: A — Mike: B"


def test_track_choice_and_validation():
    (line,) = _lines([_row(1, tc=1.0)], track="A2")
    assert line.split("\t")[2] == "A2"
    assert avid_track_is_valid("V1") and avid_track_is_valid("A12")
    assert not avid_track_is_valid("V0") and not avid_track_is_valid("TC") and not avid_track_is_valid("V1\t")
