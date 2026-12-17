"""Cue sheet / VFX list on share pages (fork)."""
import uuid
from types import SimpleNamespace
from unittest.mock import patch

import apps.api.routers.editorial as ed

T = "tok"
A = uuid.uuid4()


def _link(**appearance):
    return SimpleNamespace(appearance=appearance)


def test_nothing_unless_the_link_includes_it(client, mock_db):
    with patch.object(ed, "validate_share_link_with_session", return_value=_link()):
        resp = client.get(f"/share/{T}/editorial/{A}")
    assert resp.status_code == 200
    assert resp.json() == {"import": None, "cues": None, "shots": None, "transcript": None}


def test_shared_cues_leave_out_hidden_notes_and_licence(client, mock_db):
    asset = SimpleNamespace(id=A, project_id=uuid.uuid4(), deleted_at=None)
    imp = SimpleNamespace(fps=24, start_frame=86400, reels=[], sequence_name="LP", tracks=[], shots=[])
    mock_db.first.side_effect = [asset, imp]
    rows = [
        {"cue_number": "M1", "reel": 1, "title": "Song", "composer": "A", "publisher": "P", "pro": "BMI",
         "usage": "BI", "record_in": 1, "record_out": 2, "notes": "secret", "license_status": "Pending", "hidden": False},
        {"cue_number": "—", "reel": 1, "title": "Gone", "composer": "", "publisher": "", "pro": "", "usage": "",
         "record_in": 3, "record_out": 4, "notes": "", "license_status": "", "hidden": True},
    ]
    with patch.object(ed, "validate_share_link_with_session", return_value=_link(include_cue_sheet=True)), \
         patch.object(ed, "validate_asset_in_share"), patch.object(ed, "_cue_rows", return_value=rows):
        resp = client.get(f"/share/{T}/editorial/{A}")
    body = resp.json()
    assert resp.status_code == 200 and body["shots"] is None
    assert [c["title"] for c in body["cues"]] == ["Song"]
    assert "notes" not in body["cues"][0] and "license_status" not in body["cues"][0]


def test_a_link_can_share_the_transcript_without_an_aaf(client, mock_db):
    """Transcript on a share link (fork): read-only lines, with no AAF needed."""
    import apps.api.routers.transcripts as tr

    asset = SimpleNamespace(id=A, project_id=uuid.uuid4(), deleted_at=None)
    mock_db.first.side_effect = [asset, None]
    lines = [{"start": 1.0, "end": 2.0, "text": "Hello", "speaker": "ANNA"}]
    with patch.object(ed, "validate_share_link_with_session", return_value=_link(include_transcript=True)), \
         patch.object(ed, "validate_asset_in_share"), patch.object(ed, "_latest_version_id", return_value=uuid.uuid4()), \
         patch.object(tr, "shared_segments", return_value=lines):
        resp = client.get(f"/share/{T}/editorial/{A}")
    assert resp.status_code == 200
    assert resp.json() == {"import": None, "cues": None, "shots": None, "transcript": lines}
