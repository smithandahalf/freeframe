"""How far the fork is behind the original project (fork)."""
from apps.api.services import fork_version


def test_counts_upstream_commits_we_lack(monkeypatch):
    fork_version._up_cache.clear()
    asked = []

    def fake(path):
        asked.append(path)
        if path.startswith("compare/main..."):
            return {"status": "diverged", "ahead_by": 8, "behind_by": 212, "html_url": "u",
                    "merge_base_commit": {"sha": "abc"}, "files": [{"filename": "a.py"}, {"filename": "b.py"}],
                    "commits": [{"sha": "1111111aaa", "commit": {"message": "one\nbody"}},
                                {"sha": "2222222bbb", "commit": {"message": "two"}}]}
        return {"files": [{"filename": "b.py"}, {"filename": "c.py"}]}

    monkeypatch.setattr(fork_version, "_get", fake)
    out = fork_version.upstream(refresh=True)
    assert asked[0] == "compare/main...Techiebutler:freeframe:main"
    assert out["aheadBy"] == 8 and out["behindBy"] == 212
    assert out["overlap"] == ["b.py"] and out["overlapKnown"]
    assert [c["message"] for c in out["commits"]] == ["two", "one"]
    fork_version._up_cache.clear()


def test_no_answer_is_an_error_not_up_to_date(monkeypatch):
    fork_version._up_cache.clear()
    monkeypatch.setattr(fork_version, "_get", lambda path: {"message": "Not Found"})
    assert "error" in fork_version.upstream(refresh=True)
