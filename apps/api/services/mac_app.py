"""The newest Review for Mac build (fork), for a download link on the server.

GitHub Actions builds the app on every change to it (the "Mac app"
workflow) and keeps Review.dmg as a "Review-mac" artifact on the run. Anyone
can see which build is newest; downloading it takes a GitHub token, so with
MAC_APP_GITHUB_TOKEN set (read access to Actions on the repository) the
server fetches the newest one once, keeps it in storage and hands out a
link. Without a token the link is the run's page on GitHub.
"""
from __future__ import annotations

import io
import threading
import time
import zipfile

import httpx

from .fork_version import RateLimited

from ..config import settings

ARTIFACT = "Review-mac"
CHECK_EVERY_S = 10 * 60
_cache: dict = {}
_lock = threading.Lock()


def _gh(path: str, token: str = "") -> dict:
    """GitHub's API with the server's token and its rate limit minded (fork,
    services/fork_version.github_get); `token` is kept for callers."""
    from .fork_version import github_get

    return github_get(f"https://api.github.com/repos/{settings.update_repo}/{path}", agent="freeframe-mac-app",
                      timeout=10.0).json()


def newest() -> dict | None:
    """{artifact_id, run_id, version, built_at, page} of the newest build on
    the update branch (cached ten minutes), or None."""
    now = time.time()
    with _lock:
        if _cache.get("at") and now - _cache["at"] < CHECK_EVERY_S:
            return _cache.get("value")
    token = (settings.mac_app_github_token or "").strip()
    branch = settings.mac_app_update_branch or settings.update_branch or "main"
    value = None
    try:
        arts = _gh(f"actions/artifacts?name={ARTIFACT}&per_page=30", token).get("artifacts") or []
        arts = [a for a in arts if not a.get("expired") and (a.get("workflow_run") or {}).get("head_branch") == branch]
        arts.sort(key=lambda a: a.get("created_at") or "", reverse=True)
        if arts:
            a = arts[0]
            run_id = (a.get("workflow_run") or {}).get("id")
            run = _gh(f"actions/runs/{run_id}", token) if run_id else {}
            value = {
                "artifact_id": a["id"], "run_id": run_id,
                "version": f"1.0.{run.get('run_number')}" if run.get("run_number") else None,
                "built_at": a.get("created_at"),
                "page": run.get("html_url") or f"https://github.com/{settings.update_repo}/actions",
            }
    except (httpx.HTTPError, ValueError, KeyError, RateLimited):
        value = _cache.get("value")  # keep the last answer through a hiccup
    with _lock:
        _cache.update(at=now, value=value)
    return value


def _key(n: dict) -> str:
    return f"apps/mac/Review-{n['version'] or n['artifact_id']}.dmg"


def download_url(n: dict) -> str | None:
    """A link to Review.dmg for build `n`: fetched from GitHub the first
    time and kept in storage. None without a token."""
    from .s3_service import generate_presigned_get_url, head_object_size, put_object

    token = (settings.mac_app_github_token or "").strip()
    key = _key(n)
    try:
        have = head_object_size(key)
    except Exception:  # noqa: BLE001
        have = None
    if not have:
        if not token:
            return None
        r = httpx.get(f"https://api.github.com/repos/{settings.update_repo}/actions/artifacts/{n['artifact_id']}/zip",
                      headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                               "User-Agent": "freeframe-mac-app"},
                      timeout=60.0, follow_redirects=True)
        r.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(r.content)) as z:
            name = next((x for x in z.namelist() if x.lower().endswith(".dmg")), None)
            if name is None:
                return None
            put_object(key, z.read(name), content_type="application/x-apple-diskimage")
    return generate_presigned_get_url(key, download_filename=f"Review {n['version'] or ''}.dmg".replace(" .dmg", ".dmg"))
