"""HLS proxy for secure video streaming.

Rewrites m3u8 manifests so that:
- Variant playlist URLs go through this proxy (with token auth)
- Segment (.ts) URLs become presigned S3 URLs (direct to S3)

This eliminates the need for a public bucket policy on processed/*.
"""

import hashlib
import logging
import posixpath
import re
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from ..config import settings
from ..services.playlist_cache import playlists
from ..services.presign_batch import derive_get_urls
from ..services.s3_service import generate_presigned_get_url, get_s3_client

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stream", tags=["streaming"])


def create_hls_token(s3_prefix: str, expires_hours: int = 24) -> str:
    """Create a short-lived JWT for HLS proxy access."""
    payload = {
        "sub": "hls",
        "pfx": s3_prefix,
        "exp": datetime.now(timezone.utc) + timedelta(hours=expires_hours),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


# The longest a segment URL is signed for: the lifetime create_hls_token gives a token.
SEGMENT_URL_MAX_SECONDS = 86400


def _decode_hls_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    if payload.get("sub") != "hls":
        raise HTTPException(status_code=403, detail="Invalid token type")
    return payload


def _verify_hls_token(token: str) -> str:
    """Verify HLS token and return s3_prefix."""
    return _decode_hls_token(token)["pfx"]


def _segment_url_lifetime(payload: dict) -> int:
    """Seconds a segment URL signed now may live: what is left of the token, never
    more. The proxy checks only the token, so a segment URL that outlived it would
    keep video playing past the token's expiry -- after access to the asset ended."""
    exp = payload.get("exp")
    if exp is None:
        return SEGMENT_URL_MAX_SECONDS
    remaining = int(exp - datetime.now(timezone.utc).timestamp())
    return max(1, min(SEGMENT_URL_MAX_SECONDS, remaining))


def _sign_all(keys: list[str], expires_in: int, first: str | None = None) -> list[str]:
    """A signed URL for each key: the first by boto3, the rest derived from it
    (services/presign_batch), or by boto3 too where they can't be."""
    if not keys:
        return []
    first = first or generate_presigned_get_url(keys[0], expires_in=expires_in)
    rest = keys[1:]
    if not rest:
        return [first]
    derived = derive_get_urls(first, keys[0], rest, settings.s3_secret_key)
    if derived is None:
        derived = [generate_presigned_get_url(k, expires_in=expires_in) for k in rest]
    return [first, *derived]


def _signed_references(content: str, s3_prefix: str, manifest_path: str) -> dict[int, tuple[str, str]]:
    """Line number -> (the reference as written, its storage key), for what is
    signed: segments, and an fMP4 init segment (EXT-X-MAP)."""
    manifest_dir = posixpath.dirname(manifest_path)
    refs: dict[int, tuple[str, str]] = {}
    for i, line in enumerate(content.split("\n")):
        stripped = line.strip()
        ref = None
        # fMP4 (fork): the init segment is named in a tag, not on a line
        # of its own; it's signed like a segment.
        if stripped.startswith("#EXT-X-MAP:"):
            m = re.search(r'URI="([^"]+)"', stripped)
            if m and not m.group(1).startswith(("http://", "https://")):
                ref = m.group(1)
        elif stripped and not stripped.startswith("#") and stripped.endswith((".ts", ".m4s")):
            ref = stripped
        if ref is not None:
            key = f"{manifest_dir}/{ref}" if manifest_dir else ref
            refs[i] = (ref, f"{s3_prefix}/{key}")
    return refs


def _rewrite_manifest(
    content: str,
    s3_prefix: str,
    manifest_path: str,
    token: str,
    segment_expires_in: int = SEGMENT_URL_MAX_SECONDS,
    first_signed: str | None = None,
) -> str:
    """Rewrite URLs in an m3u8 manifest.

    - .m3u8 references -> proxy URLs with token (appended as query param)
    - .ts / .m4s references, and an fMP4 init segment (EXT-X-MAP) -> presigned S3 URLs,
      signed for what is left of the token, so pause-and-resume works for as
      long as the token does and no longer
    """
    manifest_dir = posixpath.dirname(manifest_path)
    refs = _signed_references(content, s3_prefix, manifest_path)
    signed = dict(zip(refs, _sign_all([key for _, key in refs.values()], segment_expires_in, first_signed)))
    result = []

    for i, line in enumerate(content.split("\n")):
        stripped = line.strip()
        if i in refs:
            ref = refs[i][0]
            result.append(stripped.replace(f'URI="{ref}"', f'URI="{signed[i]}"') if stripped.startswith("#") else signed[i])
        elif stripped and not stripped.startswith("#") and stripped.endswith(".m3u8"):
            # Variant playlist -> proxy URL with token
            relative = f"{manifest_dir}/{stripped}" if manifest_dir else stripped
            result.append(f"{relative}?token={token}")
        else:
            # Comments/tags, empty lines, anything else
            result.append(line)

    return "\n".join(result)


def _rewritten(content: str, s3_prefix: str, path: str, token: str, payload: dict) -> bytes:
    """The rewritten manifest, from the cache where that's right for this viewer.

    The caller has checked the token. A manifest naming other playlists has the
    token in it and is never kept.
    """
    lifetime = _segment_url_lifetime(payload)
    refs = _signed_references(content, s3_prefix, path)
    exp = payload.get("exp")
    if exp is None or len(refs) < 2 or ".m3u8" in content:
        return _rewrite_manifest(content, s3_prefix, path, token, lifetime).encode("utf-8")

    # Signed by boto3 for this request: which storage address and credentials
    # it's for is read from it, so they're part of the key.
    key = next(iter(refs.values()))[1]
    first = generate_presigned_get_url(key, expires_in=lifetime)
    address, _, query = first.partition("?")
    credential = re.search(r"X-Amz-Credential=([^&]+?)%2F\d{8}%2F", query)
    if not credential:
        return _rewrite_manifest(content, s3_prefix, path, token, lifetime, first).encode("utf-8")
    cache_key = (address, credential.group(1), s3_prefix, path, hashlib.sha256(content.encode("utf-8")).digest())

    def make() -> tuple[bytes, int | None]:
        # Signed afresh: a wait for another request's turn may have passed.
        left = _segment_url_lifetime(payload)
        signed = generate_presigned_get_url(key, expires_in=left)
        ends, date = _ends_at(signed)
        if ends > exp:  # the second turned over between the two lines above
            left = max(1, left - int(ends - exp))
            signed = generate_presigned_get_url(key, expires_in=left)
            ends, date = _ends_at(signed)
        body = _rewrite_manifest(content, s3_prefix, path, token, left, signed).encode("utf-8")
        # Kept only when every URL ends together (signed as one batch).
        together = ends <= exp and body.count(f"X-Amz-Date={date}&".encode()) == len(refs)
        return body, ends if together else None

    return playlists.get(cache_key, int(exp), make)


def _ends_at(signed_url: str) -> tuple[int, str]:
    """When a presigned URL stops working (epoch seconds), and its X-Amz-Date."""
    date = re.search(r"X-Amz-Date=(\d{8}T\d{6}Z)", signed_url).group(1)
    seconds = int(re.search(r"X-Amz-Expires=(\d+)", signed_url).group(1))
    start = datetime.strptime(date, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    return int(start.timestamp()) + seconds, date


@router.get("/hls/{path:path}")
def hls_proxy(path: str, token: str = Query(...)):
    """Proxy HLS manifests with URL rewriting for secure streaming."""
    payload = _decode_hls_token(token)
    s3_prefix = payload["pfx"]

    # Only proxy m3u8 manifests
    if not path.endswith(".m3u8"):
        raise HTTPException(status_code=400, detail="Only .m3u8 files are proxied")

    # Prevent directory traversal
    normalised = posixpath.normpath(path)
    if normalised.startswith("..") or normalised.startswith("/"):
        raise HTTPException(status_code=400, detail="Invalid path")

    # Defense-in-depth: verify resolved key stays within the token's prefix
    s3_key = f"{s3_prefix}/{normalised}"
    if not s3_key.startswith(s3_prefix + "/"):
        raise HTTPException(status_code=400, detail="Invalid path")

    # Fetch manifest from S3
    s3 = get_s3_client()
    try:
        obj = s3.get_object(Bucket=settings.s3_bucket, Key=s3_key)
        content = obj["Body"].read().decode("utf-8")
    except s3.exceptions.NoSuchKey:
        raise HTTPException(status_code=404, detail="Manifest not found")
    except Exception as e:
        logger.error("Failed to fetch HLS manifest %s: %s", s3_key, e)
        raise HTTPException(status_code=404, detail="Manifest not found")

    # The token was checked above, before any of this; and the manifest was read
    # from storage just now, so a stream that's gone is a 404 here too.
    return Response(
        content=_rewritten(content, s3_prefix, normalised, token, payload),
        media_type="application/vnd.apple.mpegurl",
        headers={"Cache-Control": "no-cache"},
    )
