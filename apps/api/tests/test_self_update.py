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


def test_progress_follows_the_steps_and_the_last_log_length():
    from apps.api.routers.self_update import progress

    assert progress([], None, None) is None
    assert progress([], "running", None)["label"] == "Starting"
    lines = ["==> Fetching origin", "x", "==> Checking out main", "==> Making the source readable", "==> Rebuilding"]
    p = progress(lines, "running", None)
    assert p["label"] == "Rebuilding" and p["step"] == 4 and 0.07 < p["fraction"] < 0.09
    # No earlier update to compare with: it still moves as the log grows.
    creeping = progress(lines + ["#5 DONE"] * 300, "running", None)
    assert 0.3 < creeping["fraction"] < 0.8
    moved = progress(lines + ["#5 DONE"] * 100, "running", 200)
    assert 0.45 < moved["fraction"] < 0.55
    capped = progress(lines + ["#5 DONE"] * 500, "running", 200)
    assert capped["fraction"] < 0.8 and capped["label"] == "Rebuilding"
    assert progress(lines, "done", 200)["fraction"] == 1.0


def test_a_running_update_with_a_quiet_log_counts_as_stalled(tmp_path):
    import json
    import os
    import time
    from apps.api.routers.self_update import STALL_S, status_body

    (tmp_path / "status.json").write_text(json.dumps({"state": "running", "started_at": "x", "finished_at": None, "commit": ""}))
    log = tmp_path / "update.log"
    log.write_text("==> Rebuilding\n")
    assert status_body(str(tmp_path))["status"]["state"] == "running"
    old = time.time() - STALL_S - 60
    os.utime(log, (old, old))
    body = status_body(str(tmp_path))
    assert body["status"]["state"] == "stalled" and body["progress"]["label"] == "Stopped responding"


def test_update_request_uses_configured_channel(client, auth_headers, test_user, tmp_path, monkeypatch):
    monkeypatch.setattr(su.settings, "update_request_dir", str(tmp_path))
    test_user.is_superadmin = True
    for branch in ("--help", "bad ref", "../unsafe", "codex/preview-workspace"):
        monkeypatch.setattr(su.settings, "update_branch", branch)
        assert client.post("/admin/update", headers=auth_headers).status_code == 409
        assert not (tmp_path / "request.json").exists()
    monkeypatch.setattr(su.settings, "update_branch", "production/workspace")
    assert client.post("/admin/update", headers=auth_headers).status_code == 202
    assert json.loads((tmp_path / "request.json").read_text())["branch"] == "production/workspace"
