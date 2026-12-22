"""A new AAF over an old one (fork): what was typed on a cue and the VFX
labels hidden one by one follow the picture they were on, not the place they
were at.

The picture edit between the two cuts is what they're traced through. It was
never worked out: a second `_pull_picture`, with its arguments the other way
round, replaced the first further down the file, every call raised, and the
import quietly matched on position instead."""
import ast
import collections
from pathlib import Path
from unittest.mock import patch

from apps.api.services import cut_changes
from apps.api.services.aaf_import import EditData
from apps.api.tests.test_delete_a_version import _seed
from apps.api.tests.test_share_links_trashed_content import client, db  # noqa: F401  (fixtures)

TRACKS = [{"name": "V1", "kind": "picture", "muted": False, "clips": 3},
          {"name": "VFX ID", "kind": "picture", "muted": False, "clips": 3},
          {"name": "MX 01", "kind": "sound", "muted": False, "clips": 3}]
CHOSEN = [{**TRACKS[0], "pull": True, "vfx": False, "music": False}, {**TRACKS[1], "pull": False, "vfx": True, "music": False},
          {**TRACKS[2], "pull": False, "vfx": False, "music": True}]


def _clip(name, a, b, src):
    return {"track": "V1", "in": a, "out": b, "clip": name, "tape": name, "file": "", "src": src, "src_fps": 24,
            "speed": 1.0, "effects": [], "comments": {}, "avail": None, "fade_in": 0, "fade_out": 0}


def _label(a, b):
    return {"track": "VFX ID", "text": "SHOT_010", "in": a, "out": b}


def _use(a, b):
    return {"track": "MX 01", "source": "Song", "in": a, "out": b}


#: The bar scene (400-700) goes; everything after it comes up by 300 frames.
OLD_PICTURE = [_clip("A", 0, 400, 1000), _clip("BAR", 400, 700, 5000), _clip("C", 700, 1300, 9000)]
NEW_PICTURE = [_clip("A", 0, 400, 1000), _clip("C", 400, 1000, 9000)]
OLD = EditData(sequence_name="Cut 1", fps=24, start_frame=0, tracks=TRACKS, picture=OLD_PICTURE,
               uses=[_use(0, 100), _use(500, 600), _use(900, 1000)], shots=[_label(0, 50), _label(500, 550), _label(900, 950)])
NEW = EditData(sequence_name="Cut 2", fps=24, start_frame=0, tracks=TRACKS, picture=NEW_PICTURE,
               uses=[_use(0, 100), _use(600, 700)], shots=[_label(0, 50), _label(600, 650)])


def test_the_picture_edit_is_worked_out():
    from apps.api.routers import editorial as ed

    # [new in, new out, the old frame at new in]
    assert ed.picture_edit(OLD_PICTURE, CHOSEN, NEW_PICTURE, CHOSEN) == [[0, 400, 0], [400, 1000, 700]]


def test_only_the_tracks_chosen_for_pulls_count():
    from apps.api.routers import editorial as ed

    label = {**_clip("LABEL", 0, 1300, 0), "track": "VFX ID"}
    other = {**_clip("OTHER", 0, 1300, 0), "track": "V9"}
    assert ed._pull_picture([*OLD_PICTURE, label, other], CHOSEN) == OLD_PICTURE
    assert ed.picture_edit([*OLD_PICTURE, label], CHOSEN, [*NEW_PICTURE, label], CHOSEN) == [[0, 400, 0], [400, 1000, 700]]


def test_no_picture_in_one_of_them_is_no_edit():
    from apps.api.routers import editorial as ed

    assert ed.picture_edit([], CHOSEN, NEW_PICTURE, CHOSEN) is None
    assert ed.picture_edit(OLD_PICTURE, CHOSEN, [], CHOSEN) is None


def test_position_alone_would_get_this_recut_wrong():
    """What the import did before: the case is only a test because of it."""
    old = [{"shot_id": "SHOT_010", "record_in": s["in"], "record_out": s["out"]} for s in OLD.shots]
    new = [{"shot_id": "SHOT_010", "record_in": s["in"], "record_out": s["out"]} for s in NEW.shots]
    by_place = cut_changes.pair_uses(old, new, "shot_id", sync=None, fps=24)
    by_picture = cut_changes.pair_uses(old, new, "shot_id", sync=[[0, 400, 0], [400, 1000, 700]], fps=24)
    assert by_place["SHOT_010@600"] == "SHOT_010@500"
    assert by_picture["SHOT_010@600"] == "SHOT_010@900"


def test_notes_and_hidden_labels_follow_their_picture_through_an_import(db):
    from apps.api.models.editorial import EditImport, MusicCue
    from apps.api.routers import editorial as ed

    w = _seed(db)
    with patch.object(ed.picture_sync, "queue"), patch.object(ed, "queue_picture_edit"), patch.object(ed.vfx_previews, "request"):
        ed.apply_import(db, w.A, OLD, w.v2.id, w.v2.id, w.editor, "one.aaf", None)
        imp = db.query(EditImport).filter(EditImport.asset_id == w.A.id).one()
        imp.tracks = [dict(t) for t in CHOSEN]
        db.flush()
        ed._rebuild(db, w.A, imp)
        notes = {0: "main title", 500: "bar scene", 900: "end credits"}
        for c in db.query(MusicCue).filter(MusicCue.asset_id == w.A.id).all():
            c.notes = notes[c.record_in]
        imp.hidden_shots = [900]
        db.commit()

        ed.apply_import(db, w.A, NEW, w.v2.id, w.v2.id, w.editor, "two.aaf", None)
    got = {c.record_in: c.notes for c in db.query(MusicCue).filter(MusicCue.asset_id == w.A.id).all()}
    assert got == {0: "main title", 600: "end credits"}
    db.refresh(imp)
    assert imp.hidden_shots == [600]


def test_nothing_in_the_api_is_defined_twice():
    """The second of two functions with one name silently replaces the first."""
    api = Path(__file__).resolve().parents[1]
    twice = {}
    for file in api.rglob("*.py"):
        names = collections.Counter(
            n.name for n in ast.parse(file.read_text(encoding="utf-8")).body
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)))
        again = [n for n, count in names.items() if count > 1]
        if again:
            twice[str(file.relative_to(api))] = again
    assert twice == {}
