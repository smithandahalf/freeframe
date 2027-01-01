"""The picture half of the conform check (fork): a render of the online
against the cut, frame by frame at every shot. See services/conform.py."""
from __future__ import annotations

import logging
import os
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from .celery_app import celery_app
from packages.transcoder.input_policy import upload_input_args

log = logging.getLogger(__name__)


def _tc_frames(tc: Optional[str], fps: float) -> Optional[int]:
    if not tc:
        return None
    parts = [int(x) for x in tc.replace(";", ":").split(":")]
    if len(parts) != 4:
        return None
    base = int(round(fps or 24))
    h, m, s, f = parts
    return ((h * 60 + m) * 60 + s) * base + f


def grab(url: str, t: float, count: int = 1, input_args: list[str] | None = None) -> list[bytes]:
    """`count` tiny grey frames from `t` seconds (the frame on screen then)."""
    from ..services.conform import TINY_H, TINY_W

    size = TINY_W * TINY_H
    try:
        out = subprocess.run(
            ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *(input_args or []), "-ss", f"{max(0.0, t):.4f}",
             *upload_input_args(), "-i", url,
             "-frames:v", str(count), "-vf", f"scale={TINY_W}:{TINY_H},format=gray", "-f", "rawvideo", "pipe:1"],
            check=True, capture_output=True, timeout=90,
        ).stdout
    except (subprocess.SubprocessError, OSError) as exc:
        log.info("Conform grab failed at %.2fs: %s", t, exc)
        return []
    return [out[i:i + size] for i in range(0, len(out) - size + 1, size)]


def _media(db, version_id):
    from ..models.asset import MediaFile

    rows = db.query(MediaFile).filter(MediaFile.version_id == version_id).all()
    return next((m for m in rows if (m.mime_type or "").startswith("video")), rows[0] if rows else None)


