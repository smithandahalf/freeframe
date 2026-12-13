"""Speaker labels from a script (fork): parsing, matching, routes."""
import uuid
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from apps.api.models.transcript import Transcript, TranscriptStatus
from apps.api.services.script_match import (
    MIN_CONFIDENCE, label_segments, parse_script, speakers_of,
)
import apps.api.routers.transcripts as tr

SCREENPLAY = """
INT. DINER - NIGHT

Rain against the window. MAYA slides into the booth.

                    MAYA
          You said you'd be here at nine.

                    JOHN (CONT'D)
               (not looking up)
          The traffic on the bridge was a
          nightmare, I swear.

                    DR. LIN (V.O.)
          Every choice leaves a mark.

                                        CUT TO:
"""

COLON_SCRIPT = "MAYA: Where were you last night?\nJOHN: Working late at the warehouse again.\n"


def test_parses_screenplay_cues_and_dialogue():
    blocks = parse_script([SCREENPLAY])
    assert [(b["character"], b["text"]) for b in blocks] == [
        ("Maya", "You said you'd be here at nine."),
        ("John", "The traffic on the bridge was a nightmare, I swear."),
        ("Dr. Lin", "Every choice leaves a mark."),
    ]
    assert all(b["page"] == 1 for b in blocks)


def test_ignores_headings_transitions_and_action():
    names = {b["character"] for b in parse_script([SCREENPLAY])}
    assert not names & {"Int. Diner - Night", "Cut To:", "Rain"}


def test_parses_name_colon_scripts():
    blocks = parse_script(["", COLON_SCRIPT])
    assert [(b["character"], b["page"]) for b in blocks] == [("Maya", 2), ("John", 2)]


def test_labels_lines_by_wording_even_when_split():
    blocks = parse_script([SCREENPLAY])
    segments = [
        {"start": 0, "end": 2, "text": "You said you'd be here at nine."},
        {"start": 2, "end": 4, "text": "The traffic on the bridge"},
        {"start": 4, "end": 6, "text": "was a nightmare, I swear."},
        {"start": 6, "end": 8, "text": "Pass the ketchup, would you, my friend?"},
    ]
    out = label_segments(segments, blocks)
    assert [s.get("speaker") for s in out] == ["Maya", "John", "John", None]
    assert all(s["speaker_confidence"] >= MIN_CONFIDENCE for s in out[:3])
    assert speakers_of(out) == ["John", "Maya"]


def test_relabelling_replaces_old_labels():
    blocks = parse_script([COLON_SCRIPT])
    old = [{"start": 0, "end": 1, "text": "something unrelated entirely", "speaker": "Ghost", "speaker_confidence": 1.0}]
    assert "speaker" not in label_segments(old, blocks)[0]


# ---------------------------------------------------------------- routes

A, V, S = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
PROJECT = uuid.uuid4()


def _asset():
    return SimpleNamespace(id=A, project_id=PROJECT, name="Scene 4", deleted_at=None)


def test_match_needs_editor(client, mock_db, auth_headers):
    def forbid(*_a, **_k):
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role", side_effect=forbid):
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/speakers", headers=auth_headers,
                           json={"script_asset_id": str(S)})
    assert resp.status_code == 403


def test_match_labels_and_saves(client, mock_db, auth_headers):
    transcript = Transcript(version_id=V, status=TranscriptStatus.ready,
                            segments=[{"start": 0, "end": 2, "text": "Where were you last night?"}])
    script = SimpleNamespace(id=S, project_id=PROJECT, deleted_at=None)
    mock_db.first.side_effect = [transcript, script]
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"), \
         patch.object(tr, "_script_pages", return_value=[COLON_SCRIPT]):
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/speakers", headers=auth_headers,
                           json={"script_asset_id": str(S)})
    assert resp.status_code == 200
    assert resp.json()["segments"][0]["speaker"] == "Maya"
    assert resp.json()["speakers"] == ["Maya"]
    assert transcript.script_asset_id == S


def test_match_refuses_a_script_from_another_project(client, mock_db, auth_headers):
    transcript = Transcript(version_id=V, status=TranscriptStatus.ready, segments=[])
    mock_db.first.side_effect = [transcript, SimpleNamespace(id=S, project_id=uuid.uuid4(), deleted_at=None)]
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"):
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/speakers", headers=auth_headers,
                           json={"script_asset_id": str(S)})
    assert resp.status_code == 404


def test_correcting_a_speaker(client, mock_db, auth_headers):
    transcript = Transcript(version_id=V, status=TranscriptStatus.ready, segments=[
        {"start": 0, "end": 1, "text": "Hi.", "speaker": "John", "speaker_confidence": 0.55},
        {"start": 1, "end": 2, "text": "Hello."},
    ])
    mock_db.first.return_value = transcript
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"):
        resp = client.patch(f"/assets/{A}/versions/{V}/transcript/segments/1", headers=auth_headers,
                            json={"speaker": "Maya"})
        assert resp.status_code == 200
        assert transcript.segments[1] == {"start": 1, "end": 2, "text": "Hello.", "speaker": "Maya",
                                          "speaker_confidence": 1.0, "speaker_manual": True}
        resp = client.patch(f"/assets/{A}/versions/{V}/transcript/segments/0", headers=auth_headers,
                            json={"speaker": None})
        assert "speaker" not in transcript.segments[0]
        resp = client.patch(f"/assets/{A}/versions/{V}/transcript/segments/9", headers=auth_headers,
                            json={"speaker": "X"})
        assert resp.status_code == 404


