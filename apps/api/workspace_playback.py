"""Private Workspace playback. Never redirect the player to object storage."""
import re
import time
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from sqlalchemy.orm import Session

from apps.api.config import settings
from apps.api.database import get_db
from apps.api.middleware.auth import bearer_scheme, get_current_user
from apps.api.models.asset import AssetType
from apps.api.models.user import User, UserStatus
from apps.api.routers.assets import _ready_media_file
from apps.api.services.auth_service import decode_token, get_user_by_id
from apps.api.services.s3_service import get_s3_client

router = APIRouter(prefix="/playback")
LIFETIME = 300
AUD = "workspace-playback"
NO_STORE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
VARIANT = r"[a-zA-Z0-9_-]+/playlist\.m3u8"
SEGMENT = r"(?:seg_\d+\.(?:m4s|ts)|init(?:_\d+)?\.mp4)"


def _movie(db, asset, version, user):
    obj, media = _ready_media_file(db, asset, version, user)
    if obj.asset_type != AssetType.video or not media.s3_key_processed:
        raise HTTPException(404)
    return media


@router.post("/{asset}/{version}/lease")
def issue(asset: UUID, version: UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user),
          auth=Depends(bearer_scheme)):
    # A prior access token must not renew a revoked playback session.
    claims = decode_token(auth.credentials)
    if not claims or claims.get("ver", 1) != user.token_version:
        raise HTTPException(401)
    media = _movie(db, asset, version, user)
    claims = dict(aud=AUD, revision=user.token_version, sub=str(user.id), asset=str(asset), version=str(version),
                  exp=int(time.time()) + LIFETIME)
    ticket = jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    return JSONResponse({"mp4": bool(media.s3_key_download)}, headers={**NO_STORE, "X-Playback-Ticket": ticket})


def _authorize(ticket, asset, version, db):
    try:
        data = jwt.decode(ticket, settings.jwt_secret, algorithms=[settings.jwt_algorithm],
                          audience=AUD, options={"require": ["exp", "sub", "aud"]})
        uid = UUID(data["sub"])
    except (jwt.InvalidTokenError, KeyError, ValueError, TypeError):
        raise HTTPException(401) from None
    if data.get("asset") != str(asset) or data.get("version") != str(version):
        raise HTTPException(403)
    user = get_user_by_id(db, uid)
    if not user or user.status == UserStatus.deactivated or data.get("revision") != user.token_version:
        raise HTTPException(403)
    return _movie(db, asset, version, user)


def _manifest(blob, master):
    # Permit only the relative references emitted by FreeFrame's encoder.
    for line in blob.decode().splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#"):
            if "URI" in line.upper() and not re.fullmatch(r'#EXT-X-MAP:URI="init(?:_\d+)?\.mp4"', line):
                raise HTTPException(502)
        elif not re.fullmatch(VARIANT if master else SEGMENT, line):
            raise HTTPException(502)
    return blob


@router.api_route("/{asset}/{version}/{path:path}", methods=["GET", "HEAD"])
def media(request: Request, asset: UUID, version: UUID, path: str,
          x_playback_ticket: str = Header(""), db: Session = Depends(get_db)):
    item = _authorize(x_playback_ticket, asset, version, db)
    manifest = path == "master.m3u8" or bool(re.fullmatch(VARIANT, path))
    if path == "shot.mp4":
        key = item.s3_key_download
        if not key or key == item.s3_key_raw:
            raise HTTPException(404)
    elif manifest or re.fullmatch(r"[a-zA-Z0-9_-]+/" + SEGMENT, path):
        key = item.s3_key_processed.rstrip("/") + "/" + path
    else:
        raise HTTPException(404)
    db.close()  # Release the connection before streaming long byte ranges.
    args = dict(Bucket=settings.s3_bucket, Key=key)
    byte_range = request.headers.get("range")
    if byte_range and not manifest:
        if not re.fullmatch(r"bytes=(?:\d{1,18}-\d{0,18}|-\d{1,18})", byte_range):
            raise HTTPException(416)
        args["Range"] = byte_range
    try:
        s3 = get_s3_client()
        obj = s3.head_object(**args) if request.method == "HEAD" else s3.get_object(**args)
    except Exception as exc:
        code = getattr(exc, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
        raise HTTPException(code if code in (404, 416) else 502) from None
    headers = {**NO_STORE, "Accept-Ranges": "bytes", "Content-Length": str(obj["ContentLength"])}
    if obj.get("ContentRange"):
        headers["Content-Range"] = obj["ContentRange"]
    status = 206 if obj.get("ContentRange") else 200
    kind = "application/vnd.apple.mpegurl" if manifest else ("video/mp2t" if path.endswith(".ts") else "video/mp4")
    if request.method == "HEAD":
        return Response(headers=headers, status_code=status, media_type=kind)
    body = obj["Body"]
    if manifest:
        try:
            return Response(_manifest(body.read(), path == "master.m3u8"), headers=headers, media_type=kind)
        finally:
            body.close()

    def chunks():
        try:
            yield from body.iter_chunks(chunk_size=256 * 1024)
        finally:
            body.close()
    return StreamingResponse(chunks(), status_code=status, headers=headers, media_type=kind)
