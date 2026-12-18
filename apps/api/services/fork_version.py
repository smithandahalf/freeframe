"""Which version of the fork this server runs, and whether GitHub has newer.

The running version is the commit nas-update.sh last deployed, which it
notes in update-requests/version.json (deploy/write-version.sh). Newer is
whatever the update branch on GitHub has past it: GitHub's compare API,
asked at most every few minutes per running commit, since unauthenticated
calls are limited to 60 an hour.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from datetime import datetime, timezone

import httpx

from ..config import settings

CHECK_EVERY_S = 10 * 60
_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()

_PR = re.compile(r"\(#(\d+)\)\s*$")
_SHA = re.compile(r"^[0-9a-f]{7,40}$")


def _dir() -> str | None:
    d = (settings.update_request_dir or "").strip()
    return d if d and os.path.isdir(d) else None


def describe(commit: str, title: str, date: str | None) -> dict:
    """One commit as the app shows it: its pull request number when it was
    merged from one ("Title (#151)"), the title without it, and the date."""
    m = _PR.search(title or "")
    return {"commit": commit, "short": commit[:7], "pr": int(m.group(1)) if m else None,
            "title": _PR.sub("", title or "").strip() or commit[:7], "date": date}


def running() -> dict | None:
    d = _dir()
    if d is None:
        return None
    try:
        with open(os.path.join(d, "version.json")) as f:
            v = json.load(f)
    except (OSError, ValueError):
        return None
    sha = str(v.get("commit") or "").lower()
    if not _SHA.match(sha):
        return None
    out = describe(sha, str(v.get("title") or ""), v.get("date"))
    out["branch"] = v.get("branch") or None
    out["deployed_at"] = v.get("deployed_at") or None
    return out


class RateLimited(Exception):
    """GitHub's hourly allowance for this network is used up (fork)."""

    def __init__(self, until: float):
        super().__init__("rate limited")
        self.until = until


#: When GitHub said to wait until (fork): no call is made before then, so a
#: page left open doesn't keep the network's allowance used up.
_blocked_until = 0.0


def github_headers(agent: str = "freeframe-update-check") -> dict:
    """Headers for GitHub's API (fork): with the server's token when it has
    one (5,000 calls an hour instead of 60 for the whole network)."""
    h = {"Accept": "application/vnd.github+json", "User-Agent": agent}
    token = (getattr(settings, "github_token", "") or settings.mac_app_github_token or "").strip()
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def github_get(url: str, agent: str = "freeframe-update-check", timeout: float = 8.0, **kw) -> httpx.Response:
    """GET from GitHub's API, minding its rate limit (fork): after a
    rate-limit answer, RateLimited until GitHub's reset, without asking."""
    global _blocked_until
    now = time.time()
    if now < _blocked_until:
        raise RateLimited(_blocked_until)
    r = httpx.get(url, headers=github_headers(agent), timeout=timeout, **kw)
    if r.status_code in (403, 429) and (r.headers.get("x-ratelimit-remaining") == "0" or "rate limit" in r.text.lower()):
        try:
            reset = float(r.headers.get("x-ratelimit-reset") or 0)
        except ValueError:
            reset = 0
        _blocked_until = reset if reset > now else now + 15 * 60
        raise RateLimited(_blocked_until)
    r.raise_for_status()
    return r


def limit_message(e: RateLimited) -> str:
    mins = max(1, round((e.until - time.time()) / 60))
    return (f"GitHub's hourly limit for this network is used up; checking again in about {mins} min. "
            "Updating still works. A GitHub token (GITHUB_TOKEN) lifts the limit.")


def _get(path: str) -> dict:
    return github_get(f"https://api.github.com/repos/{settings.update_repo}/{path}").json()


def _commit(c: dict) -> dict:
    info = c.get("commit") or {}
    title = str(info.get("message") or "").split("\n", 1)[0]
    date = (info.get("committer") or {}).get("date") or (info.get("author") or {}).get("date")
    return describe(str(c.get("sha") or ""), title, date)


def mainline(commits: list[dict], base: str) -> list[dict]:
    """The commits on the branch's own line (first parents), oldest first,
    from GitHub's compare list. Commits that came in through a merge (a
    sync with the original project) are left out: they were already in."""
    if not commits:
        return []
    by_sha = {str(c.get("sha") or ""): c for c in commits}
    line: list[dict] = []
    c = commits[-1]
    while True:
        line.append(c)
        parents = c.get("parents") or []
        nxt = str((parents[0] or {}).get("sha") or "") if parents else ""
        if nxt and (nxt.startswith(base) or base.startswith(nxt)):
            return list(reversed(line))
        c = by_sha.get(nxt) if nxt else None
        if c is None:
            # The line didn't lead back to the running commit (no parents
            # given, a list GitHub cut short): count them all, as before.
            return list(commits)