def test_captions_with_speakers(client, mock_db, auth_headers):
    mock_db.first.return_value = SimpleNamespace(status=TranscriptStatus.ready, segments=[
        {"start": 0, "end": 1, "text": "Hi.", "speaker": "Maya"},
        {"start": 1, "end": 2, "text": "Hello."},
    ])
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V, version_number=1))), \
         patch.object(tr, "require_asset_access"):
        resp = client.get(f"/assets/{A}/versions/{V}/captions?format=srt&speakers=true", headers=auth_headers)
    assert "Maya: Hi." in resp.text and "\nHello.\n" in resp.text


def test_rematch_keeps_hand_set_speakers():
    blocks = parse_script([COLON_SCRIPT])
    segs = [
        {"start": 0, "end": 1, "text": "Where were you last night?", "speaker": "Stranger",
         "speaker_confidence": 1.0, "speaker_manual": True},
        {"start": 1, "end": 2, "text": "Working late at the warehouse again.", "speaker_manual": True},
    ]
    out = label_segments(segs, blocks)
    assert out[0]["speaker"] == "Stranger"
    assert "speaker" not in out[1]


# ---------------------------------------------------------------- editing

def _ready(segments):
    return Transcript(version_id=V, status=TranscriptStatus.ready, segments=segments)


THREE = [
    {"start": 0, "end": 1, "text": "One."},
    {"start": 1, "end": 2, "text": "Too."},
    {"start": 2, "end": 3, "text": "Three."},
]


def _as_editor():
    return [patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))),
            patch.object(tr, "require_project_role")]


def test_edit_a_line(client, mock_db, auth_headers):
    t = _ready([dict(s) for s in THREE])
    mock_db.first.return_value = t
    with _as_editor()[0], _as_editor()[1]:
        resp = client.patch(f"/assets/{A}/versions/{V}/transcript/segments/1", headers=auth_headers,
                            json={"text": "  Two.  ", "expect_count": 3})
    assert resp.status_code == 200
    # What the machine heard is kept, to recognise the line in a later transcript.
    assert t.segments[1] == {"start": 1, "end": 2, "text": "Two.", "orig_text": "Too.", "edited": True}
    assert t.text == "One. Two. Three."
    assert resp.json()["edited"] is True


def test_empty_edit_is_refused(client, mock_db, auth_headers):
    mock_db.first.return_value = _ready([dict(s) for s in THREE])
    with _as_editor()[0], _as_editor()[1]:
        resp = client.patch(f"/assets/{A}/versions/{V}/transcript/segments/1", headers=auth_headers,
                            json={"text": "   "})
    assert resp.status_code == 400


def test_stale_view_is_refused(client, mock_db, auth_headers):
    t = _ready([dict(s) for s in THREE])
    mock_db.first.return_value = t
    with _as_editor()[0], _as_editor()[1]:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/segments/delete", headers=auth_headers,
                           json={"indexes": [0], "expect_count": 5})
    assert resp.status_code == 409
    assert len(t.segments) == 3


def test_delete_several_lines(client, mock_db, auth_headers):
    t = _ready([dict(s) for s in THREE])
    mock_db.first.return_value = t
    with _as_editor()[0], _as_editor()[1]:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/segments/delete", headers=auth_headers,
                           json={"indexes": [0, 2, 2], "expect_count": 3})
    assert resp.status_code == 200
    assert [s["text"] for s in t.segments] == ["Too."]


def test_bulk_speaker_and_bad_index(client, mock_db, auth_headers):
    t = _ready([dict(s) for s in THREE])
    mock_db.first.return_value = t
    with _as_editor()[0], _as_editor()[1]:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/segments/speaker", headers=auth_headers,
                           json={"indexes": [0, 1], "speaker": "Maya"})
        assert resp.status_code == 200
        assert [s.get("speaker") for s in t.segments] == ["Maya", "Maya", None]
        resp = client.post(f"/assets/{A}/versions/{V}/transcript/segments/speaker", headers=auth_headers,
                           json={"indexes": [7], "speaker": "Maya"})
        assert resp.status_code == 404


def test_editing_needs_editor(client, mock_db, auth_headers):
    def forbid(*_a, **_k):
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role", side_effect=forbid):
        for method, url, body in [
            ("patch", "segments/0", {"text": "x"}),
            ("post", "segments/delete", {"indexes": [0]}),
            ("post", "segments/speaker", {"indexes": [0], "speaker": "x"}),
        ]:
            resp = getattr(client, method)(f"/assets/{A}/versions/{V}/transcript/{url}", headers=auth_headers, json=body)
            assert resp.status_code == 403
