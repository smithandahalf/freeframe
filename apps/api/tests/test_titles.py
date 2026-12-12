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


def test_page_text_keeps_the_readable_parts():
    html = """<html><head><title>Moonrise Kingdom &amp; Futura</title>
    <meta property="og:description" content="Titles set in Futura Bold."></head>
    <body><script>var x=1</script><nav>menu</nav><p>Opening credits use <b>Futura</b>.</p></body></html>"""
    text = tr.page_text(html)
    assert text.splitlines()[0] == "Moonrise Kingdom & Futura"
    assert "Titles set in Futura Bold." in text and "Opening credits use Futura ." in text
    assert "var x" not in text and "menu" not in text


def test_only_public_https_pages_are_fetched():
    import pytest
    from fastapi import HTTPException
    for bad in ("http://example.com", "https://127.0.0.1/x", "https://localhost/x"):
        with pytest.raises(HTTPException):
            tr._public_url(bad)


def test_the_reference_picture_is_the_pages_og_image():
    html = '<meta property="og:image" content="/images/moonrise.jpg">'
    assert tr.reference_image(html, "https://fontsinuse.com/uses/123") == "https://fontsinuse.com/images/moonrise.jpg"
    assert tr.reference_image('<meta property="og:image" content="http://x.com/a.jpg">', "https://a.com") is None
    assert tr.reference_image("<p>no picture</p>", "https://a.com") is None
