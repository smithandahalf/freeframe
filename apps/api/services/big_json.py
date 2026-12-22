"""Large answers, sent quickly (fork).

A cut's lists run to hundreds of KB of plain numbers and names. FastAPI walks
every one of them to see whether it needs converting before writing the JSON;
only the odd id or date does. And nothing between here and the browser
compresses them."""
import gzip
import json

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import Response


def takes_gzip(accept: str | None) -> bool:
    """Whether an Accept-Encoding header allows gzip (RFC 9110, 12.5.3):
    named (or its old name), or covered by *, and not at q=0. No header is no
    promise that it can be read, so no."""
    named = anything = None
    for part in (accept or "").split(","):
        coding, *params = (x.strip() for x in part.lower().split(";"))
        q = 1.0
        for p in params:
            key, _, value = p.partition("=")
            if key.strip() == "q":
                try:
                    q = float(value.strip())
                except ValueError:
                    q = 0.0
        if coding in ("gzip", "x-gzip"):
            named = max(named or 0.0, q)
        elif coding == "*":
            anything = q
    return ((anything or 0.0) if named is None else named) > 0


def big_json(payload, request: Request | None = None) -> Response:
    body = json.dumps(payload, default=jsonable_encoder, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    headers = {"Vary": "Accept-Encoding"}
    if request is not None and len(body) > 2048 and takes_gzip(request.headers.get("accept-encoding")):
        body = gzip.compress(body, compresslevel=4)
        headers["Content-Encoding"] = "gzip"
    return Response(body, media_type="application/json", headers=headers)
