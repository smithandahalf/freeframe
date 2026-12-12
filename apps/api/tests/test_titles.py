"""Titles and credits (fork): saving with revisions, versions, AI tidying."""
import uuid
from unittest.mock import patch

from apps.api.models.titles import TitleList
import apps.api.routers.titles as tr

P = uuid.uuid4()


def test_a_new_list_has_the_usual_sections(client, mock_db, auth_headers):
    with patch.object(tr, "require_project_role"):
        resp = client.get(f"/projects/{P}/titles", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["rev"] == 0
    assert [s["kind"] for s in resp.json()["doc"]["sections"]] == ["opening", "main", "end_cards", "end_crawl"]


def test_saving_over_someone_elses_save_is_refused(client, mock_db, auth_headers):
    mock_db.first.return_value = TitleList(project_id=P, doc={"sections": []}, rev=4)
    with patch.object(tr, "require_project_role"):
        stale = client.put(f"/projects/{P}/titles", headers=auth_headers, json={"doc": {"sections": []}, "rev": 3})
        fresh = client.put(f"/projects/{P}/titles", headers=auth_headers, json={"doc": {"sections": [{"id": "a"}]}, "rev": 4})
    assert stale.status_code == 409
    assert fresh.status_code == 200 and fresh.json()["rev"] == 5


def test_tidied_credits_keep_names_and_known_kinds():
    out = tr.tidy_sections({"sections": [
        {"kind": "opening", "name": "Opening", "items": [{"role": "Directed by", "names": ["Ana  López", " "]}]},
        {"kind": "bogus", "items": [{"role": "", "names": []}, {"role": "Gaffer", "names": ["Sam Ng"]}]},
    ]})
    assert [s["kind"] for s in out] == ["opening", "other"]
    assert out[0]["items"][0]["names"] == ["Ana  López"]
    assert [i["role"] for i in out[1]["items"]] == ["Gaffer"]


def test_looks_are_clamped_to_what_the_app_can_draw():
    look = tr.tidy_look({"font": "Comic Sans", "size": 900, "color": "red", "align": "middle", "x": 140})
    assert look["font"] == "Inter" and look["size"] == 200 and look["color"] == "#ffffff"
    assert look["align"] == "center" and look["x"] == 100
