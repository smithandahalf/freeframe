"""The sound effects library (fork): reading a folder of sound files into an
index, what each file says about itself, waveforms and trimmed copies.

The library is a folder on the server (settings.sfx_library_path, a NAS
share mounted read-only into the API and the maintenance worker). Nothing in
it is ever written; trimmed copies go to a temporary file.

What a file says about itself, best first:
  * iXML (<USER><DESCRIPTION>, CATEGORY, SUBCATEGORY, KEYWORDS, FXNAME), where
    Soundminer, Basehead and most commercial libraries put it;
  * the BWF description (bext), then RIFF INFO comments and names;
  * for MP3, FLAC, AIFF and the rest, their tags (via ffprobe);
  * a UCS-style name, "DOORWood_Creak Slow_ABC_Lib.wav": category DOOR,
    subcategory Wood, name "Creak Slow".
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import struct
import subprocess
import time
import xml.etree.ElementTree as ET
from typing import Iterator, Optional

AUDIO_EXTS = {"wav", "wave", "bwf", "aif", "aiff", "aifc", "mp3", "flac", "ogg", "m4a", "caf", "w64"}
#: What a browser plays as is; the rest are converted for previews.
PLAYABLE = {"wav", "wave", "bwf", "mp3", "flac", "ogg", "m4a"}


# ── What a file says about itself ──────────────────────────────────────────


def _txt(b: bytes) -> str:
    s = b.split(b"\x00", 1)[0]
    for enc in ("utf-8", "latin-1"):
        try:
            return s.decode(enc).strip()
        except UnicodeDecodeError:
            continue
    return ""


def _ixml(raw: bytes) -> dict:
    out: dict = {}
    try:
        root = ET.fromstring(_txt(raw) or raw.decode("utf-8", "ignore"))
    except ET.ParseError:
        return out

    def first(*paths: str) -> str:
        for p in paths:
            el = root.find(p)
            if el is not None and (el.text or "").strip():
                return el.text.strip()
        return ""

    out["description"] = first("USER/DESCRIPTION", "BEXT/BWF_DESCRIPTION", "NOTE")
    out["category"] = first("USER/CATEGORY", "USER/CATEGORYFULL")
    out["subcategory"] = first("USER/SUBCATEGORY")
    out["keywords"] = first("USER/KEYWORDS")
    out["fx_name"] = first("USER/FXNAME", "USER/TRACKTITLE")
    out["library"] = first("USER/LIBRARY", "PROJECT")
    return {k: v for k, v in out.items() if v}


def read_wav(path: str) -> dict:
    """Format and metadata of a WAV/BWF, from its chunks (fast: no decoding)."""
    out: dict = {}
    with open(path, "rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] not in (b"RIFF", b"RF64") or head[8:12] != b"WAVE":
            return out
        data_size = None
        byte_rate = None
        size64 = None
        while True:
            h = f.read(8)
            if len(h) < 8:
                break
            cid, size = h[:4], struct.unpack("<I", h[4:])[0]
            if cid == b"ds64":
                body = f.read(size)
                if len(body) >= 16:
                    size64 = struct.unpack("<Q", body[8:16])[0]
            elif cid == b"fmt ":
                body = f.read(size)
                if len(body) >= 16:
                    _fmt, ch, sr, br, _align, bits = struct.unpack("<HHIIHH", body[:16])
                    out.update(channels=ch, sample_rate=sr, bits=bits)
                    byte_rate = br
            elif cid == b"data":
                data_size = size64 if (size == 0xFFFFFFFF and size64) else size
                f.seek(size, 1)
            elif cid == b"bext" and size <= 1 << 20:
                body = f.read(size)
                desc = _txt(body[:256])
                if desc:
                    out.setdefault("bext", desc)
            elif cid == b"iXML" and size <= 4 << 20:
                out["ixml"] = _ixml(f.read(size))
            elif cid == b"LIST" and size <= 1 << 20:
                body = f.read(size)
                if body[:4] == b"INFO":
                    i = 4
                    while i + 8 <= len(body):
                        sub, n = body[i:i + 4], struct.unpack("<I", body[i + 4:i + 8])[0]
                        val = _txt(body[i + 8:i + 8 + n])
                        if val:
                            out.setdefault({b"ICMT": "info_comment", b"INAM": "info_name", b"IKEY": "info_keywords",
                                            b"IGNR": "info_genre", b"ISBJ": "info_subject"}.get(sub, "_"), val)
                        i += 8 + n + (n & 1)
            else:
                f.seek(size, 1)
            if size & 1:
                f.seek(1, 1)
        if data_size is not None and byte_rate:
            out["duration"] = data_size / byte_rate
    return out


def probe(path: str) -> dict:
    """Format and tags of anything else, via ffprobe."""
    try:
        r = subprocess.run(["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path],
                           capture_output=True, timeout=20)
        info = json.loads(r.stdout or b"{}")
    except (subprocess.SubprocessError, ValueError, OSError):
        return {}
    fmt = info.get("format") or {}
    st = next((s for s in info.get("streams") or [] if s.get("codec_type") == "audio"), {})
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    out: dict = {}
    try:
        out["duration"] = float(fmt.get("duration")) if fmt.get("duration") else None
        out["sample_rate"] = int(st["sample_rate"]) if st.get("sample_rate") else None
        out["channels"] = int(st["channels"]) if st.get("channels") else None
        bits = st.get("bits_per_raw_sample") or st.get("bits_per_sample")
        out["bits"] = int(bits) if bits and int(bits) else None
    except (TypeError, ValueError):
        pass
    out["info_comment"] = tags.get("comment") or tags.get("description") or ""
    out["info_name"] = tags.get("title") or ""
    out["info_genre"] = tags.get("genre") or ""
    out["info_keywords"] = tags.get("keywords") or ""
    return out


# A UCS CatID is a category and a subcategory run together, "DOORWood",
# "AMBForst", "UIBeep". An all-capitals first word on its own ("HK_G36_…",
# "FN_P90_…", "AMB_…") is a maker's or library's prefix, not a category.
_UCS = re.compile(r"^([A-Z]{2,})([A-Z][a-z][A-Za-z]*)$")


def ucs(stem: str) -> dict:
    """A UCS-style name: CatID_FXName_CreatorID_SourceID[_UserData]."""
    parts = stem.split("_")
    if len(parts) < 3:
        return {}
    m = _UCS.match(parts[0])
    if not m:
        return {}
    cat, sub = m.group(1), m.group(2) or ""
    return {"category": cat, "subcategory": sub, "fx_name": parts[1].strip(), "creator": parts[2].strip(),
            "source": parts[3].strip() if len(parts) > 3 else ""}


def describe(path: str, rel_path: str) -> dict:
    """Everything the index keeps about one file."""
    name = os.path.basename(rel_path)
    stem, _, ext = name.rpartition(".")
    ext = ext.lower()
    raw = read_wav(path) if ext in ("wav", "wave", "bwf") else {}
    if not raw.get("duration"):
        raw = {**probe(path), **{k: v for k, v in raw.items() if v}}
    ix = raw.get("ixml") or {}
    u = ucs(stem)
    parts = rel_path.split("/")
    description = ix.get("description") or raw.get("bext") or raw.get("info_comment") or raw.get("info_subject") or ""
    fx_name = ix.get("fx_name") or u.get("fx_name") or raw.get("info_name") or ""
    if fx_name and fx_name.lower() not in description.lower():
        description = f"{fx_name}. {description}".strip(". ").strip() if description else fx_name
    keywords = " ".join(x for x in (ix.get("keywords"), raw.get("info_keywords"), raw.get("info_genre"),
                                    u.get("creator"), u.get("source")) if x)
    return {
        "name": stem or name, "ext": ext,
        "library": parts[0] if len(parts) > 1 else "",
        "folder": "/".join(parts[1:-1]),
        "duration": raw.get("duration"), "sample_rate": raw.get("sample_rate"),
        "channels": raw.get("channels"), "bits": raw.get("bits"),
        "description": description[:4000],
        "category": (ix.get("category") or u.get("category") or "")[:100],
        "subcategory": (ix.get("subcategory") or u.get("subcategory") or "")[:100],
        "keywords": keywords[:4000],
    }


def walk(root: str, onerror=None) -> Iterator[tuple[str, str, os.stat_result]]:
    """(full path, path under root, stat) of every sound file, skipping
    hidden files, macOS "._" sidecars and Synology's @eaDir. `onerror` hears
    of each folder that couldn't be opened."""
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False, onerror=onerror):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith((".", "@", "#")))
        for fn in sorted(filenames):
            if fn.startswith((".", "._")):
                continue
            if fn.rpartition(".")[2].lower() not in AUDIO_EXTS:
                continue
            full = os.path.join(dirpath, fn)
            try:
                st = os.stat(full)
            except OSError:
                continue
            yield full, os.path.relpath(full, root).replace(os.sep, "/"), st


