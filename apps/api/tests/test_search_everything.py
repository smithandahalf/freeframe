"""Search everywhere (fork)."""
import uuid
from unittest.mock import patch

from apps.api.routers import search_everything as se


def test_a_short_query_finds_nothing(client, auth_headers):
    with patch.object(se, "require_project_visible"):
        r = client.get(f"/projects/{uuid.uuid4()}/search/everything?q=a", headers=auth_headers)
    assert r.status_code == 200 and r.json()["results"] == []


def test_snippet_and_seconds():
    text = "We have to get out of the house before the storm comes in tonight"
    snip = se._snippet(text, "storm", width=30)
    assert "storm" in snip and snip.startswith("…")
    # Record frame 86400+48 at 24 fps from a 01:00:00:00 start, picture 2 frames late.
    assert se._secs(86448, 24, 86400, 2) == 50 / 24