@celery_app.task(name="conform.picture_check")
def picture_check(check_id: str, offset_frames: int = 0) -> None:
    from ..database import SessionLocal
    from ..models.asset import Asset
    from ..models.conform import ConformCheck
    from ..models.editorial import EditImport
    from ..routers.frames import source_timecode
    from ..services import conform
    from ..services.adr_follow import to_t
    from ..services.s3_service import generate_internal_presigned_get_url

    db = SessionLocal()
    check = db.query(ConformCheck).filter(ConformCheck.id == uuid.UUID(check_id)).first()
    if check is None:
        db.close()
        return
    try:
        check.status, check.progress = "running", 0.0
        db.commit()
        cut = db.query(Asset).filter(Asset.id == check.asset_id).first()
        other = db.query(Asset).filter(Asset.id == check.other_asset_id).first()
        mf_a = _media(db, check.version_id)
        mf_b = _media(db, check.other_version_id)
        if cut is None or other is None or mf_a is None or mf_b is None:
            raise RuntimeError("The cut or the render isn't there any more")
        imp = db.query(EditImport).filter(EditImport.asset_id == cut.id).first()
        fps = float((imp.fps if imp else None) or mf_a.fps or 24)
        notes: list[str] = []
        # Where the render's frames sit on the cut's timeline: by its own
        # start timecode, else assumed to start where the cut does.
        tc_b = source_timecode(db, other, mf_b).get("start_tc")
        start_b = _tc_frames(tc_b, mf_b.fps or fps)
        start_a = int(imp.start_frame) if imp else (_tc_frames(source_timecode(db, cut, mf_a).get("start_tc"), fps) or 0)
        if start_b is None:
            start_b = start_a
            notes.append("The render has no start timecode: it's taken to start where the cut does.")
        if offset_frames:
            notes.append(f"The render is taken to run {offset_frames:+d} frames against the cut.")
        dur = float(mf_a.duration_seconds or 0)
        end_a = start_a + int(dur * fps) if dur else start_a
        samples = conform.picture_samples(imp.picture if imp else [], start_a, end_a)
        if not imp or not imp.picture:
            notes.append("No edit list with picture for this cut: checked every two seconds instead of every shot.")
        if not samples:
            raise RuntimeError("Nothing to check: the cut has no length")
        url_a = generate_internal_presigned_get_url(mf_a.s3_key_download or mf_a.s3_key_raw, expires_in=6 * 3600)
        url_b = generate_internal_presigned_get_url(mf_b.s3_key_download or mf_b.s3_key_raw, expires_in=6 * 3600)
        fps_b = float(mf_b.fps or fps)
        dur_b = float(mf_b.duration_seconds or 0)

        def t_a(rec: int) -> float:
            return to_t(imp, rec) if imp else (rec - start_a) / fps

        def t_b(rec: int) -> float:
            return (rec - start_b + offset_frames) / fps_b

        def one(s: dict) -> Optional[dict]:
            ta, tb = t_a(s["rec"]), t_b(s["rec"])
            if tb < 0 or (dur_b and tb > dur_b - 0.05):
                return {**s, "kind": "missing", "t": ta, "t_other": None}
            a = grab(url_a, ta)
            if not a:
                return None
            near = grab(url_b, tb - 3 / fps_b, 7)
            if not near:
                return {**s, "kind": "missing", "t": ta, "t_other": None}
            mid = near[3] if len(near) > 3 else near[0]
            if conform.matches(a[0], mid):
                return {"ok": True}
            for k, f in enumerate(near):
                if k != 3 and conform.matches(a[0], f):
                    return {**s, "kind": "slip", "frames": k - 3, "t": ta, "t_other": tb}
            score, _mad = conform.similarity(a[0], mid)
            return {**s, "kind": "picture", "score": round(score, 2), "t": ta, "t_other": tb}

        found: list[dict] = []
        done = 0
        with ThreadPoolExecutor(max_workers=4) as pool:
            for r in pool.map(one, samples):
                done += 1
                if r and not r.get("ok"):
                    found.append(r)
                if done % 20 == 0:
                    check.progress = round(done / len(samples), 3)
                    db.commit()
        # One line per shot.
        issues: list[dict] = []
        for r in found:
            last = issues[-1] if issues else None
            if last and last["in"] == r["in"] and last["kind"] == r["kind"]:
                continue
            issues.append({"kind": r["kind"], "in": r["in"], "out": r["out"], "rec": r["rec"], "clip": r.get("clip", ""),
                           "t": r["t"], "t_other": r.get("t_other"), **({"frames": r["frames"]} if "frames" in r else {}),
                           **({"score": r["score"]} if "score" in r else {})})
        if len(issues) > len(samples) * 0.6 and len(samples) > 10:
            notes.append("Most frames differ: the render may be lined up wrong. Try an offset, or check its start timecode.")
        check.result = {"issues": issues, "checked": len(samples), "notes": notes, "fps": fps}
        check.status, check.progress = "done", 1.0
        db.commit()
    except Exception as exc:  # noqa: BLE001
        log.exception("Conform picture check failed")
        db.rollback()
        check = db.query(ConformCheck).filter(ConformCheck.id == uuid.UUID(check_id)).first()
        if check is not None:
            check.status, check.error = "failed", str(exc)[:500]
            db.commit()
    finally:
        db.close()


HLS_INPUT = ["-protocol_whitelist", "file,http,https,tcp,tls,crypto", "-allowed_extensions", "ALL"]


def hls_playlist(prefix: str, folder: str) -> tuple[str, float] | None:
    """The stream browsers play, as a playlist file the worker can read (its
    segments signed), and where its timeline starts: (path, start seconds).
    Players count time from the stream's first sample, audio or picture, so
    picture sync is found on this, not on the uploaded file (fork)."""
    import posixpath

    from ..config import settings
    from ..services.s3_service import generate_internal_presigned_get_url, get_s3_client

    s3 = get_s3_client()

    def text(key: str) -> str:
        return s3.get_object(Bucket=settings.s3_bucket, Key=key)["Body"].read().decode("utf-8")

    try:
        master = text(f"{prefix}/master.m3u8")
        variants = [ln.strip() for ln in master.splitlines() if ln.strip() and not ln.startswith("#")]
        if not variants:
            return None
        # Any rung has the same timing: the first is fine.
        vkey = posixpath.normpath(f"{prefix}/{variants[0]}")
        vdir = posixpath.dirname(vkey)
        lines = []
        for ln in text(vkey).splitlines():
            t = ln.strip()
            if t and not t.startswith("#"):
                ln = generate_internal_presigned_get_url(posixpath.normpath(f"{vdir}/{t}"), expires_in=3600)
            lines.append(ln)
        path = os.path.join(folder, "stream.m3u8")
        with open(path, "w") as fh:
            fh.write("\n".join(lines))
        out = subprocess.run(
            ["ffprobe", "-v", "error", *HLS_INPUT, "-show_entries", "format=start_time", "-of", "csv=p=0", path],
            check=True, capture_output=True, timeout=60, text=True,
        ).stdout.strip()
        return path, float(out or 0)
    except Exception as exc:  # noqa: BLE001 - fall back to the uploaded file
        log.info("Picture sync: no HLS stream to read (%s)", exc)
        return None


