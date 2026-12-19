"""The scene list (fork): a script's breakdown with numbers and headings set
over the script's, scenes added by hand, and continuity reading it live."""
import uuid
from types import SimpleNamespace

from apps.api.models.continuity import ContinuityDoc
from apps.api.routers import continuity, script_breakdown


def _scene(n, heading):
    return {"key": f"0|{n}|{heading}", "number": str(n), "heading": heading, "page": 1, "eighths": 8,
            "characters": [], "action": ""}


def test_added_scenes_go_where_they_were_put():
    scenes = [_scene(1, "INT. A - DAY"), _scene(2, "EXT. B - NIGHT")]
    edits = {
        "0|1|INT. A - DAY": {"number": "1A"},
        "add|top": {"added_after": "^", "heading": "EXT. OPENING - DAY"},
        "add|mid": {"added_after": "0|1|INT. A - DAY", "number": "1B", "heading": "INT. PICKUP - NIGHT"},
        "add|gone": {"added_after": "0|9|NOT THERE", "heading": "INT. END - DAY"},
    }
    rows = script_breakdown.scene_list(scenes, edits)
    assert [r["key"] for r in rows] == ["add|top", "0|1|INT. A - DAY", "add|mid", "0|2|EXT. B - NIGHT", "add|gone"]
    assert rows[1]["edit"]["number"] == "1A" and rows[2]["added"] and not rows[1]["added"]
    assert rows[2]["page"] is None and rows[2]["edit"]["heading"] == "INT. PICKUP - NIGHT"


def test_list_key_maps_a_cuts_row_to_its_script():
    assert script_breakdown.list_key("1|12|INT. DINER - NIGHT") == "0|12|INT. DINER - NIGHT"
    assert script_breakdown.list_key("add|abc") is None


def _setup(monkeypatch, mock_db, rows, edits):
    sid = str(uuid.uuid4())
    asset = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4())
    doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, rows=rows, edits=edits,
                        scripts=[{"id": sid, "name": "Draft"}])
    monkeypatch.setattr(continuity, "_asset", lambda db, aid, u, editor=False: asset)
    mock_db.first.return_value = doc
    saved = {}
    monkeypatch.setattr(script_breakdown, "_save", lambda db, pid, s, ch: saved.update({str(s): ch}) or SimpleNamespace(edits={}))
    return sid, asset, doc, saved


def test_a_summary_typed_in_continuity_goes_to_the_scene_list(client, mock_db, auth_headers, monkeypatch):
    key = "0|12|INT. DINER - NIGHT"
    sid, asset, doc, saved = _setup(monkeypatch, mock_db, [{"key": key, "script_index": 0}], {key: {"summary": "old"}})
    r = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers,
                     json={"key": key, "summary": "Maya waits.", "story_day": "D3", "notes": "rain"})
    assert r.status_code == 200, r.text
    assert saved[sid] == {key: {"summary": "Maya waits.", "story_day": "D3", "summary_by": ""}}
    # Notes stay with this cut; the summary no longer does.
    assert doc.edits[key] == {"notes": "rain"}
    assert r.json()["edit"]["summary"] == "Maya waits." and r.json()["to_list"] == ["story_day", "summary"]


def test_this_cut_only_keeps_it_on_the_cut(client, mock_db, auth_headers, monkeypatch):
    key = "0|12|INT. DINER - NIGHT"
    sid, asset, doc, saved = _setup(monkeypatch, mock_db, [{"key": key, "script_index": 0}], {})
    r = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers,
                     json={"key": key, "summary": "Only here", "this_cut_only": True})
    assert r.status_code == 200, r.text
    assert saved == {} and doc.edits[key] == {"summary": "Only here"}


def test_a_row_matched_to_an_added_scene_writes_there(client, mock_db, auth_headers, monkeypatch):
    key = "0|40|INT. CAR - NIGHT"
    sid, asset, doc, saved = _setup(monkeypatch, mock_db, [{"key": key, "script_index": 0}], {})
    ref = f"{sid}::add|pickup1"
    r = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers,
                     json={"key": key, "scene_ref": ref, "number": "40A", "heading": "INT. CAR - NIGHT (PICKUP)"})
    assert r.status_code == 200, r.text
    assert doc.edits[key] == {"scene_ref": ref, "ref_number": "40A", "ref_heading": "INT. CAR - NIGHT (PICKUP)"}
    r = client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers, json={"key": key, "summary": "Driving."})
    assert saved[sid] == {"add|pickup1": {"summary": "Driving.", "summary_by": ""}}
    # Unmatching drops the list's number and heading.
    client.patch(f"/assets/{asset.id}/continuity/rows", headers=auth_headers, json={"key": key, "scene_ref": ""})
    assert doc.edits[key] == {}
