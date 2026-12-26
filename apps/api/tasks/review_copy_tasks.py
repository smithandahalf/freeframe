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


CORNERS = {
    "top_left": ("24", "24"),
    "top_right": ("w-tw-24", "24"),
    "bottom_left": ("24", "h-th-24"),
    "bottom_right": ("w-tw-24", "h-th-24"),
}
WATERMARK_SIZES = {"small": "h/18", "medium": "h/11", "large": "h/7"}


def _textfile(tmp: str, name: str, text: str) -> str:
    path = os.path.join(tmp, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def build_filters(
    *,
    tmp: str,
    fps: float,
    start_tc: Optional[str],
    title: Optional[str],
    watermark: Optional[str],
    notes: list[tuple[float, float, str]],
    timecode_corner: str = "top_right",
    title_corner: str = "top_left",
    watermark_position: str = "center",
    watermark_opacity: float = 0.22,
    watermark_size: str = "medium",
) -> list[str]:
    """The -vf chain. Text goes through files so nothing in it needs escaping.

    Notes sit along the bottom, so a corner label there is lifted above them.
    """
    box = "box=1:boxcolor=black@0.55:boxborderw=10"
    font = "fontcolor=white:fontsize=h/30"
    vf = ["scale=-2:'min(1080,ih)'"]

    def corner(name: str) -> str:
        x, y = CORNERS.get(name, CORNERS["top_right"])
        return f"x={x}:y={y}"

    if start_tc:
        rate = f"{fps:.3f}".rstrip("0").rstrip(".")
        vf.append(
            f"drawtext=timecode='{_esc(start_tc)}':timecode_rate={rate}:{font}:{box}:{corner(timecode_corner)}"
        )
    if title:
        if title_corner == timecode_corner:
            # Never on top of each other: the title takes the other side.
            title_corner = timecode_corner.replace("right", "LEFT").replace("left", "right").replace("LEFT", "left")
        path = _textfile(tmp, "title.txt", title)
        vf.append(f"drawtext=textfile='{_esc(path)}':{font}:{box}:{corner(title_corner)}")
    if watermark:
        path = _textfile(tmp, "watermark.txt", watermark)
        alpha = max(0.05, min(0.8, float(watermark_opacity)))
        size = WATERMARK_SIZES.get(watermark_size, WATERMARK_SIZES["medium"])
        mark = f"drawtext=textfile='{_esc(path)}':fontcolor=white@{alpha:.2f}:fontsize={size}:line_spacing=8"
        if watermark_position == "tiled":
            # A loose grid, so no part of the frame is clean.
            for col, row in ((1, 1), (3, 1), (2, 2), (1, 3), (3, 3)):
                vf.append(f"{mark}:x=w*{col}/4-tw/2:y=h*{row}/4-th/2")
        elif watermark_position == "lower_third":
            vf.append(f"{mark}:x=(w-tw)/2:y=h*0.68-th/2")
        elif watermark_position in CORNERS:
            x, y = CORNERS[watermark_position]
            vf.append(f"{mark}:x={x}:y={y.replace('24', '72') if 'h-th' in y else y}")
        else:
            vf.append(f"{mark}:x=(w-tw)/2:y=(h-th)/2")
    for i, (a, b, text) in enumerate(notes):
        path = _textfile(tmp, f"note{i}.txt", text)
        vf.append(
            f"drawtext=textfile='{_esc(path)}':{font}:{box}:x=(w-tw)/2:y=h-th-40"
            f":enable='between(t\\,{a}\\,{b})'"
        )
    vf.append("pad=ceil(iw/2)*2:ceil(ih/2)*2")
    return vf


def watermark_text(options: dict, today: str) -> Optional[str]:
    """The watermark's lines, in order: who it is for, their company, any
    other text, then the date if asked. Each line at most 60 characters."""
    lines = []
    for key in ("watermark_name", "watermark_company", "watermark"):
        v = " ".join(str(options.get(key) or "").split())[:60]
        if v:
            lines.append(v)
    if lines and options.get("watermark_date"):
        lines.append(today)
    return "\n".join(lines) or None


def title_text(options: dict, asset_name: str, version_number: int, project_name: Optional[str], today: str) -> Optional[str]:
    parts = []
    if options.get("name", True):
        parts.append(asset_name)
    if options.get("show_version", True):
        parts.append(f"v{version_number}")
    if options.get("show_project") and project_name:
        parts.append(project_name)
    if options.get("show_date"):
        parts.append(today)
    return "  ·  ".join(parts) or None


def _filename(asset_name: str, version_number: int, options: dict) -> str:
    """"Cut_v5_review.mp4", or "Cut_v5_for_Pat_Lee.mp4" for a named copy."""
    import re

    base = f"{os.path.splitext(asset_name)[0]}_v{version_number}"
    who = " ".join(str(options.get("watermark_name") or "").split())
    if who:
        return f"{base}_for_{re.sub(r'[^A-Za-z0-9._-]+', '_', who).strip('_')[:40]}.mp4"
    return f"{base}_review.mp4"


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
    from ..schemas.comment import usable_timecode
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
                if usable_timecode(c.timecode_start) is None:
                    continue  # stored before times were checked
                who = names.get(getattr(c, "author_id", None)) or getattr(getattr(c, "guest_author", None), "name", None) or ""
                text = f"{who}: {c.body}" if who and options.get("note_authors", True) else (c.body or "")
                notes.append((float(c.timecode_start), usable_timecode(getattr(c, "timecode_end", None)), _wrap(text)))

        start_tc = None
        if options.get("timecode"):
            start_tc = options.get("start_tc") or "00:00:00:00"
        from datetime import date
        from ..models.project import Project

        today = date.today().strftime("%b %d, %Y")
        project = db.query(Project).filter(Project.id == asset.project_id).first()
        title = title_text(options, asset.name, version.version_number, getattr(project, "name", None), today)
        watermark = watermark_text(options, today)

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
                timecode_corner=options.get("timecode_corner") or "top_right",
                title_corner=options.get("title_corner") or "top_left",
                watermark_position=options.get("watermark_position") or "center",
                watermark_opacity=float(options.get("watermark_opacity") or 0.22),
                watermark_size=options.get("watermark_size") or "medium",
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
            filename=_filename(asset.name, version.version_number, options),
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
