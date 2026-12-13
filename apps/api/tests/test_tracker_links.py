"""Tracker links (fork): joining, edit access, what guests see."""
import uuid

from apps.api.models.tracker_link import TrackerCollaborator, TrackerLink
from apps.api.routers import tracker_links as tl
from apps.api.services.auth_service import hash_password

P = uuid.uuid4()


def _link(**kw):
    base = dict(id=uuid.uuid4(), project_id=P, token="t0k", title="VFX for vendors", enabled=True, expires_at=None,
                include_vfx=True, include_music=True, include_titles=False, show_notes=False, allow_history=False,
                view_password_hash=None, edit_enabled=True, edit_password_hash=hash_password("cut-it"), asset_id=None)
    base.update(kw)
    return TrackerLink(**base)


def test_wrong_edit_password_is_refused(client, mock_db):
    mock_db.first.return_value = _link()
    resp = client.post("/tl/t0k/join", json={"name": "Dana", "edit_password": "nope"})
    assert resp.status_code == 403


def test_the_right_edit_password_makes_an_editor(client, mock_db):
    link = _link()
    mock_db.first.side_effect = [link, None]
    resp = client.post("/tl/t0k/join", json={"name": "Dana", "edit_password": "cut-it"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["can_edit"] is True and body["session"]
    added = mock_db.add.call_args[0][0]
    assert isinstance(added, TrackerCollaborator) and added.session_hash == tl._hash_session(body["session"])


def test_a_password_link_needs_its_password(client, mock_db):
    mock_db.first.return_value = _link(view_password_hash=hash_password("look"), edit_enabled=False, edit_password_hash=None)
    resp = client.post("/tl/t0k/join", json={"name": "Sam"})
    assert resp.status_code == 403


def test_viewers_dont_see_notes_or_hidden():
    payload = {"shots": [{"shot_id": "A", "notes": "n", "extra": {"bid": "1"}, "hidden": False},
                         {"shot_id": "B", "notes": "", "extra": {}, "hidden": True}],
               "columns": [{"key": "bid", "label": "Bid"}], "changes": {"x": 1}}
    out = tl._strip_vfx(payload, private=False)
    assert [s["shot_id"] for s in out["shots"]] == ["A"]
    assert out["shots"][0]["notes"] == "" and out["shots"][0]["extra"] == {}
    assert out["columns"] == [] and "changes" not in out
    cues = tl._strip_cues({"cues": [{"notes": "x", "license_status": "Paid", "hidden": False}], "hidden": ["y"]}, private=False)
    assert cues["cues"][0]["notes"] == "" and cues["cues"][0]["license_status"] == "" and cues["hidden"] == []


def test_link_shots_use_the_same_clock_as_the_tracker():
    assert tl._tc_frames("01:00:00:00", 24) == 86400
    assert tl._tc_frames("00:59:59:23", 23.976) == 86399
    assert tl._tc_frames("nope", 24) is None
    payload = {"shots": [{"record_in": 86424, "record_out": 86448}]}
    out = tl._with_times(payload, {"start": 86400, "fps": 24.0, "offset": 1})
    s = out["shots"][0]
    # one second in, half a frame in, plus the one-frame sync offset
    assert abs(s["start_t"] - (1 + 1 / 48 + 1 / 24)) < 1e-3
    assert abs(s["end_t"] - (2 + 1 / 24)) < 1e-3
    assert abs(s["still_t"] - (1 + 1 / 24 + 0.5)) < 1e-3