def stream_shift(prefix: str) -> float | None:
    """How far the picture starts after the start of the stream browsers
    play (seconds), from its first segment (fork). Players count time from
    the stream's first sample, audio or picture; an encoder that delays the
    picture (B-frames) or sound that starts first puts every frame that much
    later on screen than in the uploaded file."""
    import posixpath

    from ..config import settings
    from ..services.s3_service import generate_internal_presigned_get_url, get_s3_client

    s3 = get_s3_client()

    def text(key: str) -> str:
        return s3.get_object(Bucket=settings.s3_bucket, Key=key)["Body"].read().decode("utf-8")

    try:
        master = text(f"{prefix}/master.m3u8")
        variants = [ln.strip() for ln in master.splitlines() if ln.strip() and not ln.startswith("#")]
        if not variants:
            return None
        vkey = posixpath.normpath(f"{prefix}/{variants[0]}")
        playlist = text(vkey)
        if "#EXT-X-MAP:" in playlist:
            # Fragmented MP4 (since the fork's fMP4 streams): it starts on
            # its first shown frame, so it adds nothing.
            return 0.0
        segs = [ln.strip() for ln in playlist.splitlines() if ln.strip() and not ln.startswith("#")]
        if not segs:
            return None
        url = generate_internal_presigned_get_url(posixpath.normpath(f"{posixpath.dirname(vkey)}/{segs[0]}"), expires_in=600)
        out = subprocess.run(
            ["ffprobe", "-v", "error", *upload_input_args(), "-show_entries", "stream=codec_type,start_time",
             "-of", "csv=p=0", url],
            check=True, capture_output=True, timeout=60, text=True,
        ).stdout
        starts: dict[str, float] = {}
        for line in out.splitlines():
            kind, _, t = line.partition(",")
            try:
                starts.setdefault(kind.strip(), float(t))
            except ValueError:
                continue
        if "video" not in starts:
            return None
        # The player's clock starts at the earliest timestamp it's given, and
        # for the picture that's its first *decode* time: with B-frames that
        # is two frames before the first frame shown (fork). Seen on an Avid
        # export with a 2-pop: shown two frames late, while its first picture
        # and its sound start within half a frame of each other.
        out = subprocess.run(
            ["ffprobe", "-v", "error", *upload_input_args(), "-select_streams", "v:0", "-read_intervals", "%+#4",
             "-show_entries", "packet=dts_time", "-of", "csv=p=0", url],
            check=True, capture_output=True, timeout=60, text=True,
        ).stdout
        dts = [float(x.strip().rstrip(",")) for x in out.splitlines() if x.strip().rstrip(",") not in ("", "N/A")]
        earliest = min([*starts.values(), *dts[:1]])
        return max(0.0, starts["video"] - earliest)
    except Exception as exc:  # noqa: BLE001 - the file alone, then
        log.info("Picture sync: couldn't read the stream's start (%s)", exc)
        return None


