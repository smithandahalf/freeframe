"""Comments export on the frame the viewer showed (fork, Codex #385 finding 3).

A comment left on a paused frame n is stored at (or near) the frame's middle,
(n + 0.5) / fps. Every export puts it on frame n: the viewer's convention,
frame n running from n/fps up to (n + 1)/fps. Rounding to the nearest frame
boundary put half of them a frame late and merged neighbours.
"""
from datetime import datetime, timezone

import pytest

from apps.api.services import comment_export as ce

START24 = ce.tc_to_frames("01:00:00:00", ce.snap_fps(24.0))


def row(i, tc, tc_end=None, body=None):
    return ce.CommentRow(
        id=f"c{i}", parent_id=None, author_name="Dana", author_email="d@x.io",
        body=body or f"Note {i}", timecode_start=tc, timecode_end=tc_end, resolved=False,
        created_at=datetime(2026, 12, 21, 9, 0, i % 60, tzinfo=timezone.utc), version_number=1,
    )


def mid(n, spec):
    return (n + 0.5) * spec.frame_dur_num / spec.frame_dur_den


RATES = [24.0, 23.976, 25.0, 29.97, 30.0, 59.94, 60.0, 47.952, 119.88, 120.0]


@pytest.mark.parametrize("fps", RATES)
def test_a_frame_middle_is_that_frame_odd_and_even_far_into_a_feature(fps):
    spec = ce.snap_fps(fps)
    tb = spec.timebase
    for n in [0, 1, 2, 3, 101, 102, 103, tb * 3600 - 1, tb * 3600, 2 * tb * 3600 + 17]:
        assert ce.seconds_to_frames(mid(n, spec), spec) == n
        # Its exact start is it too; a hair before is the frame before.
        start = n * spec.frame_dur_num / spec.frame_dur_den
        assert ce.seconds_to_frames(start, spec) == n
        if n:
            assert ce.seconds_to_frames(start - 1e-4 / tb, spec) == n - 1
        # Anywhere inside it.
        assert ce.seconds_to_frames(start + 0.9 * spec.frame_dur_num / spec.frame_dur_den, spec) == n


def test_codex_reproduction_at_true_24():
    spec = ce.snap_fps(24.0)
    assert [ce.seconds_to_frames((n + 0.5) / 24, spec) for n in (1, 2, 3, 101, 103)] == [1, 2, 3, 101, 103]


def test_adjacent_comments_stay_two_markers_in_every_format():
    spec = ce.snap_fps(24.0)
    rows = [row(1, mid(101, spec), body="Left"), row(2, mid(102, spec), body="Right")]
    markers = ce.build_markers(rows, spec)
    assert [m.frames for m in markers] == [101, 102]

    avid = ce.to_avid_markers(markers, spec, START24).splitlines()
    assert [line.split("\t")[1] for line in avid] == ["01:00:04:05", "01:00:04:06"]

    edl = ce.to_edl(markers, spec, START24, "Demo")
    assert "01:00:04:05 01:00:04:06 01:00:04:05 01:00:04:06" in edl
    assert "01:00:04:06 01:00:04:07 01:00:04:06 01:00:04:07" in edl

    fcpxml = ce.to_fcpxml(markers, spec, "Demo", 24 * 60)
    assert 'start="101/24s"' in fcpxml and 'start="102/24s"' in fcpxml

    premiere = ce.to_premiere_xml(markers, spec, "Demo", 24 * 60)
    assert "<in>101</in>" in premiere and "<in>102</in>" in premiere

    csv_text = ce.to_csv(rows, spec)
    assert "00:00:04:05" in csv_text and "00:00:04:06" in csv_text


def test_fractional_rates_in_the_xml_are_multiples_of_the_frame():
    spec = ce.snap_fps(23.976)
    markers = ce.build_markers([row(1, mid(86401, spec))], spec)
    assert markers[0].frames == 86401
    assert f'start="{86401 * 1001}/24000s"' in ce.to_fcpxml(markers, spec, "Demo", 24 * 3600 * 2)


def test_ranges_end_on_the_frame_the_viewer_shows_and_out_points_on_a_boundary_are_exclusive():
    spec = ce.snap_fps(24.0)
    # From frame 10 to frame 14 as shown (both mid-frame): five frames.
    (m,) = ce.build_markers([row(1, mid(10, spec), tc_end=mid(14, spec))], spec)
    assert (m.frames, m.duration_frames) == (10, 5)
    # Ending exactly at frame 15's start: frames 10–14, still five.
    (m,) = ce.build_markers([row(1, mid(10, spec), tc_end=15 / 24)], spec)
    assert m.duration_frames == 5


def test_lengths_still_round_to_the_nearest_frame():
    spec = ce.snap_fps(24.0)
    assert ce.duration_to_frames(60.0, spec) == 1440
    assert ce.duration_to_frames(59.99, spec) == 1440


def test_older_comments_stored_anywhere_in_a_frame_keep_their_frame():
    # Comments from before frame-middle seeking: wherever the playhead was.
    spec = ce.snap_fps(25.0)
    for t, n in [(2.52, 63), (2.5399, 63), (2.54, 63), (2.559, 63), (2.56, 64), (10.0, 250)]:
        assert ce.seconds_to_frames(t, spec) == n


def test_imported_markers_become_comments_on_that_frame():
    for fps in RATES:
        spec = ce.snap_fps(fps)
        for f in [0, 5, 101, 3600 * spec.timebase + 7]:
            secs = round(ce.frame_middle_seconds(f, spec), 3)
            assert ce.seconds_to_frames(secs, spec) == f
