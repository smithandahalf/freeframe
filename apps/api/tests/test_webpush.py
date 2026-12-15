"""Web Push encryption and signing (fork): decrypted here as a browser would."""
import json

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from apps.api.services import webpush as wp


def _hk(salt, ikm, info, n):
    return HKDF(algorithm=hashes.SHA256(), length=n, salt=salt, info=info).derive(ikm)


def test_a_browser_can_read_it():
    ua = ec.generate_private_key(ec.SECP256R1())
    ua_raw = wp._raw_public(ua.public_key())
    auth = b"0123456789abcdef"
    msg = wp.encrypt(b'{"title":"hi"}', wp.b64u(ua_raw), wp.b64u(auth))
    salt, rs, idlen = msg[:16], int.from_bytes(msg[16:20], "big"), msg[20]
    assert rs == 4096 and idlen == 65
    as_raw, ct = msg[21:21 + idlen], msg[21 + idlen:]
    shared = ua.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_raw))
    ikm = _hk(auth, shared, b"WebPush: info\x00" + ua_raw + as_raw, 32)
    cek = _hk(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hk(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    plain = AESGCM(cek).decrypt(nonce, ct, None)
    assert plain == b'{"title":"hi"}\x02'


def test_the_signature_checks_out():
    pem, pub = wp.new_keys()
    h = wp.vapid_header("https://web.push.apple.com/abc", pem, pub, "mailto:a@b.c")
    token = h.split("t=")[1].split(",")[0]
    head, body, sig = token.split(".")
    claims = json.loads(wp.unb64u(body))
    assert claims["aud"] == "https://web.push.apple.com" and claims["sub"] == "mailto:a@b.c"
    raw = wp.unb64u(sig)
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), wp.unb64u(pub))
    key.verify(encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")),
               f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))


def test_matches_the_rfc_8291_example():
    d = int.from_bytes(wp.unb64u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big")
    out = wp.encrypt(b"When I grow up, I want to be a watermelon",
                     "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
                     "BTBZMqHH6r4Tts7J_aSIgg", salt=wp.unb64u("DGv6ra1nlYgDCS1FRnbzlw"),
                     sender=ec.derive_private_key(d, ec.SECP256R1()))
    assert wp.b64u(out) == (
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl"
        "7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")
