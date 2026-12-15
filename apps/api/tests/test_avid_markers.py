"""Avid marker export for a cut (fork)."""
from apps.api.routers import markers
from apps.api.services import comment_export


def test_markers_are_sorted_and_cut_short_of_the_next():
    spec = comment_export.snap_fps(24)
    a = markers._line("VFX", 86400 + 10, "V1", "Cyan", "VFX AB_010", 100, spec)
    b = markers._line("ADR", 86400 + 50, "V1", "Yellow", "ADR 001 MAYA:", 24, spec)
    c = markers._line("Mike", 86400 + 50, "V1", "Red", "same frame", 1, spec)
    text = markers.merge([b, a, c])
    lines = [l.split("\t") for l in text.strip().splitlines()]
    assert [l[1] for l in lines] == ["01:00:00:10", "01:00:02:02"]
    assert lines[0][5] == "40"  # cut short of the ADR line
    assert lines[1][4] == "ADR 001 MAYA:"
