"""The editorial pages on a feature-length cut (fork): quick, and never out
of date.

What's worked out from an AAF is kept between requests (services/cut_cache).
Here, against a real Postgres through the real app:
  * after every kind of change (tracks chosen, shots hidden here and
    everywhere, statuses, handles, music hidden, the comparison, a use paired
    by hand, a new AAF, a version deleted) each page answers exactly what it
    would with nothing kept;
  * opening a page again reads none of the cut's clips from the database, and
    finding the newest AAF never does;
  * large answers go out compressed, and read the same.
"""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event

from apps.api.tests.feature_film import film
from apps.api.tests.test_delete_a_version import _seed
from apps.api.tests.test_share_links_trashed_content import _auth, client, db  # noqa: F401  (fixtures)

LISTS = ("picture", "opticals", "uses", "shots")


@pytest.fixture
def w(db):
    from apps.api.models.editorial import EditImport, EditImportSnapshot
    from apps.api.services import cut_cache

    cut_cache.clear()
    w = _seed(db)
    then = datetime(2026, 1, 1, tzinfo=timezone.utc)
    w.snaps = []
    for n, version in ((3, w.v1), (2, w.v2)):
        snap = EditImportSnapshot(project_id=w.project.id, asset_id=w.A.id, version_id=version.id, imported_at=then,
                                  created_at=then + timedelta(days=5 - n), **film(n, cuts=260, uses=1200))
        db.add(snap); db.flush()
        w.snaps.append(snap)
    w.imp = EditImport(project_id=w.project.id, asset_id=w.A.id, **film(2, cuts=260, uses=1200))
    db.add(w.imp); db.flush()
    from apps.api.routers.editorial import _rebuild
    _rebuild(db, w.A, w.imp)
    db.commit()
    yield w
    cut_cache.clear()


def _pages(w):
    old = w.snaps[0].id
    return [f"/assets/{w.A.id}/vfx", f"/assets/{w.A.id}/cue-sheet", f"/edit-history/{old}/vfx", f"/edit-history/{old}/cues",
            f"/assets/{w.A.id}/cut-diff", f"/projects/{w.project.id}/edit-history",
            f"/projects/{w.project.id}/vfx-deliveries?cut={w.A.id}"]


def _all(client, w):
    out = {}
    for url in _pages(w):
        r = client.get(url, headers=_auth(w.editor))
        assert r.status_code in (200, 404), (url, r.status_code, r.text[:300])
        out[url] = (r.status_code, r.json())
    return out


def _fresh(client, w):
    from apps.api.services import cut_cache
    cut_cache.clear()
    return _all(client, w)


def _statements(db, run):
    seen = []

    def note(conn, cur, sql, params, context, many):
        seen.append(sql)

    conn = db.connection()
    event.listen(conn, "before_cursor_execute", note)
    try:
        run()
    finally:
        event.remove(conn, "before_cursor_execute", note)
    return seen


def test_every_change_shows_at_once(client, db, w):

    A, P, (older, newer) = w.A.id, w.project.id, w.snaps
    head = _auth(w.editor)
    before = _all(client, w)
    assert before == _all(client, w), "asking again gives the same answers"
    vfx = before[f"/assets/{A}/vfx"][1]
    assert len(vfx["shots"]) > 5 and vfx["changes"] and vfx["import"]["cut_points"] and vfx["import"]["opticals"]["rows"]
    music = before[f"/assets/{A}/cue-sheet"][1]
    assert music["cues"] and before[f"/assets/{A}/cut-diff"][1]["changes"]
    shot = vfx["shots"][0]
    cue = music["cues"][0]

    def new_aaf():
        f = film(5, cuts=250, uses=1100)
        for row in (w.imp, newer):
            for k, v in f.items():
                setattr(row, k, v)
        newer.imported_at = datetime(2026, 2, 2, tzinfo=timezone.utc)
        db.commit()

    steps = [
        ("a status", lambda: client.patch(f"/projects/{P}/vfx/{shot['shot_id']}", json={"status": "approved"}, headers=head), True),
        ("handles", lambda: client.patch(f"/projects/{P}/vfx/{shot['shot_id']}", json={"handles": 24}, headers=head), True),
        ("everyone's handles", lambda: client.put(f"/projects/{P}/vfx-settings", json={"handles": 16}, headers=head), True),
        ("hidden everywhere", lambda: client.patch(f"/projects/{P}/vfx/{shot['shot_id']}", json={"hidden": True}, headers=head), True),
        ("shown again", lambda: client.patch(f"/projects/{P}/vfx/{shot['shot_id']}", json={"hidden": False}, headers=head), True),
        ("hidden here", lambda: client.put(f"/assets/{A}/vfx-hidden", json={"record_in": shot["record_in"]}, headers=head), True),
        ("a cue's notes", lambda: client.patch(f"/assets/{A}/cues/{cue['id']}", json={"notes": "louder"}, headers=head), False),
        ("music hidden", lambda: client.put(f"/assets/{A}/music-hidden", json={"source_name": cue["source_name"]}, headers=head), True),
        ("the sync", lambda: client.put(f"/assets/{A}/frame-offset", json={"frames": 3}, headers=head), True),
        ("tracks", lambda: client.put(f"/assets/{A}/edit-import/tracks", headers=head,
                                      json={"music": ["MX 01"], "vfx": ["VFX ID"], "pull": ["V1"]}), True),
        ("paired by hand", lambda: client.put(f"/edit-history/{newer.id}/pair", headers=head,
                                              json={"use": f"{shot['shot_id']}@{shot['record_in']}", "match": "new"}), None),
        ("no comparison", lambda: client.put(f"/edit-history/{newer.id}/compare", json={"to": "none"}, headers=head), True),
        ("compared again", lambda: client.put(f"/edit-history/{newer.id}/compare", json={"to": None}, headers=head), True),
        ("another AAF", new_aaf, True),
        ("a version deleted", lambda: client.delete(f"/assets/{A}/versions/{w.v2.id}", headers=_auth(w.owner)), True),
    ]
    last = before
    for name, change, differs in steps:
        r = change()
        if r is not None:
            assert r.status_code < 300, (name, r.status_code, r.text[:300])
        now = _all(client, w)
        assert now == _fresh(client, w), f"after {name}, a page still showed what it had kept"
        if differs:
            assert now != last, f"{name} changed nothing: the test isn't testing it"
        last = now


