"""Watch folder: which files are taken, when, and what they are called."""
import os
import time
from unittest.mock import MagicMock, patch

from apps.api.tasks import watch_folder as wf


def test_versions_share_a_name():
    assert wf.version_base("LP_WIP_v05.mov") == "lp_wip"
    assert wf.version_base("LP_WIP_v06.mov") == "lp_wip"
    assert wf.version_base("LP WIP v12.mp4") == "lp wip"
    assert wf.version_base("Trailer-ver3.mov") == "trailer"
    assert wf.version_base("Trailer.mov") == "trailer"
    assert wf.version_base("Spot 30.mov") == "spot 30"  # a number alone is not a version


def test_finds_drops_by_project_and_folder(tmp_path):
    (tmp_path / "FDD" / "WIPs" / "Done").mkdir(parents=True)
    (tmp_path / "FDD" / "WIPs" / "cut_v2.mov").write_bytes(b"x")
    (tmp_path / "FDD" / "WIPs" / "Done" / "cut_v1.mov").write_bytes(b"x")
    (tmp_path / "FDD" / ".DS_Store").write_bytes(b"x")
    (tmp_path / "FDD" / "poster.png").write_bytes(b"x")
    (tmp_path / "loose.mov").write_bytes(b"x")
    drops = wf.find_drops(tmp_path)
    assert sorted((d.project, tuple(d.folders), d.name) for d in drops) == [
        ("FDD", (), "poster.png"),
        ("FDD", ("WIPs",), "cut_v2.mov"),
    ]


def test_a_file_must_hold_still_before_it_is_taken(tmp_path):
    f = tmp_path / "a.mov"
    f.write_bytes(b"1234")
    old = time.time() - 120
    os.utime(f, (old, old))
    s = wf.Settler(30)
    now = time.time()
    assert not s.settled(f, now)          # first sighting
    assert not s.settled(f, now + 10)     # not long enough
    assert s.settled(f, now + 31)
    f.write_bytes(b"123456")              # still being written
    assert not s.settled(f, now + 40)


def test_mime_guess_covers_editors_formats():
    assert wf.guess_mime("a.mov") == "video/quicktime"
    assert wf.guess_mime("a.wav") == "audio/wav"
    assert wf.guess_mime("a.mxf") == "application/mxf"  # refused later, with a note


def test_taken_files_go_to_done_and_refused_to_failed(tmp_path):
    (tmp_path / "FDD").mkdir()
    good = tmp_path / "FDD" / "cut.mov"
    bad = tmp_path / "FDD" / "cut.mxf"
    for f in (good, bad):
        f.write_bytes(b"x")
    settler = MagicMock()
    settler.settled.return_value = True

    def fake_ingest(db, drop):
        if drop.name.endswith(".mxf"):
            raise wf.Refused("FreeFrame doesn't take this kind of file (.mxf).")
        return "cut.mov", 3

    with patch.object(wf, "ingest", side_effect=fake_ingest):
        assert wf.run_once(tmp_path, settler, MagicMock) == 1
    assert (tmp_path / "FDD" / "Done" / "cut.mov").exists()
    assert (tmp_path / "FDD" / "Failed" / "cut.mxf").exists()
    assert "mxf" in (tmp_path / "FDD" / "Failed" / "cut.mxf.txt").read_text()
    assert not good.exists() and not bad.exists()


def test_an_unexpected_error_leaves_the_file_for_next_time(tmp_path):
    (tmp_path / "FDD").mkdir()
    f = tmp_path / "FDD" / "cut.mov"
    f.write_bytes(b"x")
    settler = MagicMock()
    settler.settled.return_value = True
    with patch.object(wf, "ingest", side_effect=RuntimeError("db down")):
        assert wf.run_once(tmp_path, settler, MagicMock) == 0
    assert f.exists()
