"""Notes back from the edit: done markers resolve the right notes."""
from apps.api.services import comment_export
from apps.api.services.marker_import import OpenNote, match_done, parse_markers

SPEC = comment_export.snap_fps(24)
START = comment_export.tc_to_frames("01:00:00:00", SPEC)


def tcf(tc):
    return comment_export.tc_to_frames(tc, SPEC)


AVID = (
    "Dana\t01:00:01:00\tV1\tGreen\tDana: Trim the head of this shot\t1\t\n"
    "Mike\t01:00:05:12\tV1\tRed\tMike: Music too loud\t1\t\n"
    "Mike\t01:00:09:00\tV1\tRed\tdone - fixed the flash frame\t1\t\n"
    "Dana\t01:00:12:00\tV1\tGreen\tsomething the editor typed\t1\t\n"
)

EDL = """TITLE: Cut v5
FCM: NON-DROP FRAME

001  001      V     C        01:00:01:00 01:00:01:01 01:00:01:00 01:00:01:01
 |C:ResolveColorGreen |M:Dana: Trim the head of this shot |D:1
002  001      V     C        01:00:05:12 01:00:05:13 01:00:05:12 01:00:05:13
 |C:ResolveColorBlue |M:Mike: Music too loud |D:1
"""

NOTES = [
    OpenNote("a", "Trim the head of this shot", START + 24),
    OpenNote("b", "Music too loud", START + 132),
    OpenNote("c", "Flash frame at the cut", START + 216),
    OpenNote("d", "Colour is warm", START + 288),
]


def test_reads_avid_marker_text():
    ms = parse_markers(AVID)
    assert [m.tc for m in ms] == ["01:00:01:00", "01:00:05:12", "01:00:09:00", "01:00:12:00"]
    assert [m.done for m in ms] == [True, False, True, True]


def test_reads_resolve_marker_edl():
    ms = parse_markers(EDL)
    assert [(m.tc, m.done) for m in ms] == [("01:00:01:00", True), ("01:00:05:12", False)]


def test_done_markers_resolve_matching_notes():
    # a by text; c by "done" text on its frame; d by green on its frame.
    assert match_done(parse_markers(AVID), NOTES, tcf) == ["a", "c", "d"]
    assert match_done(parse_markers(EDL), NOTES, tcf) == ["a"]


def test_text_beats_timecode_and_nothing_is_guessed():
    shifted = "Dana\t02:00:00:00\tV1\tGreen\tDana: Trim the head of this shot\t1\n"
    assert match_done(parse_markers(shifted), NOTES, tcf) == ["a"]
    crowded = [OpenNote("x", "one", START), OpenNote("y", "two", START)]
    assert match_done(parse_markers("E\t01:00:00:00\tV1\tGreen\tfixed\t1\n"), crowded, tcf) == []


def test_endpoint_previews_then_resolves():
    import uuid
    from types import SimpleNamespace
    from unittest.mock import MagicMock, patch

    from apps.api.routers import comments as cr

    aid, vid = uuid.uuid4(), uuid.uuid4()
    asset = SimpleNamespace(id=aid, project_id=uuid.uuid4())
    note = SimpleNamespace(id=uuid.uuid4(), body="Trim the head of this shot", timecode_start=1.0, resolved=False)
    other = SimpleNamespace(id=uuid.uuid4(), body="Music too loud", timecode_start=5.5, resolved=False)
    db = MagicMock()
    version = SimpleNamespace(id=vid)
    media = SimpleNamespace(fps=24.0)
    q = db.query.return_value.filter.return_value
    q.first.side_effect = [version, media, version, media]
    q.all.return_value = [note, other]

    with patch.object(cr, "_get_asset", return_value=asset), \
         patch.object(cr, "require_asset_access"), \
         patch("apps.api.services.redis_service.get_redis", side_effect=RuntimeError), \
         patch.object(cr.event_service, "publish_sync") as pub:
        preview = cr.import_done_markers(
            aid, cr.MarkerImportRequest(version_id=vid, content=AVID), db=db, current_user=MagicMock(),
        )
        assert [m["comment_id"] for m in preview["matched"]] == [str(note.id)]
        assert note.resolved is False and not preview["applied"]
        done = cr.import_done_markers(
            aid, cr.MarkerImportRequest(version_id=vid, content=AVID, apply=True), db=db, current_user=MagicMock(),
        )
    assert done["applied"] and note.resolved is True and other.resolved is False
    pub.assert_called_once()


def test_markers_from_the_edit_can_come_in_as_new_comments():
    """Fork: the editor's own markers (not done marks, not notes already here)
    become comments at their timecode when asked."""
    import uuid
    from types import SimpleNamespace
    from unittest.mock import MagicMock, patch

    from apps.api.routers import comments as cr

    aid, vid = uuid.uuid4(), uuid.uuid4()
    asset = SimpleNamespace(id=aid, project_id=uuid.uuid4())
    other = SimpleNamespace(id=uuid.uuid4(), body="Music too loud", timecode_start=5.5, resolved=False)
    db = MagicMock()
    version = SimpleNamespace(id=vid)
    media = SimpleNamespace(fps=24.0)
    q = db.query.return_value.filter.return_value
    q.first.side_effect = [version, media, version, media]
    q.all.return_value = [other]
    text = "Mike\t01:00:05:12\tV1\tRed\tMike: Music too loud\t1\t\nEd\t01:00:20:00\tV1\tBlue\tNeeds a sound effect\t1\t\n"
    with patch.object(cr, "_get_asset", return_value=asset), patch.object(cr, "require_asset_access"), \
         patch("apps.api.services.redis_service.get_redis", side_effect=RuntimeError), \
         patch.object(cr.event_service, "publish_sync"):
        preview = cr.import_done_markers(aid, cr.MarkerImportRequest(version_id=vid, content=text), db=db, current_user=MagicMock())
        assert [n["body"] for n in preview["new"]] == ["Needs a sound effect"]
        # At the frame's middle (fork): 20 s in at 24 fps is frame 480, shown
        # from 20.0 s; its middle, 20.021 s, is where the viewer shows it.
        assert preview["new"][0]["timecode_start"] == 20.021
        done = cr.import_done_markers(aid, cr.MarkerImportRequest(version_id=vid, content=text, apply=True, add_new=True),
                                      db=db, current_user=MagicMock())
    assert done["added"] == 1 and done["applied"]
