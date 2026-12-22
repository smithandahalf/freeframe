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


def big_json(payload, request: Request | None = None) -> Response:
    body = json.dumps(payload, default=jsonable_encoder, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    headers = {"Vary": "Accept-Encoding"}
    if request is not None and len(body) > 2048 and "gzip" in request.headers.get("accept-encoding", "").lower():
        body = gzip.compress(body, compresslevel=4)
        headers["Content-Encoding"] = "gzip"
    return Response(body, media_type="application/json", headers=headers)
