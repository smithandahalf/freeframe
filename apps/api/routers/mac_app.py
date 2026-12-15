"""Review for Mac downloads (fork). GET /mac-app: the newest build."""
from fastapi import APIRouter, Depends, HTTPException
import httpx

from ..middleware.auth import get_current_user
from ..models.user import User
from ..services import mac_app

router = APIRouter(tags=["mac-app"])


@router.get("/mac-app")
def newest_mac_app(current_user: User = Depends(get_current_user)):
    """{version, built_at, download (a link to Review.dmg, or null), page}."""
    n = mac_app.newest()
    if n is None:
        raise HTTPException(status_code=404, detail="No Mac app build found yet")
    try:
        url = mac_app.download_url(n)
    except (httpx.HTTPError, ValueError, OSError):
        url = None
    return {"version": n["version"], "built_at": n["built_at"], "download": url, "page": n["page"]}
