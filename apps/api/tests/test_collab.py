"""Live trackers (fork): which edits tell open pages, and rooms."""
from unittest.mock import patch

from apps.api.routers import collab

A = "11111111-1111-1111-1111-111111111111"


def test_edits_announce_their_tracker():
    seen = []
    with patch.object(collab, "_project_for", return_value="p1"), patch.object(collab, "changed", side_effect=lambda p, *k: seen.append((p, k))):
        collab._publish_for(f"/assets/{A}/cues/abc")
        collab._publish_for(f"/projects/{A}/vfx/DDD_010")
        collab._publish_for(f"/assets/{A}/edit-import")
        collab._publish_for(f"/assets/{A}/continuity/rows")
        collab._publish_for("/tl/tok123/titles")
        collab._publish_for(f"/assets/{A}/comments")  # not a tracker
    assert seen == [("p1", ("music",)), ("p1", ("vfx",)), ("p1", ("vfx", "music", "continuity")),
                    ("p1", ("continuity",)), ("p1", ("titles",))]


def test_rooms_and_colours():
    assert collab.room_of("vfx", "p", "a") == "vfx:a"
    assert collab.room_of("titles", "p") == "titles:p"
    assert collab.color_for("x") == collab.color_for("x")
    assert collab.color_for("x") in collab.COLORS
