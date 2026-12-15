"""Web Push, sent straight from this server (fork): no third-party service.

The browser's push service (Apple's, Google's, Mozilla's) carries each
message; this module encrypts it for the device (RFC 8291, aes128gcm) and
signs the request with the server's own key pair (VAPID, RFC 8292). Only
`cryptography` and `httpx` are used.
"""
from __future__ import annotations

import base64
import json
import os
import time
from typing import Optional
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _hkdf(salt: bytes, ikm: bytes, info: bytes, n: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=n, salt=salt, info=info).derive(ikm)


def _raw_public(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


# ── the server's key pair ───────────────────────────────────────────────────


def new_keys() -> tuple[str, str]:
    """(private key PEM, public key for browsers as base64url)."""
    k = ec.generate_private_key(ec.SECP256R1())
    pem = k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                          serialization.NoEncryption()).decode()
    return pem, b64u(_raw_public(k.public_key()))


def _private(pem: str) -> ec.EllipticCurvePrivateKey:
    k = serialization.load_pem_private_key(pem.encode(), password=None)
    assert isinstance(k, ec.EllipticCurvePrivateKey)
    return k


def vapid_header(endpoint: str, pem: str, public_b64: str, subject: str) -> str:
    parts = urlsplit(endpoint)
    claims = {"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + 12 * 3600, "sub": subject}
    head = b64u(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    body = b64u(json.dumps(claims, separators=(",", ":")).encode())
    signing = f"{head}.{body}".encode()
    r, s = decode_dss_signature(_private(pem).sign(signing, ec.ECDSA(hashes.SHA256())))
    sig = b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    return f"vapid t={head}.{body}.{sig}, k={public_b64}"


# ── the message ─────────────────────────────────────────────────────────────


def encrypt(payload: bytes, p256dh: str, auth: str, salt: Optional[bytes] = None,
            sender: Optional[ec.EllipticCurvePrivateKey] = None) -> bytes:
    """`payload` encrypted for one device (one record, aes128gcm)."""
    ua_raw = unb64u(p256dh)
    ua = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_raw)
    secret = unb64u(auth)
    me = sender or ec.generate_private_key(ec.SECP256R1())
    me_raw = _raw_public(me.public_key())
    shared = me.exchange(ec.ECDH(), ua)
    ikm = _hkdf(secret, shared, b"WebPush: info\x00" + ua_raw + me_raw, 32)
    salt = salt or os.urandom(16)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    body = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    return salt + (4096).to_bytes(4, "big") + bytes([len(me_raw)]) + me_raw + body


def send(endpoint: str, p256dh: str, auth: str, data: dict, pem: str, public_b64: str, subject: str,
         ttl: int = 86400, urgency: str = "high", topic: Optional[str] = None) -> int:
    """POST one message; the push service's status code (201 sent; 404 or
    410: the device unsubscribed)."""
    import httpx

    body = encrypt(json.dumps(data, separators=(",", ":")).encode()[:3800], p256dh, auth)
    headers = {
        "Authorization": vapid_header(endpoint, pem, public_b64, subject),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(ttl),
        "Urgency": urgency,
    }
    if topic:  # a newer message with the same topic replaces one not yet delivered
        headers["Topic"] = "".join(c for c in topic if c.isalnum() or c in "-_")[:32]
    r = httpx.post(endpoint, content=body, headers=headers, timeout=20)
    return r.status_code
