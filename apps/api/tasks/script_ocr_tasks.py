"""Scanned screenplay PDFs read with OCR (fork). See services/script_pdf.py.

The job lives in Redis (`script_ocr:<job id>`, a day): status, pages done
and total, then the Fountain text. The PDF waits in storage under
`tmp/script-ocr/` and is deleted when the job ends."""
from __future__ import annotations

import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

from .celery_app import celery_app

JOB_TTL = 86_400


def job_key(job_id: str) -> str:
    return f"script_ocr:{job_id}"


def get_job(job_id: str) -> dict:
    from ..services.redis_service import get_redis
    raw = get_redis().get(job_key(job_id))
    return json.loads(raw) if raw else {}


def set_job(job_id: str, **changes) -> dict:
    from ..services.redis_service import get_redis
    cur = get_job(job_id)
    cur.update(changes)
    get_redis().set(job_key(job_id), json.dumps(cur), ex=JOB_TTL)
    return cur


@celery_app.task(name="ocr_screenplay")
def ocr_screenplay(job_id: str, s3_key: str, reader: str = "ocr") -> None:
    from ..config import settings
    from ..services import script_pdf
    from ..services.s3_service import delete_object, get_s3_client

    try:
        with tempfile.TemporaryDirectory(prefix="ff-ocr-") as tmp:
            path = os.path.join(tmp, "script.pdf")
            body = get_s3_client().get_object(Bucket=settings.s3_bucket, Key=s3_key)["Body"].read()
            with open(path, "wb") as f:
                f.write(body)
            total = script_pdf.page_count(body) or int(get_job(job_id).get("total") or 0)
            set_job(job_id, status="reading", total=total, done=0)
            if reader == "claude":
                # Claude reads each page's picture straight into Fountain
                # (watermarks and page furniture left out), a few at once.
                from concurrent.futures import ThreadPoolExecutor

                done = 0
                results: dict[int, tuple[str, str]] = {}
                with ThreadPoolExecutor(max_workers=4) as pool:
                    futures = {pool.submit(script_pdf.claude_page, path, n, tmp): n for n in range(1, total + 1)}
                    for fut in futures:
                        results[futures[fut]] = fut.result()
                        done += 1
                        set_job(job_id, done=done)
                fountain = "\n\n".join(results[n][0] for n in sorted(results) if results[n][0])
                title = next((results[n][1] for n in sorted(results) if results[n][1]), "")
            else:
                pages = []
                for n in range(1, total + 1):
                    pages.append(script_pdf.ocr_page(path, n, tmp))
                    set_job(job_id, done=n)
                fountain, title = script_pdf.to_fountain(pages)
        if not fountain.strip():
            set_job(job_id, status="failed", error="OCR found no screenplay text in that PDF.")
        else:
            set_job(job_id, status="ready", fountain=fountain, title=title)
    except Exception as exc:  # noqa: BLE001 - reported to the page
        set_job(job_id, status="failed", error=f"OCR stopped: {exc}"[:300])
    finally:
        try:
            delete_object(s3_key)
        except Exception:  # noqa: BLE001
            pass
