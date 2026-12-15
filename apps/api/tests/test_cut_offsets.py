"""Each cut in the history keeps its own picture sync (fork)."""
from types import SimpleNamespace

from apps.api.routers import editorial


def test_an_older_cut_shows_its_own_sync():
    snap = SimpleNamespace(file_name="a.aaf", sequence_name="S", fps=24, start_frame=86400, reels=[], tracks=[],
                           shots=[], created_at=None, frame_offset=2)
    assert editorial._snap_import(snap)["frame_offset"] == 2


def test_a_cut_from_before_it_was_kept_has_none():
    snap = SimpleNamespace(file_name="a.aaf", sequence_name="S", fps=24, start_frame=0, reels=[], tracks=[],
                           shots=[], created_at=None)
    assert editorial._snap_import(snap)["frame_offset"] is None