@celery_app.task(name="conform.picture_sync")
def picture_sync(snapshot_id: str, force: bool = False) -> None:
    """Find one cut's picture sync from its video (fork, services/picture_sync)
    and keep it on the cut, so nobody waits in the browser for it."""
    from ..database import SessionLocal
    from ..models.asset import Asset, AssetVersion
    from ..models.editorial import EditImport, EditImportSnapshot
    from ..routers.editorial import _latest_snapshot, picture_cuts
    from ..routers.frames import source_timecode
    from ..services import picture_sync as ps
    from ..services.s3_service import generate_internal_presigned_get_url

    db = SessionLocal()
    try:
        snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == uuid.UUID(snapshot_id)).first()
        if snap is None:
            return
        asset = db.query(Asset).filter(Asset.id == snap.asset_id).first()
        version_id = snap.version_id
        if version_id is None:
            v = (
                db.query(AssetVersion)
                .filter(AssetVersion.asset_id == snap.asset_id, AssetVersion.deleted_at.is_(None))
                .order_by(AssetVersion.version_number.desc())
                .first()
            )
            version_id = getattr(v, "id", None)
        mf = _media(db, version_id) if version_id else None
        if asset is None or mf is None:
            ps.set_status(snapshot_id, state="failed", error="The cut's video isn't there")
            return
        ps.set_status(snapshot_id, state="checking")
        fps = float(snap.fps or mf.fps or 24)
        start_tc = source_timecode(db, asset, mf).get("start_tc")
        base, vfps = ps.timeline_base(start_tc, mf.fps, int(snap.start_frame or 0), fps)
        cuts = picture_cuts(snap.picture or [], snap.tracks or []) or [int(s.get("record_in") or 0) for s in (snap.shots or [])]
        dur = float(mf.duration_seconds or 0)
        f = 1.0 / vfps
        votes: list[int] = []
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            # The uploaded file (fork). Reading the HLS stream instead was
            # tried, but ffmpeg's seeks in an HLS playlist land several
            # frames off, depending on how the segments are fetched: tested
            # on an Avid export with a 2-pop, the file reads true and the
            # stream doesn't. The stream only differs from the file by AAC's
            # priming (half a frame), which this doesn't change.
            hls = None
            if hls:
                url, t0, args = hls[0], hls[1], HLS_INPUT
            else:
                # The upload itself (fork): it's what the AAF was exported
                # with. The download copy is the server's own remux, and was
                # two frames late for a while (see repair_downloads).
                url, t0, args = generate_internal_presigned_get_url(mf.s3_key_raw or mf.s3_key_download, expires_in=3600), 0.0, []
            for rec in ps.pick([c for c in cuts if c - base > ps.SPAN]):
                n = rec - base
                if dur and (n + ps.SPAN) * f >= dur:
                    continue
                # Half a frame in, as the quick look shows a frame (I, the
                # arrows): the frame on screen at that moment.
                lumas = grab(url, t0 + (n - ps.SPAN) * f + f / 2, 2 * ps.SPAN + 1, args)
                x = ps.vote(lumas)
                if x is not None:
                    votes.append(x)
        frames, checked, agreed = ps.decide(votes)
        # What the browser shows: the file's sync, plus how late the stream
        # puts the picture (the trackers look half a frame into a frame).
        shift = stream_shift(mf.s3_key_processed) if mf.s3_key_processed else None
        stream = ps.stream_frames(shift, vfps)
        if frames is not None:
            frames += stream
        db.refresh(snap)
        if frames is None:
            ps.set_status(snapshot_id, state="unsure", checked=checked, agreed=agreed)
            return
        if force or snap.frame_offset is None:
            snap.frame_offset = frames
            # The current cut's sync is the import's too: the VFX tab and
            # the previews follow it.
            latest = _latest_snapshot(db, snap.asset_id)
            imp = db.query(EditImport).filter(EditImport.asset_id == snap.asset_id).first()
            if isinstance(latest, EditImportSnapshot) and latest.id == snap.id and isinstance(imp, EditImport):
                imp.frame_offset = frames
            db.commit()
        ps.set_status(snapshot_id, state="done", frames=frames, checked=checked, agreed=agreed,
                      file_frames=frames - stream, stream_frames=stream)
    except Exception as exc:  # noqa: BLE001
        log.exception("Picture sync check failed")
        db.rollback()
        ps.set_status(snapshot_id, state="failed", error=str(exc)[:300])
    finally:
        db.close()


