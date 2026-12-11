"""Review copies with burn-ins (fork).

Renders one version as an H.264 MP4 (up to 1080p) with any of: the source
timecode, the file name and version, a watermark across the middle, and the
open notes shown at their timecodes along the bottom. For sending a cut to
someone outside FreeFrame, or watching on a TV with the notes in picture.

The job's state lives in Redis (`review_copy:<job id>`, a day), the file at
`reviewcopies/<version id>/<job id>.mp4`; a new copy of a version replaces
the older ones.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import uuid
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

from .celery_app import celery_app

JOB_TTL = 86_400
MAX_NOTES = 300
NOTE_MIN_SECONDS = 4.0


def job_key(job_id: str) -> str:
    return f"review_copy:{job_id}"


def set_job(job_id: str, **state) -> None:
    from ..services.redis_service import get_redis

    r = get_redis()
    raw = r.get(job_key(job_id))
    cur = {}
    if raw:
        try:
            cur = json.loads(raw)
        except ValueError:
            cur = {}
    cur.update(state)
    r.set(job_key(job_id), json.dumps(cur), ex=JOB_TTL)


def _esc(path_or_text: str) -> str:
    """Escape a value for an ffmpeg filter argument."""
    return path_or_text.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'").replace(",", "\\,")


def note_windows(notes: list[tuple[float, Optional[float], str]], duration: Optional[float]) -> list[tuple[float, float, str]]:
    """When each note is on screen: from its time to its end (at least 4 s),
    cut short where the next note begins so two never stack, and never past
    the end of the picture."""
    ordered = sorted((n for n in notes if n[0] is not None), key=lambda n: n[0])[:MAX_NOTES]
    out = []
    for i, (start, end, text) in enumerate(ordered):
        stop = max(start + NOTE_MIN_SECONDS, end or 0)
        if i + 1 < len(ordered):
            stop = min(stop, max(ordered[i + 1][0], start + 1.0))
        if duration:
            stop = min(stop, duration)
        if stop > start:
            out.append((round(start, 3), round(stop, 3), text))
    return out


def build_filters(
    *,
    tmp: str,
    fps: float,
    start_tc: Optional[str],
    title: Optional[str],
    watermark: Optional[str],
    notes: list[tuple[float, float, str]],
) -> list[str]:
    """The -vf chain. Text goes through files so nothing in it needs escaping."""
    box = "box=1:boxcolor=black@0.55:boxborderw=10"
    font = "fontcolor=white:fontsize=h/30"
    vf = ["scale=-2:'min(1080,ih)'"]
    if start_tc:
        rate = f"{fps:.3f}".rstrip("0").rstrip(".")
        vf.append(
            f"drawtext=timecode='{_esc(start_tc)}':timecode_rate={rate}:{font}:{box}"
            ":x=w-tw-24:y=24"
        )
    if title:
        path = os.path.join(tmp, "title.txt")
        with open(path, "w", encoding="utf-8") as f:
            f.write(title)
        vf.append(f"drawtext=textfile='{_esc(path)}':{font}:{box}:x=24:y=24")
    if watermark:
        path = os.path.join(tmp, "watermark.txt")
        with open(path, "w", encoding="utf-8") as f:
            f.write(watermark)
        vf.append(
            f"drawtext=textfile='{_esc(path)}':fontcolor=white@0.22:fontsize=h/9"
            ":x=(w-tw)/2:y=(h-th)/2"
        )
    for i, (a, b, text) in enumerate(notes):
        path = os.path.join(tmp, f"note{i}.txt")
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        vf.append(
            f"drawtext=textfile='{_esc(path)}':{font}:{box}:x=(w-tw)/2:y=h-th-40"
            f":enable='between(t\\,{a}\\,{b})'"
        )
    vf.append("pad=ceil(iw/2)*2:ceil(ih/2)*2")
    return vf


def _wrap(text: str, width: int = 70, lines: int = 3) -> str:
    import textwrap

    wrapped = textwrap.wrap(" ".join(text.split()), width=width) or [""]
    if len(wrapped) > lines:
        wrapped = wrapped[:lines]
        wrapped[-1] = wrapped[-1].rstrip(" .") + "…"
    return "\n".join(wrapped)


@celery_app.task(name="render_review_copy", bind=True)
def render_review_copy(self, job_id: str, version_id: str, options: dict) -> None:
    from ..config import settings
    from ..database import SessionLocal
    from ..models.asset import Asset, AssetVersion, MediaFile
    from ..models.comment import Comment
    from ..models.user import User
    from ..services.s3_service import get_s3_client, list_keys, delete_object
    from packages.transcoder.ffmpeg_transcoder import get_cpu_budget, thread_plan

    db = SessionLocal()
    try:
        set_job(job_id, status="rendering")
        version = db.query(AssetVersion).filter(
            AssetVersion.id == uuid.UUID(version_id), AssetVersion.deleted_at.is_(None),
        ).first()
        asset = version and db.query(Asset).filter(Asset.id == version.asset_id, Asset.deleted_at.is_(None)).first()
        media = version and db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
        if not version or not asset or not media:
            set_job(job_id, status="failed", error="That version is no longer there.")
            return
        source_key = media.s3_key_download or media.s3_key_raw
        if not source_key:
            set_job(job_id, status="failed", error="This version has no playable file yet.")
            return
        fps = float(media.fps or 24)

        notes: list[tuple[float, Optional[float], str]] = []
        if options.get("notes"):
            q = db.query(Comment).filter(
                Comment.version_id == version.id,
                Comment.parent_id.is_(None),
                Comment.deleted_at.is_(None),
                Comment.timecode_start.isnot(None),
            )
            if not options.get("include_resolved"):
                q = q.filter(Comment.resolved.is_(False))
            if not options.get("include_internal"):
                q = q.filter(Comment.visibility != "internal")
            rows = q.all()
            author_ids = {c.author_id for c in rows if getattr(c, "author_id", None)}
            names = {
                u.id: u.name for u in db.query(User).filter(User.id.in_(author_ids)).all()
            } if author_ids else {}
            for c in rows:
                who = names.get(getattr(c, "author_id", None)) or getattr(getattr(c, "guest_author", None), "name", None) or ""
                text = f"{who}: {c.body}" if who else (c.body or "")
                notes.append((float(c.timecode_start), getattr(c, "timecode_end", None), _wrap(text)))

        start_tc = None
        if options.get("timecode"):
            start_tc = options.get("start_tc") or "00:00:00:00"
        title = f"{asset.name}  v{version.version_number}" if options.get("name") else None
        watermark = (options.get("watermark") or "").strip()[:80] or None

        s3 = get_s3_client()
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "source" + (os.path.splitext(source_key)[1] or ".mp4"))
            s3.download_file(settings.s3_bucket, source_key, src)
            vf = build_filters(
                tmp=tmp,
                fps=fps,
                start_tc=start_tc,
                title=title,
                watermark=watermark,
                notes=note_windows(notes, media.duration_seconds),
            )
            out = os.path.join(tmp, "review.mp4")
            cmd = ["ffmpeg", "-y", "-i", src, "-vf", ",".join(vf)]
            plan = thread_plan(get_cpu_budget(), 1)
            if plan is not None:
                cmd += ["-filter_threads", str(plan[1])]
            cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p"]
            if plan is not None:
                cmd += ["-threads:v:0", str(plan[0][0])]
            cmd += ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out]
            limit = max(900, int((media.duration_seconds or 600) * 3))
            subprocess.run(cmd, check=True, timeout=limit, capture_output=True)

            key = f"reviewcopies/{version.id}/{job_id}.mp4"
            s3.upload_file(out, settings.s3_bucket, key, ExtraArgs={"ContentType": "video/mp4"})
        # One copy per version: older ones go.
        try:
            for old in list_keys(f"reviewcopies/{version.id}/"):
                if old != key:
                    delete_object(old)
        except Exception:  # noqa: BLE001 - tidying is best effort
            pass
        set_job(
            job_id,
            status="ready",
            key=key,
            filename=f"{os.path.splitext(asset.name)[0]}_v{version.version_number}_review.mp4",
        )
    except subprocess.TimeoutExpired:
        set_job(job_id, status="failed", error="The render took too long.")
    except subprocess.CalledProcessError as exc:
        tail = (exc.stderr or b"")[-400:].decode("utf-8", "replace") if isinstance(exc.stderr, bytes) else ""
        set_job(job_id, status="failed", error="The render failed." + (f" {tail.strip().splitlines()[-1]}" if tail.strip() else ""))
    except Exception as exc:  # noqa: BLE001
        set_job(job_id, status="failed", error=f"The render failed ({type(exc).__name__}).")
    finally:
        db.close()
