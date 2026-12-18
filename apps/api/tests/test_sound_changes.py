"""Change lists for sound (fork)."""
import io
import zipfile

from apps.api.services import cut_diff as cd
from apps.api.services import sound_changes as sc


def test_reel_of_takes_the_last_break_before_it():
    reels = [{"reel": 1, "frame": 0}, {"reel": 2, "frame": 1000}, {"reel": 3, "frame": 2000}]
    assert [sc.reel_of(f, reels) for f in (0, 999, 1000, 2500)] == [1, 1, 2, 3]
    assert sc.reel_of(500, []) == 1


def test_package_has_lists_and_edls_per_reel_with_a_running_shift():
    tracks = [{"name": "V1", "kind": "picture"}]
    old = [{"in": 0, "out": 100, "clip": "A", "tape": "A", "src": 1000, "track": "V1", "effects": []},
           {"in": 100, "out": 200, "clip": "B", "tape": "B", "src": 5000, "track": "V1", "effects": []}]
    new = [old[0], {"in": 100, "out": 150, "clip": "New", "tape": "New", "src": 1, "track": "V1", "effects": []},
           dict(old[1], **{"in": 150, "out": 250})]
    diff = cd.compare_cuts(old, tracks, new, tracks)
    z = zipfile.ZipFile(io.BytesIO(sc.package(name="Cut", diff=diff, old_pic=old, old_tracks=tracks, new_pic=new,
                                              new_tracks=tracks, fps_old=24, fps_new=24, reels_old=[], reels_new=[])))
    assert sorted(z.namelist()) == ["Cut change list.csv", "Reel 1 change list.csv", "Reel 1 new.edl", "Reel 1 old.edl"]
    text = z.read("Cut change list.csv").decode("utf-8-sig")
    assert "Insert" in text and ",50," in text
    assert "001  A" in z.read("Reel 1 new.edl").decode()
