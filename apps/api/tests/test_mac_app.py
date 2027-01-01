"""Review for Mac downloads (fork): the newest build on the update branch."""
from apps.api.services import mac_app


def test_newest_build_on_the_branch(monkeypatch):
    mac_app._cache.clear()
    monkeypatch.setattr(mac_app.settings, "update_branch", "production/workspace")
    monkeypatch.setattr(mac_app.settings, "mac_app_update_branch", "main")

    def gh(path, token=""):
        if path.startswith("actions/artifacts"):
            return {"artifacts": [
                {"id": 1, "expired": False, "created_at": "2026-12-15T10:00:00Z", "workflow_run": {"id": 11, "head_branch": "feat/x"}},
                {"id": 2, "expired": False, "created_at": "2026-12-15T09:00:00Z", "workflow_run": {"id": 22, "head_branch": "main"}},
                {"id": 3, "expired": True, "created_at": "2026-12-15T11:00:00Z", "workflow_run": {"id": 33, "head_branch": "main"}},
            ]}
        assert path == "actions/runs/22"
        return {"run_number": 30, "html_url": "https://github.com/o/r/actions/runs/22"}

    monkeypatch.setattr(mac_app, "_gh", gh)
    n = mac_app.newest()
    assert n["artifact_id"] == 2 and n["version"] == "1.0.30" and n["page"].endswith("/22")
    mac_app._cache.clear()
