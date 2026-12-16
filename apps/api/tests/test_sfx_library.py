"""The sound effects library (fork): reading files, links, search words."""
import struct
import time
from unittest.mock import MagicMock

from apps.api.routers.sfx import tsquery
from apps.api.services import sfx_library as s


def _wav(path, desc=b"", ixml=b"", seconds=0.1):
    sr, ch, bits = 48000, 2, 24
    data = b"\0" * int(sr * ch * 3 * seconds)
    fmt = struct.pack("<HHIIHH", 1, ch, sr, sr * ch * 3, ch * 3, bits)
    chunks = b"fmt " + struct.pack("<I", len(fmt)) + fmt
    if desc:
        b = desc.ljust(602, b"\0")
        chunks += b"bext" + struct.pack("<I", len(b)) + b
    if ixml:
        if len(ixml) % 2:
            ixml += b" "
        chunks += b"iXML" + struct.pack("<I", len(ixml)) + ixml
    chunks += b"data" + struct.pack("<I", len(data)) + data
    path.write_bytes(b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WAVE" + chunks)


def test_a_ucs_name_and_a_bwf_description(tmp_path):
    lib = tmp_path / "Boom Library" / "Doors"
    lib.mkdir(parents=True)
    f = lib / "DOORWood_Creak Slow_BOOM_Doors.wav"
    _wav(f, desc=b"Old wooden door creaks open slowly", seconds=0.5)
    info = s.describe(str(f), "Boom Library/Doors/DOORWood_Creak Slow_BOOM_Doors.wav")
    assert info["library"] == "Boom Library" and info["folder"] == "Doors"
    assert (info["category"], info["subcategory"]) == ("DOOR", "Wood")
    assert info["description"] == "Creak Slow. Old wooden door creaks open slowly"
    assert info["sample_rate"] == 48000 and info["channels"] == 2 and info["bits"] == 24
    assert abs(info["duration"] - 0.5) < 0.001


def test_ixml_wins(tmp_path):
    f = tmp_path / "Slam.wav"
    _wav(f, desc=b"bext words", ixml=b"<BWFXML><USER><DESCRIPTION>Heavy metal door slam</DESCRIPTION>"
                                    b"<CATEGORY>DOORS</CATEGORY><KEYWORDS>bang impact</KEYWORDS></USER></BWFXML>")
    info = s.describe(str(f), "Slam.wav")
    assert info["description"] == "Heavy metal door slam" and info["category"] == "DOORS"
    assert "bang impact" in info["keywords"] and info["library"] == ""


def test_not_every_underscore_name_is_ucs():
    assert s.ucs("my_file_name") == {} and s.ucs("Slam") == {}
    assert s.ucs("AMBForst_Birds Dawn_JD_Spring")["subcategory"] == "Forst"


def test_walking_skips_sidecars_and_synology_folders(tmp_path):
    (tmp_path / "@eaDir").mkdir()
    _wav(tmp_path / "@eaDir" / "x.wav")
    _wav(tmp_path / "._a.wav")
    _wav(tmp_path / "a.wav")
    (tmp_path / "notes.txt").write_text("x")
    assert [rel for _f, rel, _st in s.walk(str(tmp_path))] == ["a.wav"]


def test_paths_stay_inside_the_library(tmp_path):
    _wav(tmp_path / "a.wav")
    assert s.safe_path(str(tmp_path), "a.wav")
    assert s.safe_path(str(tmp_path), "../etc/passwd") is None


def test_links_run_out_and_cant_be_moved_to_another_file():
    exp = int(time.time()) + 60
    sig = s.sign("file-1", exp)
    assert s.check("file-1", exp, sig)
    assert not s.check("file-2", exp, sig)
    assert not s.check("file-1", exp + 1, sig)
    old = int(time.time()) - 1
    assert not s.check("file-1", old, s.sign("file-1", old))


def test_search_words_are_prefixes_and_safe():
    assert tsquery("Door creak  wood") == "door:* & creak:* & wood:*"
    assert tsquery("it's & | !") == "it:* & s:*"
    assert tsquery("   ") is None


def test_folders_that_cant_be_opened_are_reported(tmp_path):
    import os

    (tmp_path / "Open").mkdir()
    _wav(tmp_path / "Open" / "a.wav")
    shut = tmp_path / "Locked"
    shut.mkdir()
    _wav(shut / "b.wav")
    os.chmod(shut, 0)
    try:
        seen = []
        files = [rel for _f, rel, _st in s.walk(str(tmp_path), onerror=lambda e: seen.append(e.filename))]
        if os.geteuid() != 0:  # root reads anything
            assert files == ["Open/a.wav"] and seen and seen[0].endswith("Locked")
    finally:
        os.chmod(shut, 0o755)


def test_a_stopped_scan_keeps_what_it_read_and_forgets_nothing(tmp_path, monkeypatch):
    from apps.api.tasks import sfx_tasks

    (tmp_path / "Lib").mkdir()
    for i in range(5):
        _wav(tmp_path / "Lib" / f"s{i}.wav")
    monkeypatch.setattr(sfx_tasks, "CHUNK", 2)
    db = MagicMock()
    db.query.return_value.all.return_value = [("Lib/old.wav", 1, 1.0, "id-old")]
    seen = []
    calls = iter([False, False, True])  # after listing, first chunk, second chunk
    out = sfx_tasks.run_scan(db, str(tmp_path), progress=lambda **kw: seen.append(kw), stop=lambda: next(calls, True))
    assert seen[-1]["state"] == "stopped"
    assert out["done"] == 2 and out["removed"] == 0
    db.query.return_value.filter.return_value.delete.assert_not_called()


def test_stop_works_while_the_files_are_still_being_listed(tmp_path, monkeypatch):
    from apps.api.tasks import sfx_tasks

    (tmp_path / "Lib").mkdir()
    for i in range(5):
        _wav(tmp_path / "Lib" / f"s{i}.wav")
    monkeypatch.setattr(sfx_tasks, "LIST_EVERY", 2)
    db = MagicMock()
    db.query.return_value.all.return_value = []
    seen = []
    out = sfx_tasks.run_scan(db, str(tmp_path), progress=lambda **kw: seen.append(kw), stop=lambda: True)
    assert seen[-1]["state"] == "stopped" and out["listed"] == 2
    assert not any(kw.get("state") == "running" for kw in seen)
    db.add.assert_not_called()


class _R:
    """Just enough Redis for the scan's keys."""

    def __init__(self, keys=None, status='{"state": "queued"}'):
        self.keys = dict(keys or {})
        self.status = status

    def get(self, k):
        from apps.api.tasks import sfx_tasks

        return self.status if k == sfx_tasks.STATUS_KEY else self.keys.get(k)

    def set(self, k, v, ex=None, nx=False):
        from apps.api.tasks import sfx_tasks

        if k == sfx_tasks.STATUS_KEY:
            self.status = v
            return True
        if nx and k in self.keys:
            return False
        self.keys[k] = v
        return True

    def exists(self, k):
        return int(k in self.keys)

    def delete(self, k):
        self.keys.pop(k, None)

    def ttl(self, k):
        return 100 if k in self.keys else -2

    def expire(self, k, t):
        pass


def test_a_scan_stopped_while_queued_never_runs(monkeypatch, tmp_path):
    from apps.api.tasks import sfx_tasks
    from apps.api.config import settings

    r = _R(status='{"state": "stopping"}')  # Stop cleared the queued token
    monkeypatch.setattr(sfx_tasks, "_redis", lambda: r)
    monkeypatch.setattr(settings, "sfx_library_path", str(tmp_path), raising=False)
    ran = []
    monkeypatch.setattr(sfx_tasks, "run_scan", lambda *a, **k: ran.append(1) or {})
    assert sfx_tasks.scan_sfx_library("old-token") == {}
    assert not ran
    assert '"stopped"' in r.status
    assert sfx_tasks.LOCK_KEY not in r.keys


def test_the_wanted_scan_runs_and_the_daily_one_always_does(monkeypatch, tmp_path):
    from apps.api.tasks import sfx_tasks
    from apps.api.config import settings

    r = _R(keys={sfx_tasks.QUEUED_KEY: "tok"})
    monkeypatch.setattr(sfx_tasks, "_redis", lambda: r)
    monkeypatch.setattr(settings, "sfx_library_path", str(tmp_path), raising=False)
    ran = []
    monkeypatch.setattr(sfx_tasks, "run_scan", lambda *a, **k: ran.append(1) or {})
    monkeypatch.setattr("apps.api.database.SessionLocal", lambda: MagicMock(), raising=False)
    sfx_tasks.scan_sfx_library("tok")
    assert ran == [1] and sfx_tasks.QUEUED_KEY not in r.keys
    sfx_tasks.scan_sfx_library()
    assert ran == [1, 1]


def test_stop_with_nothing_reading_says_stopped_now(client, auth_headers, monkeypatch):
    from apps.api.tasks import sfx_tasks
    from apps.api.routers.users import require_admin
    from apps.api.main import app

    r = _R(keys={sfx_tasks.QUEUED_KEY: "tok"}, status='{"state": "queued"}')
    monkeypatch.setattr(sfx_tasks, "_redis", lambda: r)
    app.dependency_overrides[require_admin] = lambda: object()
    try:
        resp = client.post("/sfx/scan/stop", headers=auth_headers)
    finally:
        app.dependency_overrides.pop(require_admin, None)
    assert resp.status_code == 200 and resp.json()["stopped"] is True
    assert '"stopped"' in r.status and sfx_tasks.QUEUED_KEY not in r.keys


def test_a_dead_scans_lock_is_cleared(monkeypatch):
    from apps.api.tasks import sfx_tasks

    class R:
        def __init__(self):
            self.keys = {sfx_tasks.LOCK_KEY: 6 * 3600}
            self.status = '{"state": "running", "done": 3000}'

        def ttl(self, k):
            return self.keys.get(k, -2)

        def delete(self, k):
            self.keys.pop(k, None)

        def get(self, k):
            return self.status if k == sfx_tasks.STATUS_KEY else None

        def set(self, k, v, ex=None):
            if k == sfx_tasks.STATUS_KEY:
                self.status = v

    r = R()
    monkeypatch.setattr(sfx_tasks, "_redis", lambda: r)
    assert sfx_tasks.clear_dead_scan() is True
    assert sfx_tasks.LOCK_KEY not in r.keys
    assert '"stopped"' in r.status


def test_more_like_this_uses_the_sounds_own_words():
    from types import SimpleNamespace

    from apps.api.routers.sfx import like_query

    f = SimpleNamespace(name="DOOR WOOD CREAK OPEN 01", category="DOORS", subcategory="", description="Old wooden door",
                        keywords="hinge, squeak")
    q = like_query(f)
    assert q.startswith("door:* | wood:* | creak:* | open:*")
    assert "01" not in q and "hinge:*" in q


def test_a_makers_prefix_is_not_a_category():
    assert s.ucs("HK_G36_Shot Close_01") == {}
    assert s.ucs("FN_P90_Burst") == {} and s.ucs("AMB_City_Night") == {}
    assert s.ucs("UIBeep_Short_ABC_Lib")["category"] == "UI"


def test_describe_can_be_tried_on_a_few_or_the_picked(client, auth_headers, monkeypatch):
    from unittest.mock import patch

    from apps.api.main import app
    from apps.api.routers.users import require_admin
    from apps.api.services import ai
    from apps.api.tasks import sfx_tasks

    monkeypatch.setattr(ai, "enabled", lambda: True)
    monkeypatch.setattr(sfx_tasks, "set_describe", lambda **kw: None)
    app.dependency_overrides[require_admin] = lambda: object()
    try:
        with patch.object(sfx_tasks.describe_sounds, "apply_async") as run:
            assert client.post("/sfx/describe", headers=auth_headers, json={"limit": 50}).status_code == 202
            assert run.call_args.kwargs["kwargs"] == {"ids": None, "limit": 50, "everything": False}
            ids = ["6b2f1f1e-0000-4000-8000-000000000001"]
            client.post("/sfx/describe", headers=auth_headers, json={"ids": ids})
            assert run.call_args.kwargs["kwargs"] == {"ids": ids, "limit": None, "everything": False}
            client.post("/sfx/describe", headers=auth_headers)  # every untagged one, as before
            assert run.call_args.kwargs["kwargs"] == {"ids": None, "limit": None, "everything": False}
            # The whole library (fork).
            client.post("/sfx/describe", headers=auth_headers, json={"everything": True})
            assert run.call_args.kwargs["kwargs"] == {"ids": None, "limit": None, "everything": True}
    finally:
        app.dependency_overrides.pop(require_admin, None)


def test_a_category_can_be_taken_off(client, auth_headers, mock_db, monkeypatch):
    import uuid as _uuid

    from apps.api.main import app
    from apps.api.routers.users import require_admin
    from apps.api.tasks import sfx_tasks

    added = []

    class R:
        def sadd(self, k, v):
            added.append((k, v))

    monkeypatch.setattr(sfx_tasks, "_redis", lambda: R())
    mock_db.all.return_value = [(_uuid.uuid4(),), (_uuid.uuid4(),)]
    app.dependency_overrides[require_admin] = lambda: object()
    try:
        r = client.post("/sfx/categories/remove", headers=auth_headers, json={"name": "HK"})
    finally:
        app.dependency_overrides.pop(require_admin, None)
    assert r.status_code == 200 and r.json()["removed"] == 2
    assert added == [(sfx_tasks.HIDDEN_KEY, "HK")]
