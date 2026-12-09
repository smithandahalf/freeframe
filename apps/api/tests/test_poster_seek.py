"""The poster frame is taken 10% in, not from frame 0.

Films open on black (fade, slate, leader), and the thumbnail filter only
considers the frames right after the seek point, so a poster from 0 was a
black card in the grid.
"""
from packages.transcoder.ffmpeg_transcoder import _poster_seek_args


def test_seeks_ten_percent_in():
    assert _poster_seek_args(100.0) == ["-ss", "10.000"]


def test_long_films_cap_at_two_minutes():
    assert _poster_seek_args(5960.0) == ["-ss", "120.000"]


def test_short_or_unknown_clips_start_at_zero():
    assert _poster_seek_args(None) == []
    assert _poster_seek_args(0) == []
    assert _poster_seek_args(3.0) == []
