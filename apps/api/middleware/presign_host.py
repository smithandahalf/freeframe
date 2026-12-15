"""Presigned storage URLs follow the address the page was opened at (fork):
see settings.s3_public_endpoints_by_host. A plain ASGI middleware, so the
choice holds for the whole request, streaming responses included."""
from __future__ import annotations

from ..config import settings
from ..services import s3_service


class PresignHostMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or not settings.s3_public_endpoints_by_host:
            await self.app(scope, receive, send)
            return
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
        host = headers.get("x-forwarded-host") or headers.get("host")
        token = s3_service.use_endpoint_for_request(host)
        try:
            await self.app(scope, receive, send)
        finally:
            s3_service.reset_endpoint(token)