@celery_app.task(name="conform.picture_sync_unchecked")
def picture_sync_unchecked(limit: int = 20) -> int:
    """Cuts whose picture sync was never found (fork): older cuts from
    before the worker did it, say. A few each hour, so a big history doesn't
    tie the worker up; one that couldn't be read isn't tried again for a week."""
    from ..database import SessionLocal
    from ..models.asset import Asset
    from ..models.editorial import EditImportSnapshot
    from ..services import picture_sync as ps

    db = SessionLocal()
    queued = 0
    try:
        rows = (
            db.query(EditImportSnapshot.id)
            .join(Asset, Asset.id == EditImportSnapshot.asset_id)
            .filter(EditImportSnapshot.frame_offset.is_(None), Asset.deleted_at.is_(None))
            .order_by(EditImportSnapshot.created_at.desc())
            .limit(500)
            .all()
        )
        for (sid,) in rows:
            if ps.status(sid).get("state") != "idle":
                continue
            ps.queue(sid)
            queued += 1
            if queued >= limit:
                break
    finally:
        db.close()
    return queued


@celery_app.task(name="conform.repair_downloads", soft_time_limit=3 * 3600)
def repair_downloads(limit: int = 20) -> int:
    """Download copies made from the fMP4 ladder before its timing fix (fork):
    their picture started two frames late (an edit list). Remux each in place
    with its first shown frame at 0, then check its cuts' picture sync again.
    Each video is looked at once (Redis), so this is cheap once done."""
    import tempfile

    from ..config import settings
    from ..database import SessionLocal
    from ..models.asset import MediaFile
    from ..models.editorial import EditImportSnapshot
    from ..services import picture_sync as ps
    from ..services.redis_service import get_redis
    from ..services.s3_service import generate_internal_presigned_get_url, get_s3_client
    from packages.transcoder.ffmpeg_transcoder import DOWNLOAD_TIMING_ARGS

    r = get_redis()
    if not r.set("dlfix:lock", "1", nx=True, ex=3 * 3600):
        return 0
    db = SessionLocal()
    fixed = 0
    try:
        rows = (
            db.query(MediaFile)
            .filter(MediaFile.s3_key_download.isnot(None), MediaFile.mime_type.like("video%"))
            .limit(5000)
            .all()
        )
        s3 = get_s3_client()
        for mf in rows:
            if fixed >= limit:
                break
            mark = f"dlfix:{mf.id}"
            if r.get(mark):
                continue
            try:
                url = generate_internal_presigned_get_url(mf.s3_key_download, expires_in=3600)
                out = subprocess.run(
                    ["ffprobe", "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1",
                     "-show_entries", "frame=pts_time", "-of", "csv=p=0", url],
                    capture_output=True, text=True, timeout=120,
                ).stdout
                first = float((out.strip().splitlines() or ["0"])[0].strip(",") or 0)
                if first <= 0.01:
                    r.set(mark, "ok", ex=180 * 86400)
                    continue
                with tempfile.TemporaryDirectory() as tmp:
                    src, dst = os.path.join(tmp, "in.mp4"), os.path.join(tmp, "out.mp4")
                    s3.download_file(settings.s3_bucket, mf.s3_key_download, src)
                    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-map", "0", "-c", "copy",
                                    *DOWNLOAD_TIMING_ARGS, dst], check=True, timeout=3600)
                    s3.upload_file(dst, settings.s3_bucket, mf.s3_key_download,
                                   ExtraArgs={"ContentType": "video/mp4", "CacheControl": "max-age=86400"})
                r.set(mark, "fixed", ex=180 * 86400)
                fixed += 1
                log.info("Download copy %s started %.3fs late; fixed", mf.s3_key_download, first)
                for (sid,) in db.query(EditImportSnapshot.id).filter(EditImportSnapshot.version_id == mf.version_id).all():
                    ps.queue(str(sid), force=True)
            except Exception:  # noqa: BLE001 - one bad file mustn't stop the rest
                log.warning("Couldn't repair download copy %s", mf.s3_key_download, exc_info=True)
                r.set(mark, "failed", ex=7 * 86400)
    finally:
        r.delete("dlfix:lock")
        db.close()
    return fixed


# ── The continuity sheet (fork) ─────────────────────────────────────────────

