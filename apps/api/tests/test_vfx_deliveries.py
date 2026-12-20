"""VFX deliveries (fork): naming, checks and approving a version."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.models.editorial import VfxShotInfo, VfxVersion
from apps.api.routers import vfx_deliveries
from apps.api.services import vfx_deliveries as vd
from apps.api.services.tracker_log import Who

KNOWN = ["DDD_023_010", "DDD_023_010A", "DDD_001_010"]


def test_a_name_gives_its_shot_and_version():
    assert vd.parse_name("DDD_023_010_comp_v003.mov", KNOWN) == ("DDD_023_010", 3)
    assert vd.parse_name("DDD_023_010A_v2.mp4", KNOWN) == ("DDD_023_010A", 2)
    assert vd.parse_name("ddd-001-010-v012_ProRes.mov", KNOWN) == ("DDD_001_010", 12)
    assert vd.parse_name("XYZ_100_200_v1.mov", KNOWN) == ("XYZ_100_200", 1)
    assert vd.parse_name("random.mov", KNOWN) == ("", None)


def test_checks_length_fps_and_version_order():
    good = vd.checks(frames=66, fps=24, cut_frames=50, handles=8, cut_fps=24, version=3, earlier=[1, 2])
    assert all(c["ok"] for c in good)
    bad = vd.checks(frames=50, fps=25, cut_frames=50, handles=8, cut_fps=24, version=5, earlier=[1, 2])
    texts = " ".join(c["text"] for c in bad if c["ok"] is False)
    assert "no handles" in texts and "25 fps" in texts and "v003, v004 missing" in texts
    short = vd.checks(frames=60, fps=24, cut_frames=50, handles=8, cut_fps=24, version=1, earlier=[])
    assert short[0]["ok"] is False and "6 short" in short[0]["text"]
    dup = vd.checks(frames=None, fps=None, cut_frames=None, handles=8, cut_fps=None, version=2, earlier=[2])
    assert any("already a v002" in c["text"] for c in dup)
    assert any("No version" in c["text"] for c in
               vd.checks(frames=None, fps=None, cut_frames=10, handles=8, cut_fps=24, version=None, earlier=[]))


def test_tracker_follows_the_best_approved_version():
    dec = vd.tracker_decision
    # Approving sets it, remembering what it was.
    s, ex, manual = dec(["approved"], "In progress", {})
    assert (s, manual) == ("Approved", False) and ex == {"_delivery": {"pre": "In progress", "set": "Approved"}}
    # A newer version in review doesn't move it; Final beats Approved.
    assert dec(["approved", "review"], "Approved", ex)[0] is None
    s2, ex2, _ = dec(["approved", "final"], "Approved", ex)
    assert s2 == "Final" and ex2["_delivery"]["pre"] == "In progress"
    # Revoked with another still approved: that one's status.
    assert dec(["notes", "approved"], "Final", ex2)[0] == "Approved"
    # Revoked with none approved: back to what it was before deliveries.
    s3, ex3, _ = dec(["notes"], "Final", ex2)
    assert s3 == "In progress" and ex3 == {}
    # Set by hand since: never overwritten, and said so.
    assert dec(["final"], "On hold", ex2) == (None, ex2, True)
    # Never set by deliveries, nothing approved: left alone.
    assert dec(["review", "notes"], "In progress", {}) == (None, {}, False)
    # Custom columns in extra are kept.
    assert dec(["approved"], "", {"vendor_ref": "X1"})[1]["vendor_ref"] == "X1"


def _db_for(versions, info):
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = info
    db.query.return_value.filter.return_value.all.side_effect = lambda: [
        (v.status,) for v in versions if v.shot_id == info.shot_id]
    return db


def test_approving_then_revoking_puts_the_tracker_back():
    pid = uuid.uuid4()
    d = VfxVersion(project_id=pid, media_asset_id=uuid.uuid4(), shot_id="DDD_023_010", version=3, status="review", note="")
    info = VfxShotInfo(project_id=pid, shot_id="DDD_023_010", status="In progress", extra={})
    db = _db_for([d], info)
    who = Who.member(SimpleNamespace(id=uuid.uuid4(), name="Mike", email="m@x"))
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(status="final"), who)
    assert d.status == "final" and info.status == "Final"
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(status="notes", note="Grain"), who)
    assert d.status == "notes" and d.note == "Grain" and info.status == "In progress"


def test_moving_an_approved_version_to_another_shot_recounts_the_first():
    pid = uuid.uuid4()
    d = VfxVersion(project_id=pid, media_asset_id=uuid.uuid4(), shot_id="A", version=1, status="approved", note="")
    info = VfxShotInfo(project_id=pid, shot_id="A", status="Approved", extra={"_delivery": {"pre": "", "set": "Approved"}})
    db = _db_for([d], info)
    who = Who.member(SimpleNamespace(id=uuid.uuid4(), name="Mike", email="m@x"))
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(shot_id="B"), who)
    # Shot A no longer has an approved version: back to what it was.
    assert info.status == "" and info.extra == {}


def test_deliveries_route_is_there(client, auth_headers, monkeypatch):
    pid = uuid.uuid4()
    monkeypatch.setattr(vfx_deliveries, "require_project_role", lambda *a, **k: None)
    r = client.patch(f"/projects/{pid}/vfx-deliveries/{uuid.uuid4()}", json={"status": "bogus"}, headers=auth_headers)
    assert r.status_code == 422


def test_folder_paths_inside_the_deliveries_folder():
    root, vendor, day, other = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    rows = [(root, None, "VFX deliveries"), (vendor, root, "Vendor A"), (day, vendor, "2026-12-19"), (other, None, "Dailies")]
    paths = vfx_deliveries.folder_paths(rows, root)
    assert paths == {root: "", vendor: "Vendor A", day: "Vendor A/2026-12-19"}


def test_exact_counts_are_exact_and_estimates_are_honest():
    # Exact: a frame off is a frame off.
    one_short = vd.checks(frames=65, fps=24, cut_frames=50, handles=8, cut_fps=24, version=1, earlier=[], exact=True)
    assert one_short[0]["ok"] is False and "one frame short of" in one_short[0]["text"]
    exact = vd.checks(frames=66, fps=24, cut_frames=50, handles=8, cut_fps=24, version=1, earlier=[], exact=True)
    assert exact[0]["ok"] is True and "about" not in exact[0]["text"]
    # Estimated from duration: rounding is a match, a frame either way can't be told.
    est = vd.checks(frames=65.9999, fps=24, cut_frames=50, handles=8, cut_fps=24, version=1, earlier=[], exact=False)
    assert est[0]["ok"] is True and est[0]["text"].startswith("about 66")
    unsure = vd.checks(frames=65.0, fps=24, cut_frames=50, handles=8, cut_fps=24, version=1, earlier=[], exact=False)
    assert unsure[0]["ok"] is None
    assert vd.length_of(66, 2.0, 24) == (66.0, True) and vd.length_of(None, 2.75, 24) == (66.0, False)


def test_alignment_of_a_comp_to_its_shot():
    a = lambda frames, **k: vd.alignment(frames=frames, exact=True, cut_frames=50, handles=8, **k)  # noqa: E731
    assert a(66)["head"] == 8 and a(66)["how"] == "handles"
    # Delivered with no handles: its first frame is the shot's first.
    assert a(50) == {"head": 0, "how": "no_handles", "guess": 0}
    # Handles at one end only, or uneven: can't be told; a guess, no head.
    one_end = a(58)
    assert one_end["head"] is None and one_end["how"] == "ambiguous"
    assert a(40)["head"] is None and a(40)["how"] == "short"
    # Its own timecode tells, when it lands inside the comp; a hand-set head wins.
    assert a(58, tc_head=8) == {"head": 8, "how": "timecode", "guess": 8}
    assert a(58, tc_head=30)["how"] == "ambiguous"
    assert a(66, manual=3)["head"] == 3 and a(66, manual=3)["how"] == "manual"
    assert vd.tc_frames("01:00:00:12", 24) == 86412 and vd.tc_frames("01:00:00;12", 29.97) is None


def test_head_frames_set_and_cleared_by_hand():
    pid = uuid.uuid4()
    d = VfxVersion(project_id=pid, media_asset_id=uuid.uuid4(), shot_id="S", version=1, status="review", note="")
    db = MagicMock()
    who = Who.member(SimpleNamespace(id=uuid.uuid4(), name="Mike", email="m@x"))
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(head_frames=4), who)
    assert d.head_frames == 4
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(note="x"), who)
    assert d.head_frames == 4
    vfx_deliveries.apply_delivery_edit(db, pid, d, vfx_deliveries.DeliveryEdit(head_frames=None), who)
    assert d.head_frames is None
