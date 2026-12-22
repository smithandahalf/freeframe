"""Presigned GET URLs for many keys at once (fork).

boto3 takes the better part of a millisecond per URL on the NAS, nearly all of
it building and tearing down a request object; the signature itself is three
hashes. A film's playlist names thousands of segments, so signing them one by
one took seconds of every opening.

Here boto3 signs the first key, and the others are derived from that URL: the
same address, credentials, date and lifetime, another path, a signature of its
own. Everything about the address (Tailscale or local, path or virtual-host
style, region) is therefore boto3's choice, not repeated here.

It checks itself: the signature it computes for the first key must be the one
boto3 made. If it isn't, for any reason, nothing is derived (None) and the
caller signs each with boto3 as before. AWS documents the calculation as
"Authenticating Requests: Using Query Parameters (AWS Signature Version 4)".

No imports from the app, so it can be measured on its own
(scripts/bench_playlist.py).
"""
import hashlib
import hmac
from collections.abc import Sequence
from urllib.parse import parse_qs, quote, urlsplit

_SIG = "&X-Amz-Signature="


def _host(url) -> str:
    host = (url.hostname or "").lower()
    if ":" in host:
        host = f"[{host}]"
    default = {"http": 80, "https": 443}.get(url.scheme)
    return f"{host}:{url.port}" if url.port and url.port != default else host


def derive_get_urls(signed_url: str, signed_key: str, keys: Sequence[str], secret_key: str) -> list[str] | None:
    """URLs for `keys`, as `signed_url` is for `signed_key`; None if they can't be made for certain."""
    try:
        head, sep, signature = signed_url.partition(_SIG)
        if not sep or "&" in signature or not secret_key:
            return None
        url = urlsplit(head)
        params = parse_qs(url.query, strict_parsing=True)
        if params.get("X-Amz-Algorithm") != ["AWS4-HMAC-SHA256"] or params.get("X-Amz-SignedHeaders") != ["host"]:
            return None
        encoded = quote(signed_key, safe="/~")
        if not url.path.endswith("/" + encoded):
            return None
        root = url.path[: -len(encoded)]
        origin = f"{url.scheme}://{url.netloc}"

        amz_date = params["X-Amz-Date"][0]
        scope = params["X-Amz-Credential"][0].split("/", 1)[1]
        day, region, service, terminator = scope.split("/")
        key = f"AWS4{secret_key}".encode()
        for part in (day, region, service, terminator):
            key = hmac.digest(key, part.encode(), "sha256")

        query = "&".join(sorted(url.query.split("&")))
        tail = f"\n{query}\nhost:{_host(url)}\n\nhost\nUNSIGNED-PAYLOAD".encode()
        prefix = f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n".encode()

        def sign(path: str) -> str:
            canonical = hashlib.sha256(b"GET\n" + path.encode() + tail).hexdigest()
            return hmac.digest(key, prefix + canonical.encode(), "sha256").hex()

        if not hmac.compare_digest(sign(url.path), signature):
            return None
        after = f"?{url.query}{_SIG}"
        out = []
        for k in keys:
            path = root + quote(k, safe="/~")
            out.append(f"{origin}{path}{after}{sign(path)}")
        return out
    except (KeyError, IndexError, ValueError, TypeError, AttributeError):
        return None