def sheet_status(asset_id) -> dict:
    import json as _json

    from ..services.redis_service import get_redis

    try:
        return _json.loads(get_redis().get(f"csheet:{asset_id}") or "{}")
    except Exception:  # noqa: BLE001
        return {}


def set_sheet_status(asset_id, **kw) -> None:
    import json as _json
    import time as _time

    from ..services.redis_service import get_redis

    try:
        r = get_redis()
        cur = _json.loads(r.get(f"csheet:{asset_id}") or "{}")
        cur.update(kw, at=_time.time())
        r.set(f"csheet:{asset_id}", _json.dumps(cur), ex=7 * 86400)
    except Exception:  # noqa: BLE001
        pass


def detect_cuts(url: str, duration: float) -> list[dict]:
    """Shots found in the picture itself, for a cut without an AAF: where
    one frame differs a lot from the one before."""
    import re as _re

    out = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", *upload_input_args(), "-i", url, "-an", "-sn",
         "-vf", "scale=192:-2,select='gt(scene,0.32)',showinfo", "-f", "null", "-"],
        capture_output=True, text=True, timeout=4 * 3600,
    ).stderr
    times = sorted({round(float(m.group(1)), 3) for m in _re.finditer(r"pts_time:([0-9.]+)", out)})
    pts = [0.0] + [t for t in times if 0.2 < t < duration - 0.2] + [duration]
    return [{"a": a, "b": b, "clip": ""} for a, b in zip(pts, pts[1:]) if b - a > 0.04]


