"""Update from the app (fork): the request file and the status."""
import json

from apps.api.routers import self_update as su


def test_no_folder_means_not_available(monkeypatch):
    monkeypatch.setattr(su.settings, "update_request_dir", "/nope/not/here")
    assert su.status_body(su._dir())["available"] is False


def test_a_request_is_left_for_the_nas(client, mock_db, auth_headers, test_user, tmp_path, monkeypatch):
    monkeypatch.setattr(su.settings, "update_request_dir", str(tmp_path))
    test_user.is_superadmin = True
    (tmp_path / "update.log").write_text("\n".join(f"line {i}" for i in range(100)))
    (tmp_path / "heartbeat.json").write_text(json.dumps({"at": "2026-12-12T22:00:00Z"}))
    resp = client.post("/admin/update", headers=auth_headers)
    assert resp.status_code == 202
    req = json.loads((tmp_path / "request.json").read_text())
    assert req["branch"] == "main"
    body = resp.json()
    assert body["available"] and body["pending"]["branch"] == "main"
    assert body["log"][-1] == "line 99" and len(body["log"]) == su.LOG_TAIL
    assert body["watcher_seen_at"] == "2026-12-12T22:00:00Z"


def test_not_while_one_is_running(client, mock_db, auth_headers, test_user, tmp_path, monkeypatch):
    monkeypatch.setattr(su.settings, "update_request_dir", str(tmp_path))
    test_user.is_superadmin = True
    (tmp_path / "status.json").write_text(json.dumps({"state": "running"}))
    assert client.post("/admin/update", headers=auth_headers).status_code == 409
