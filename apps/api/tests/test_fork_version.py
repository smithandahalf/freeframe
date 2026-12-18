"""The running version and the update check (fork)."""
import json
from unittest.mock import patch

import httpx
import pytest

from apps.api.services import fork_version


@pytest.fixture
def updir(tmp_path, monkeypatch):
    monkeypatch.setattr(fork_version.settings, "update_request_dir", str(tmp_path))
    fork_version._cache.clear()
    return tmp_path


def _write(d, **v):
    (d / "version.json").write_text(json.dumps(v))


def test_running_reads_the_pr_number(updir):
    _write(updir, commit="a" * 40, branch="main", title="Tools on phones and iPads (#151)", date="2026-12-13T17:00:00Z")
    v = fork_version.running()
    assert v["pr"] == 151 and v["title"] == "Tools on phones and iPads" and v["short"] == "a" * 7


def test_running_is_none_without_a_file_or_with_junk(updir):
    assert fork_version.running() is None
    _write(updir, commit="not a sha", title="x")
    assert fork_version.running() is None


def _gh(commits, ahead):
    return {"status": "ahead" if ahead else "identical", "ahead_by": ahead,
            "commits": [{"sha": s, "commit": {"message": m, "committer": {"date": "2026-12-13T18:00:00Z"}}} for s, m in commits]}


def test_check_lists_newer_commits_newest_first(updir):
    _write(updir, commit="a" * 40, title="Old (#150)")
    data = _gh([("b" * 40, "First (#151)\n\nbody"), ("c" * 40, "Second (#152)")], 2)
    with patch.object(fork_version, "_get", return_value=data) as get:
        out = fork_version.check()
        again = fork_version.check()
    assert get.call_count == 1  # cached
    assert out["behind"] == 2 and [c["pr"] for c in out["changes"]] == [152, 151]
    assert out["latest"]["title"] == "Second" and again["behind"] == 2


def test_check_up_to_date(updir):
    _write(updir, commit="a" * 40, title="Old (#150)")
    with patch.object(fork_version, "_get", return_value=_gh([], 0)):
        out = fork_version.check()
    assert out["behind"] == 0 and out["latest"]["pr"] == 150 and out["error"] is None


def test_check_says_when_github_cant_be_reached(updir):
    _write(updir, commit="a" * 40, title="Old")
    with patch.object(fork_version, "_get", side_effect=httpx.ConnectError("no")):
        out = fork_version.check()
    assert out["behind"] is None and "GitHub" in out["error"]


def test_check_without_a_running_version_still_names_the_latest(updir):
    with patch.object(fork_version, "_get", return_value={"sha": "d" * 40, "commit": {"message": "New (#153)"}}):
        out = fork_version.check()
    assert out["current"] is None and out["behind"] is None and out["latest"]["pr"] == 153


def test_commits_a_merge_brought_in_are_not_updates():
    from apps.api.services import fork_version

    def c(sha, *parents):
        return {"sha": sha, "parents": [{"sha": p} for p in parents]}

    base = "aaa111"
    # GitHub's compare order: upstream's commits, the sync merge's branch,
    # then main's own commits.
    commits = [c("up1", "old"), c("up2", "up1"), c("sync", base, "up2"), c("pr232", base), c("m233", "pr232", "sync"), c("pr234", "m233")]
    assert [x["sha"] for x in fork_version.mainline(commits, base)] == ["pr232", "m233", "pr234"]
    assert fork_version.mainline([], base) == []
    assert [x["sha"] for x in fork_version.mainline([c("one", base)], base)] == ["one"]


def test_a_rate_limit_stops_asking_until_github_resets():
    """Fork: after GitHub's rate-limit answer no call is made until its reset,
    and the message says updating still works."""
    import time
    from unittest.mock import MagicMock, patch

    from apps.api.services import fork_version as fv

    limited = MagicMock(status_code=403, text="API rate limit exceeded",
                        headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": str(time.time() + 1800)})
    fv._blocked_until = 0.0
    with patch.object(fv.httpx, "get", return_value=limited) as get:
        with pytest.raises(fv.RateLimited):
            fv.github_get("https://api.github.com/x")
        with pytest.raises(fv.RateLimited):
            fv.github_get("https://api.github.com/y")
    assert get.call_count == 1
    assert "Updating still works" in fv.limit_message(fv.RateLimited(time.time() + 1800))
    fv._blocked_until = 0.0


def test_the_token_is_used_when_set():
    from unittest.mock import patch

    from apps.api.services import fork_version as fv

    with patch.object(fv.settings, "github_token", "abc"):
        assert fv.github_headers()["Authorization"] == "Bearer abc"
    with patch.object(fv.settings, "github_token", ""), patch.object(fv.settings, "mac_app_github_token", ""):
        assert "Authorization" not in fv.github_headers()