def check(refresh: bool = False) -> dict:
    """{current, latest, behind, changes (newest first), checked_at, error}.
    behind is None when it couldn't be told."""
    cur = running()
    key = (cur or {}).get("commit") or "-"
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and not refresh and now - hit[0] < CHECK_EVERY_S:
            return {**hit[1], "current": cur}
    branch = settings.update_branch or "main"
    body: dict = {"current": cur, "latest": None, "behind": None, "changes": [], "branch": branch,
                  "checked_at": datetime.now(timezone.utc).isoformat(), "error": None}
    try:
        if cur:
            data = _get(f"compare/{cur['commit']}...{branch}")
            raw = mainline(data.get("commits") or [], cur["commit"])
            commits = [_commit(c) for c in raw]
            # What the branch itself gained: commits a merge brought along
            # (the original project's, when it's synced) aren't updates here.
            body["behind"] = len(commits) if len(raw) != len(data.get("commits") or []) else int(data.get("ahead_by") or 0)
            body["changes"] = list(reversed(commits))[:30]
            body["latest"] = body["changes"][0] if commits else cur
            if data.get("status") == "diverged":
                body["diverged"] = True
        else:
            body["latest"] = _commit(_get(f"commits/{branch}"))
    except RateLimited as e:
        body["error"] = limit_message(e)
    except (httpx.HTTPError, ValueError) as e:
        status = getattr(getattr(e, "response", None), "status_code", None)
        body["error"] = ("GitHub doesn't know the running commit (a branch that was deleted?)" if status == 404
                         else f"Couldn't reach GitHub ({status})" if status else "Couldn't reach GitHub")
    with _lock:
        # A failed check is retried sooner than a good one is repeated.
        _cache[key] = (now if not body["error"] else now - CHECK_EVERY_S + 60, body)
    return body


# ── how far behind the original project (fork) ─────────────────────────────

_up_cache: dict = {}


def upstream(refresh: bool = False) -> dict:
    """{status, aheadBy (their new commits), behindBy (ours), compareUrl,
    commits (newest 5), overlap, overlapKnown} or {error}. Asked of the fork:
    what does the original's branch have that ours doesn't."""
    now = time.time()
    with _lock:
        hit = _up_cache.get("v")
        if hit and not refresh and now - hit[0] < CHECK_EVERY_S:
            return hit[1]
    owner, _, repo = (settings.upstream_repo or "").partition("/")
    mine = settings.update_branch or "main"
    try:
        data = _get(f"compare/{mine}...{owner}:{repo}:{settings.upstream_branch or 'main'}")
        if not isinstance(data.get("ahead_by"), int):
            raise ValueError("GitHub gave no comparison")
        overlap: list[str] = []
        known = False
        base = (data.get("merge_base_commit") or {}).get("sha")
        if data["ahead_by"] > 0 and base:
            try:
                ours = _get(f"compare/{base}...{mine}")
                theirs = {str(f.get("filename")) for f in data.get("files") or []}
                overlap = sorted(str(f.get("filename")) for f in ours.get("files") or [] if str(f.get("filename")) in theirs)
                known = True
            except (httpx.HTTPError, ValueError, RateLimited):
                pass
        body = {
            "status": data.get("status"), "aheadBy": data["ahead_by"], "behindBy": data.get("behind_by") or 0,
            "compareUrl": data.get("html_url"), "overlap": overlap, "overlapKnown": known,
            "commits": [{"sha": str(c.get("sha") or "")[:7],
                         "message": str((c.get("commit") or {}).get("message") or "").split("\n", 1)[0]}
                        for c in list(reversed(data.get("commits") or []))[:5]],
        }
    except RateLimited as e:
        body = {"error": limit_message(e)}
    except (httpx.HTTPError, ValueError) as e:
        status = getattr(getattr(e, "response", None), "status_code", None)
        body = {"error": f"Couldn't ask GitHub ({status})" if status else "Couldn't reach GitHub"}
    with _lock:
        # A failed check is tried again after a minute, not on every look.
        _up_cache["v"] = (now if "error" not in body else now - CHECK_EVERY_S + 60, body)
    return body


#: Redis key with the commit the NAS runs (fork). The Mac Studio's worker
#: reads it (workers/mac-transcoder/follow-nas.sh) and switches to the image
#: built from the same commit, so both run the same code.
DEPLOYED_KEY = "deploy:commit"


def publish_running() -> None:
    """Say in Redis which commit this server runs. Never raises."""
    try:
        sha = (running() or {}).get("commit")
        if not sha:
            return
        from .redis_service import get_redis

        get_redis().set(DEPLOYED_KEY, str(sha))
    except Exception:  # noqa: BLE001 - only a convenience for other workers
        pass


def keep_publishing(every: float = 60.0) -> None:
    """publish_running every minute, for good (a daemon thread): nas-update.sh
    writes version.json after the API has restarted, and Redis may restart."""
    import threading
    import time

    def loop() -> None:
        while True:
            publish_running()
            time.sleep(every)

    threading.Thread(target=loop, name="publish-version", daemon=True).start()
