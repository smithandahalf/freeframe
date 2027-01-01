"""Seek toward the middle even for long films. A failed seek must allow the start."""
from unittest.mock import patch

import pytest

from packages.transcoder.thumbnail import automatic_thumbnail, ThumbnailError


@pytest.mark.parametrize("duration", [3, 100, 5960])
def test_seeks_midpoint_first_and_allows_start_on_failure(tmp_path, duration):
    out = tmp_path / "poster.jpg"
    with patch("packages.transcoder.thumbnail._run", side_effect=ThumbnailError("no frame")) as run:
        assert not automatic_thumbnail("input", out, duration, "thumbnail,scale=128:128")
    first = run.call_args_list[0].args[0]
    assert first[first.index("-ss") + 1] == f"{duration / 2:.3f}"
    assert run.call_count > 1
    assert not out.exists()


@pytest.mark.parametrize("duration", [None, 0, -1])
def test_unknown_duration_falls_back_without_seeking(tmp_path, duration):
    with patch("packages.transcoder.thumbnail._run") as run:
        assert not automatic_thumbnail("input", tmp_path / "poster.jpg", duration, "thumbnail")
    run.assert_not_called()
