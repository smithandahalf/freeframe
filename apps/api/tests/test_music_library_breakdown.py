"""My music library and script breakdowns (fork)."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.models.editorial import MusicSource
from apps.api.models.script_breakdown import ScriptBreakdown
from apps.api.routers import music_library, script_breakdown


def _m(source, title="", **kw):
    return MusicSource(project_id=uuid.uuid4(), source_name=source, title=title, composer=kw.get("composer", ""),
                       publisher=kw.get("publisher", ""), pro=kw.get("pro", ""), license_status=kw.get("license_status", ""),
                       notes="")


def test_music_matches_by_source_name_then_title():
    lib = [_m("01 Night Drive.wav", "Night Drive", composer="A. Writer"), _m("Lullaby", "Lullaby", composer="B")]
    assert music_library.match(lib, _m("01  night drive.WAV")).composer == "A. Writer"
    assert music_library.match(lib, _m("NightDrive_v2.aif", "night drive")).composer == "A. Writer"
    assert music_library.match(lib, _m("lullaby")).composer == "B"
    assert music_library.match(lib, _m("Something else", "Other")) is None


def test_filling_from_the_library_leaves_typed_details(client, mock_db, auth_headers, monkeypatch):
    ws = SimpleNamespace(id=uuid.uuid4())
    lib = [_m("Night Drive", "Night Drive", composer="A. Writer", publisher="Pub Co", pro="ASCAP")]
    mine = _m("Night Drive", "Night Drive", composer="Typed Here")
    asset = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    monkeypatch.setattr(music_library, "get_workspace", lambda db, u, create=True: ws)
    monkeypatch.setattr("apps.api.routers.editorial._asset", lambda db, aid, u, editor=False: asset)
    mock_db.all.side_effect = [lib, [mine]]
    r = client.post(f"/assets/{asset.id}/cue-sheet/fill-from-library", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert mine.composer == "Typed Here" and mine.publisher == "Pub Co" and mine.pro == "ASCAP"
    assert r.json() == {"filled": 2, "music": 1}


def test_a_breakdown_carries_into_the_cut_continuity():
    sid = str(uuid.uuid4())
    doc = ScriptBreakdown(project_id=uuid.uuid4(), script_id=sid,
                          edits={"0|12|INT. DINER - NIGHT": {"summary": "Maya waits.", "story_day": "D3", "notes": "rain"}})
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = doc
    rows = [{"key": "0|12|INT. DINER - NIGHT", "script_index": 0, "summary": ""},
            {"key": "0|13|EXT. PIER - DAY", "script_index": 0, "summary": ""}]
    out = script_breakdown.carry_into(db, doc.project_id, [{"id": sid}], rows, {"0|12|INT. DINER - NIGHT": {"notes": "cut's own"}})
    assert rows[0]["summary"] == "Maya waits." and rows[1]["summary"] == ""
    # The story day shows live from the scene list; it isn't copied in.
    assert out["0|12|INT. DINER - NIGHT"] == {"notes": "cut's own"}


def test_a_link_suggestion_is_a_version_not_live(client, mock_db, auth_headers, monkeypatch):
    from apps.api.models.titles import TitleListVersion
    from apps.api.routers import tracker_links

    link = SimpleNamespace(project_id=uuid.uuid4(), include_titles=True, allow_design=True)
    me = SimpleNamespace(name="Dana")
    monkeypatch.setattr(tracker_links, "_viewer", lambda db, t, s: (link, me))
    monkeypatch.setattr(tracker_links.titles, "_check_doc", lambda d: d)
    r = client.post("/tl/tok/titles/suggest", json={"doc": {"sections": [], "looks": [], "crawl": {"seconds": 60}}, "note": "warmer"})
    assert r.status_code == 201, r.text
    v = next(c.args[0] for c in mock_db.add.call_args_list if isinstance(c.args[0], TitleListVersion))
    assert v.label == "Suggested by Dana: warmer" and v.project_id == link.project_id
    link.allow_design = False
    assert client.post("/tl/tok/titles/suggest", json={"doc": {}}).status_code == 403


def test_a_scene_thumbnail_is_a_time(client, mock_db, auth_headers, monkeypatch):
    from apps.api.models.continuity import ContinuityDoc
    from apps.api.routers import continuity

    asset = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, rows=[], edits={"k": {"notes": "rain"}})
    monkeypatch.setattr(continuity, "_asset", lambda db, aid, u, editor=False: asset)
    mock_db.first.return_value = doc
    r = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers, json={"key": "k", "thumb_t": "83.456"})
    assert r.status_code == 200, r.text
    assert doc.edits["k"] == {"notes": "rain", "thumb_t": "83.46"}
    bad = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers, json={"key": "k", "thumb_t": "soon"})
    assert bad.status_code == 422


def test_a_temp_uploaded_to_a_project_is_kept_with_its_music_in_the_library(monkeypatch):
    from types import SimpleNamespace
    import uuid as _uuid
    from unittest.mock import MagicMock

    from apps.api.models.editorial import MusicSource
    from apps.api.routers import music_library as ml

    ws = SimpleNamespace(id=_uuid.uuid4())
    monkeypatch.setattr(ml, "_library", lambda db, user, create=True: ws)
    lib = MusicSource(project_id=ws.id, source_name="Song.wav", title="Song", files={})
    db = MagicMock()
    db.query.return_value.filter.return_value.all.return_value = [lib]
    src = MusicSource(project_id=_uuid.uuid4(), source_name="Song.wav", title="Song",
                      files={"temp": {"slot": "temp", "name": "song_temp.wav", "key": "music-files/p/1/song_temp.wav"}})
    ml.keep_in_library(db, SimpleNamespace(id=1), src)
    assert lib.files["temp"]["key"] == "music-files/p/1/song_temp.wav"
    # A newer temp replaces it there, the old one kept in the history.
    src.files = {"temp": {"slot": "temp", "name": "song_temp2.wav", "key": "music-files/p/2/song_temp2.wav"}}
    ml.keep_in_library(db, SimpleNamespace(id=1), src)
    assert lib.files["temp"]["name"] == "song_temp2.wav" and lib.files["history"][0]["name"] == "song_temp.wav"


def test_filling_from_the_library_brings_its_files_where_the_project_has_none():
    import uuid as _uuid

    from apps.api.models.editorial import MusicSource
    from apps.api.routers import music_library as ml

    lib = MusicSource(project_id=_uuid.uuid4(), source_name="Song.wav", title="Song",
                      files={"temp": {"name": "t.wav", "key": "k1"}, "master": {"name": "m.wav", "key": "k2"}})
    src = MusicSource(project_id=_uuid.uuid4(), source_name="Song.wav", title="Song",
                      files={"temp": {"name": "mine.wav", "key": "k0"}})
    assert ml._copy_files(src, lib) == 1
    assert src.files["temp"]["key"] == "k0" and src.files["master"]["key"] == "k2"


def test_music_key_matches_files_to_the_aafs_names():
    from apps.api.routers.music_library import music_key

    assert music_key("Love is in the air 05_04_49_04.wav") == music_key("Love is in the air.wav")
    assert music_key("Randy Newman - The Sunglasses") == music_key("Randy Newman - The Sunglasses.mp3")
    assert music_key("10 - Jerskin Fendrix - Paris _ Poor Things (OST)") == music_key("10 - Jerskin Fendrix - Paris | Poor Things (OST).m4a")
    assert music_key("DDD theme try1.wav") != music_key("DDD theme warm.wav")


def test_library_file_is_kept_with_its_history(monkeypatch):
    import uuid as _uuid
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from apps.api.models.editorial import MusicSource
    from apps.api.routers import music_library as ml

    ws = SimpleNamespace(id=_uuid.uuid4())
    m = MusicSource(id=_uuid.uuid4(), project_id=ws.id, source_name="Theme.wav", title="Theme", composer="", publisher="",
                    pro="", license_status="", notes="",
                    files={"temp": {"slot": "temp", "name": "old.wav", "key": f"music-files/{ws.id}/a/old.wav"}})
    monkeypatch.setattr(ml, "_library", lambda *a, **k: ws)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = m
    user = SimpleNamespace(id=_uuid.uuid4(), name="Mike", email="m@x")
    out = ml.set_library_file(m.id, ml.LibraryFileSet(slot="temp", key=f"music-files/{ws.id}/b/new.wav", name="new.wav"),
                              db=db, current_user=user)
    assert m.files["temp"]["name"] == "new.wav"
    assert m.files["history"][0]["name"] == "old.wav"
    assert out["files"]
    import pytest
    from fastapi import HTTPException

    with pytest.raises(HTTPException):
        ml.set_library_file(m.id, ml.LibraryFileSet(slot="temp", key="music-files/other/x.wav"), db=db, current_user=user)
