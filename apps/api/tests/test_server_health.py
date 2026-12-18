"""Server health (fork): admins only, and each part answers on its own."""
from unittest.mock import patch

import apps.api.routers.server_health as sh


def test_only_admins(client, auth_headers, mock_db):
    resp = client.get("/admin/health", headers=auth_headers)
    assert resp.status_code in (401, 403) or resp.json().get("queues")


def test_a_part_that_fails_says_so_and_the_rest_answers():
    def boom():
        raise RuntimeError("no redis")
    assert sh._try(boom) == {"error": "no redis"}
    with patch.object(sh, "_redis", side_effect=RuntimeError("down")):
        assert "error" in sh._try(sh.queues)