def test_a_page_opened_again_reads_none_of_the_clips(client, db, w):
    _all(client, w)
    for url in _pages(w):
        db.expire_all()
        sql = _statements(db, lambda: client.get(url, headers=_auth(w.editor)))
        big = [s for s in sql if any(f"edit_import{t}.{c}" in s for t in ("s", "_snapshots") for c in LISTS)
               and "jsonb_array_length" not in s]
        assert not big, f"{url} read the clips again: {big[0][:300]}"
        assert len(sql) < 60, f"{url} took {len(sql)} queries"


def test_finding_the_newest_aaf_reads_no_clips(client, db, w):
    from apps.api.routers import editorial

    db.expire_all()
    found = []
    sql = _statements(db, lambda: found.append(editorial._latest_snapshot(db, w.A.id)))
    assert found[0].id == w.snaps[1].id
    assert not any(f"edit_import_snapshots.{c}" in s for s in sql for c in LISTS)
    assert found[0].picture and found[0].opticals  # there when looked at


def test_the_lists_are_as_worked_out_one_by_one(client, db, w):
    from apps.api.routers import editorial as ed

    imp = client.get(f"/assets/{w.A.id}/vfx", headers=_auth(w.editor)).json()["import"]
    pic, tracks = w.imp.picture, w.imp.tracks
    assert imp["cut_points"] == ed.picture_cuts(pic, tracks, graphics=True)
    assert imp["cut_clips"] == ed.picture_cut_names(pic, tracks, graphics=True)
    assert imp["cut_src"] == ed.picture_cut_sources(pic, tracks, graphics=True)
    assert imp["shot_count"] == len(w.imp.shots) and imp["picture_clips"] == len(pic)


def test_nothing_unsaved_is_kept(db, w):
    from apps.api.routers import editorial as ed

    had = ed._picture_lists(w.imp)["picture_clips"]
    w.imp.picture = w.imp.picture[:10]
    assert ed._picture_lists(w.imp)["picture_clips"] == 10
    db.rollback()
    assert ed._picture_lists(w.imp)["picture_clips"] == had


def test_large_answers_are_compressed(client, w):
    url = f"/assets/{w.A.id}/vfx"
    small = client.get(url, headers={**_auth(w.editor), "accept-encoding": "gzip"})
    plain = client.get(url, headers={**_auth(w.editor), "accept-encoding": "identity"})
    assert small.headers["content-encoding"] == "gzip" and "content-encoding" not in plain.headers
    assert int(small.headers["content-length"]) < int(plain.headers["content-length"]) / 3
    assert small.json() == plain.json()


def test_the_measuring_script_runs(db, w, capsys):
    from apps.api.scripts import bench_editorial

    bench_editorial.main(bind=db.connection())
    said = capsys.readouterr().out
    assert "Cut list + VFX" in said and "KB by part" in said
    broken = [line for line in said.splitlines() if " -  " in line]
    assert not broken, broken
    assert "FLM_" not in said and "FILM" not in said, "nothing from the film is printed"
    print(said)