@celery_app.task(name="continuity.sheet", soft_time_limit=4 * 3600)
def continuity_sheet(asset_id: str, mode: str = "propose", ids: list | None = None, force: bool = False) -> None:
    """Propose the sheet's rows and describe them, or describe some rows
    again (fork). Progress in Redis (csheet:<asset>)."""
    import base64
    import copy
    import time as _time
    from datetime import datetime, timezone

    from sqlalchemy.orm.attributes import flag_modified

    from ..config import settings
    from ..database import SessionLocal
    from ..models.asset import Asset, AssetVersion
    from ..models.continuity import ContinuityDoc
    from ..routers.continuity import _cut_clips, _transcribed
    from ..routers.frames import frame_key
    from ..routers.transcripts import _script_pages
    from ..services import ai, continuity
    from ..services import continuity_sheet as cs
    from ..services.project_scripts import load_script
    from ..services.s3_service import generate_internal_presigned_get_url, get_s3_client

    db = SessionLocal()
    try:
        asset = db.query(Asset).filter(Asset.id == uuid.UUID(asset_id)).first()
        if asset is None:
            return
        set_sheet_status(asset_id, state="running", step="Reading the cut", done=0, total=0, error=None,
                         started_at=_time.time())
        newest = (db.query(AssetVersion).filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
                  .order_by(AssetVersion.version_number.desc()).first())
        mf = _media(db, newest.id) if newest else None
        if mf is None:
            raise RuntimeError("The cut's video isn't there")
        tv, transcript = _transcribed(db, asset)
        segments = list(transcript.segments or []) if transcript else []
        sids = (list(transcript.script_asset_ids or []) or ([str(transcript.script_asset_id)] if transcript.script_asset_id else [])) if transcript else []
        scripts = []
        for sid in sids[:6]:
            try:
                name, pages = load_script(db, asset.project_id, uuid.UUID(str(sid)), _script_pages)
                scripts.append({"id": str(sid), "name": name, "pages": pages})
            except Exception:  # noqa: BLE001 - a missing script is left out
                continue
        scenes = {}
        for si, sc in enumerate(scripts):
            for s in continuity.breakdown(sc["pages"], sc["name"], si):
                scenes[s["key"]] = s
        cast: list[str] = []
        for s in scenes.values():
            for c in s["characters"]:
                if c not in cast:
                    cast.append(c)
        for sp in cs._speakers(segments, 0, 1e9):
            if sp.upper() not in (c.upper() for c in cast):
                cast.append(sp)
        duration = float(mf.duration_seconds or max((float(s.get("end") or 0) for s in segments), default=0.0))

        doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
        if doc is None:
            doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, edits={}, rows=[], scripts=[])
            db.add(doc)
            db.commit()
        sheet = dict((doc.edits or {}).get(cs.SHEET_KEY) or {})

        def save(rows=None, **extra):
            db.refresh(doc)
            cur = copy.deepcopy((doc.edits or {}).get(cs.SHEET_KEY) or {})
            if rows is not None:
                cur["rows"] = rows
            cur.update(extra)
            doc.edits = {**(doc.edits or {}), cs.SHEET_KEY: cur}
            flag_modified(doc, "edits")
            db.commit()
            return cur

        if mode == "propose":
            shots = _cut_clips(db, asset)
            source = "aaf"
            if not shots and duration:
                set_sheet_status(asset_id, step="Finding the cuts in the picture")
                url = generate_internal_presigned_get_url(mf.s3_key_download or mf.s3_key_raw, expires_in=6 * 3600)
                shots = detect_cuts(url, duration)
                source = "picture"
            set_sheet_status(asset_id, step="Grouping shots into scenes")
            placed = continuity.build(scripts, segments, duration, clips=shots) if scripts else []
            rows = cs.propose(placed, shots, segments, duration)
            sheet = save(rows, shots=[{"a": round(s["a"], 3), "b": round(s["b"], 3), "clip": s.get("clip") or ""} for s in shots],
                         shots_from=source, cast=cast, version_id=str(newest.id),
                         proposed_at=datetime.now(timezone.utc).isoformat(),
                         action_script_ids=[sc["id"] for sc in scripts],
                         script_scenes=cs.script_scenes(placed))
            ids, force = None, False
        elif mode == "script":
            # The scripts' scenes against the cut (fork), without touching the rows.
            shots = list(sheet.get("shots") or []) or _cut_clips(db, asset)
            placed = continuity.build(scripts, segments, duration, clips=shots) if scripts else []
            save(cast=cast, script_scenes=cs.script_scenes(placed))
            set_sheet_status(asset_id, state="done", step=None)
            return
        else:
            sheet = save(cast=cast) if cast else sheet

        if not ai.enabled():
            set_sheet_status(asset_id, state="done", step=None)
            return
        rows = list(sheet.get("rows") or [])
        todo = [r for r in rows if (ids and r["id"] in ids) or (not ids and not r.get("description"))]
        set_sheet_status(asset_id, step="Claude is describing the scenes", done=0, total=len(todo))
        s3 = get_s3_client()
        shots = list(sheet.get("shots") or [])

        def one(r: dict):
            images = []
            for t in cs.frame_times(r["start"], r["end"]):
                try:
                    key = frame_key(asset, mf, t)
                    data = s3.get_object(Bucket=settings.s3_bucket, Key=key)["Body"].read()
                    images.append(("image/jpeg", base64.b64encode(data).decode()))
                except Exception:  # noqa: BLE001 - fewer frames, still described
                    continue
            said = []
            for s in segments:
                st = s.get("start")
                if st is not None and r["start"] - 0.3 <= float(st) < r["end"]:
                    sp = str(s.get("speaker") or "").strip()
                    said.append(f"{sp + ': ' if sp else ''}{str(s.get('text') or '').strip()}")
            clips = []
            for k in shots:
                if r["start"] <= (k["a"] + k["b"]) / 2 < r["end"] and k.get("clip") and k["clip"] not in clips:
                    clips.append(k["clip"])
            prompt = cs.describe_prompt(r, scenes.get(r.get("script_key") or ""), said, clips, cast)
            return ai.ask_json(cs.DESCRIBE_SYSTEM, "", prompt, images=images, max_tokens=1200, timeout=180,
                               model=settings.ai_model or None)

        done = 0
        errors = 0
        last_error = ""
        with ThreadPoolExecutor(max_workers=4) as pool:
            for i in range(0, len(todo), 4):
                if sheet_status(asset_id).get("state") == "stopping":
                    set_sheet_status(asset_id, state="stopped", step=None)
                    return
                part = todo[i:i + 4]
                futures = [pool.submit(one, r) for r in part]
                answers = []
                for f in futures:
                    try:
                        answers.append(f.result())
                    except Exception as err:  # noqa: BLE001
                        errors += 1
                        last_error = str(err)[:200]
                        answers.append(None)
                db.refresh(doc)
                cur = copy.deepcopy((doc.edits or {}).get(cs.SHEET_KEY) or {})
                stored = {x["id"]: x for x in cur.get("rows") or []}
                for r, ans in zip(part, answers):
                    if ans and r["id"] in stored:
                        cs.apply_description(stored[r["id"]], ans, force=force)
                cur["rows"] = [stored.get(x["id"], x) for x in cur.get("rows") or []]
                doc.edits = {**(doc.edits or {}), cs.SHEET_KEY: cur}
                flag_modified(doc, "edits")
                db.commit()
                done += len(part)
                set_sheet_status(asset_id, done=done)
        set_sheet_status(asset_id, state="done", step=None,
                         error=(f"{errors} scene{'s' if errors != 1 else ''} couldn't be described: {last_error}" if errors else None))
    except Exception as exc:  # noqa: BLE001
        log.exception("Continuity sheet failed")
        db.rollback()
        set_sheet_status(asset_id, state="failed", step=None, error=str(exc)[:300])
    finally:
        db.close()