def safe_path(root: str, rel_path: str) -> Optional[str]:
    """The file's path, if it's inside the library."""
    full = os.path.realpath(os.path.join(root, rel_path))
    base = os.path.realpath(root)
    return full if full.startswith(base + os.sep) and os.path.isfile(full) else None


# ── Waveforms and copies ──────────────────────────────────────────────────


def peaks(path: str, duration: Optional[float], bins: int = 800) -> list[float]:
    """The loudest point in each of `bins` slices, 0..1."""
    # Few samples per second are plenty for a picture of a long file.
    rate = 4000 if not duration or duration < 120 else 1000 if duration < 1200 else 200
    try:
        r = subprocess.run(["ffmpeg", "-v", "quiet", "-i", path, "-ac", "1", "-ar", str(rate), "-f", "s16le", "-"],
                           capture_output=True, timeout=120)
    except (subprocess.SubprocessError, OSError):
        return []
    data = r.stdout
    n = len(data) // 2
    if not n:
        return []
    samples = struct.unpack(f"<{n}h", data[: n * 2])
    step = max(1, n // bins)
    out = []
    for i in range(0, n, step):
        chunk = samples[i:i + step]
        out.append(max(abs(min(chunk)), abs(max(chunk))) / 32768.0)
    top = max(out) or 1.0
    return [round(v / top, 3) for v in out[:bins]]


def trimmed(path: str, start: float, end: float, bits: Optional[int], out_path: str) -> bool:
    """A WAV of [start, end) seconds of the file, at its own rate and depth."""
    codec = {8: "pcm_u8", 16: "pcm_s16le", 24: "pcm_s24le", 32: "pcm_s32le"}.get(bits or 24, "pcm_s24le")
    try:
        r = subprocess.run(["ffmpeg", "-v", "quiet", "-y", "-ss", f"{max(0.0, start):.4f}", "-i", path,
                            "-t", f"{max(0.01, end - start):.4f}", "-map_metadata", "0", "-c:a", codec, out_path],
                           capture_output=True, timeout=300)
    except (subprocess.SubprocessError, OSError):
        return False
    return r.returncode == 0 and os.path.isfile(out_path)


# ── Links that work without a sign-in header ──────────────────────────────
# An <audio> element and a file dragged out of the browser can't send the
# app's token, so their links carry a signature that runs out.


def _key() -> bytes:
    from ..config import settings

    return hashlib.sha256(("sfx:" + settings.jwt_secret).encode()).digest()


def sign(file_id: str, exp: int) -> str:
    """Access to one file until `exp`: the whole of it or any part (a part
    is still that file)."""
    msg = f"{file_id}:{exp}"
    return base64.urlsafe_b64encode(hmac.new(_key(), msg.encode(), hashlib.sha256).digest()[:18]).decode().rstrip("=")


def check(file_id: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and hmac.compare_digest(sign(file_id, exp), sig or "")
