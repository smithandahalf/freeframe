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
    calls = iter([False, True])
    out = sfx_tasks.run_scan(db, str(tmp_path), progress=lambda **kw: seen.append(kw), stop=lambda: next(calls, True))
    assert seen[-1]["state"] == "stopped"
    assert out["done"] == 2 and out["removed"] == 0
    db.query.return_value.filter.return_value.delete.assert_not_called()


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