@celery_app.task(name="conform.picture_edit")
def picture_edit(snapshot_id: str) -> None:
    """Work out a cut's picture edit from the cut it's compared with (fork),
    and keep it on the cut, so the music and VFX trackers don't wait for
    it on their first look."""
    from ..database import SessionLocal
    from ..models.editorial import EditImportSnapshot
    from ..routers.editorial import _snapshot_before, _sync_between

    db = SessionLocal()
    try:
        snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == uuid.UUID(snapshot_id)).first()
        if snap is None:
            return
        prev = _snapshot_before(db, snap)
        if isinstance(prev, EditImportSnapshot):
            _sync_between(db, prev, snap)
    except Exception as exc:  # noqa: BLE001 - worked out on the first look instead
        log.info("Picture edit for %s: %s", snapshot_id, exc)
    finally:
        db.close()


@celery_app.task(name="conform.turnover_aaf")
def turnover_aaf(asset_id: str) -> None:
    """The turnover AAF of a cut (fork, services/turnover_aaf), from the AAF
    it was imported from, kept in storage for a day's download."""
    import tempfile

    from ..config import settings
    from ..database import SessionLocal
    from ..models.editorial import EditImport
    from ..services import turnover, turnover_aaf as ta
    from ..services.s3_service import get_s3_client

    db = SessionLocal()
    src = out = None
    try:
        imp = db.query(EditImport).filter(EditImport.asset_id == uuid.UUID(asset_id)).first()
        if imp is None or not getattr(imp, "aaf_key", None):
            turnover.set_aaf_status(asset_id, state="error", error="This cut's AAF wasn't kept: import it again")
            return
        turnover.set_aaf_status(asset_id, state="running")
        s3 = get_s3_client()
        fd, src = tempfile.mkstemp(suffix=".aaf")
        os.close(fd)
        s3.download_file(settings.s3_bucket, imp.aaf_key, src)
        lay = turnover.layout(imp.picture or [], getattr(imp, "opticals", None) or [], imp.tracks or [],
                              imp.shots or [], int(imp.fps or 24))
        fd, out = tempfile.mkstemp(suffix=".aaf")
        os.close(fd)
        os.unlink(out)
        info = ta.export(src, out, lay)
        name = (imp.sequence_name or "Turnover").replace("/", "_")[:120]
        key = f"turnover/{asset_id}/{uuid.uuid4()}/{name}_TURNOVER.aaf"
        s3.upload_file(out, settings.s3_bucket, key, ExtraArgs={"ContentType": "application/octet-stream"})
        turnover.set_aaf_status(asset_id, state="done", key=key, file=f"{name} TURNOVER.aaf", aaf_key=imp.aaf_key, **info)
    except Exception as exc:  # noqa: BLE001
        log.exception("Turnover AAF for %s", asset_id)
        turnover.set_aaf_status(asset_id, state="error", error=f"Couldn't make the AAF: {exc}"[:300])
    finally:
        for p in (src, out):
            if p:
                try:
                    os.unlink(p)
                except OSError:
                    pass
        db.close()
