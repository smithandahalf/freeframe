"""Screenplays written in FreeFrame (fork)."""
import uuid
from unittest.mock import patch

from apps.api.models.screenplay import Screenplay
from apps.api.services.screenplay_text import pages
from apps.api.services.script_match import parse_scenes, parse_script
import apps.api.routers.screenplays as sp

P = uuid.uuid4()


def _el(t, x):
    return {"id": uuid.uuid4().hex[:8], "type": t, "text": x}


DOC = {"elements": [
    _el("scene", "int. diner - night"),
    _el("action", "Rain against the window."),
    _el("character", "maya"),
    _el("parenthetical", "quietly"),
    _el("dialogue", "You said you'd be here at nine."),
    _el("scene", "EXT. PIER - DAY"),
    _el("character", "John"),
    _el("dialogue", "The traffic on the bridge was a nightmare."),
]}


def test_a_written_screenplay_reads_like_a_script():
    text = pages(DOC)
    assert len(text) == 1
    assert [s["heading"] for s in parse_scenes(text)] == ["INT. DINER - NIGHT", "EXT. PIER - DAY"]
    blocks = parse_script(text)
    assert [(b["character"], b["text"]) for b in blocks] == [
        ("Maya", "You said you'd be here at nine."),
        ("John", "The traffic on the bridge was a nightmare."),
    ]


def test_long_screenplays_break_into_pages():
    doc = {"elements": [_el("action", "A line of action that runs on. " * 4) for _ in range(60)]}
    assert len(pages(doc)) == 4  # 60 x (2 lines + a blank) = 179 lines


def test_saving_over_someone_elses_save_is_refused(client, mock_db, auth_headers):
    play = Screenplay(id=uuid.uuid4(), project_id=P, title="Draft", doc=DOC, rev=3)
    mock_db.first.return_value = play
    with patch.object(sp, "require_project_role"):
        stale = client.put(f"/screenplays/{play.id}", headers=auth_headers, json={"doc": DOC, "rev": 2})
        fresh = client.put(f"/screenplays/{play.id}", headers=auth_headers, json={"doc": DOC, "rev": 3, "title": "New"})
    assert stale.status_code == 409
    assert fresh.status_code == 200 and fresh.json()["rev"] == 4 and play.title == "New"


def test_unknown_elements_are_refused(client, mock_db, auth_headers):
    play = Screenplay(id=uuid.uuid4(), project_id=P, title="Draft", doc=DOC, rev=1)
    mock_db.first.return_value = play
    with patch.object(sp, "require_project_role"):
        resp = client.put(f"/screenplays/{play.id}", headers=auth_headers,
                          json={"doc": {"elements": [{"type": "song", "text": "x"}]}, "rev": 1})
    assert resp.status_code == 422


def test_a_script_pdf_already_in_the_project_opens_as_a_screenplay(client, mock_db, auth_headers):
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from apps.api.models.asset import AssetType
    from apps.api.services import script_pdf

    asset = SimpleNamespace(id=uuid.uuid4(), project_id=P, name="Pilot_v3.pdf", asset_type=AssetType.document, deleted_at=None)
    media = SimpleNamespace(s3_key_raw="raw/pilot.pdf")
    mock_db.first.side_effect = [asset, media]
    mock_db.join.return_value = mock_db
    s3 = MagicMock()
    s3.get_object.return_value = {"Body": MagicMock(read=lambda n=None: b"%PDF-1.4 ...")}
    with patch.object(sp, "require_project_role"), \
            patch("apps.api.services.s3_service._get_probe_client", return_value=s3), \
            patch.object(script_pdf, "pdf_pages", return_value=[[]]), \
            patch.object(script_pdf, "to_fountain", return_value=("INT. DINER - NIGHT\n\nRain.", "")):
        r = client.post(f"/projects/{P}/screenplays/from-asset", headers=auth_headers, json={"asset_id": str(asset.id)})
    assert r.status_code == 200, r.text
    assert r.json() == {"fountain": "INT. DINER - NIGHT\n\nRain.", "title": "Pilot_v3"}
    s3.get_object.assert_called_once()  # the file's original upload


def test_only_pdf_documents_open_as_screenplays(client, mock_db, auth_headers):
    from types import SimpleNamespace

    from apps.api.models.asset import AssetType

    video = SimpleNamespace(id=uuid.uuid4(), project_id=P, name="cut.mov", asset_type=AssetType.video, deleted_at=None)
    mock_db.first.side_effect = [video]
    with patch.object(sp, "require_project_role"):
        r = client.post(f"/projects/{P}/screenplays/from-asset", headers=auth_headers, json={"asset_id": str(video.id)})
    assert r.status_code == 422
