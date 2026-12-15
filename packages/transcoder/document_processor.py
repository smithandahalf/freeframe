"""PDF documents: render each page to a JPEG and extract its text.

Reviewers see pages as images (zoomable, annotatable like a still) instead of a
PDF viewer in the browser, which keeps the review UI one component and works
the same in share links. The text is kept for search and for matching a
transcript against a script.

Uses Poppler's command-line tools (`pdfinfo`, `pdftoppm`, `pdftotext`),
installed in the API image.

Outputs, under `output_prefix`:
    pages/page-0001.jpg ...   one per page, long side PAGE_LONG_SIDE px
    pages/text.json           ["page 1 text", "page 2 text", ...]
    thumbnail.jpg             page 1, long side 400 px
"""
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time

from .image_processor import _extra_args

log = logging.getLogger(__name__)

# Sharp enough to read 12 pt script type zoomed in, small enough to page fast.
PAGE_LONG_SIDE = 1800
THUMB_LONG_SIDE = 400
# A run-away or malicious PDF must not render forever.
RENDER_TIMEOUT_SECONDS = 1800


def page_key(output_prefix: str, page: int) -> str:
    """The object key of a 1-based page's image."""
    return f"{output_prefix}/pages/page-{page:04d}.jpg"


def text_key(output_prefix: str) -> str:
    return f"{output_prefix}/pages/text.json"


def _page_count(pdf_path: str) -> int:
    out = subprocess.run(
        ["pdfinfo", pdf_path], check=True, capture_output=True, text=True, timeout=120,
    ).stdout
    m = re.search(r"^Pages:\s+(\d+)", out, re.M)
    if not m:
        raise RuntimeError("Could not read the page count of this PDF")
    return int(m.group(1))


def process_document(
    s3_client, bucket: str, input_s3_key: str, output_prefix: str,
    storage_class: str | None = None, max_pages: int = 500, progress_cb=None,
) -> dict:
    """Render pages + extract text. Returns page_count, thumbnail_key,
    pages_prefix and text_key."""
    work_dir = tempfile.mkdtemp(prefix="ff-doc-")
    pdf_path = os.path.join(work_dir, "source.pdf")
    try:
        s3_client.download_file(bucket, input_s3_key, pdf_path)
        total = _page_count(pdf_path)
        if total < 1:
            raise RuntimeError("This PDF has no pages")
        pages = min(total, max_pages)
        if total > max_pages:
            log.warning("PDF %s has %d pages; rendering the first %d", input_s3_key, total, max_pages)

        render_dir = os.path.join(work_dir, "pages")
        os.makedirs(render_dir)

        def report(pct: int) -> None:
            if progress_cb is not None:
                try:
                    progress_cb(max(0, min(100, int(pct))))
                except Exception:  # noqa: BLE001 - progress is cosmetic
                    pass

        # A batch of pages at a time, so the upload panel can show how far
        # along it is (pages are most of the work).
        batch = 10
        done = 0
        started = time.monotonic()
        for first in range(1, pages + 1, batch):
            last = min(pages, first + batch - 1)
            left = RENDER_TIMEOUT_SECONDS - (time.monotonic() - started)
            if left <= 0:
                raise subprocess.TimeoutExpired("pdftoppm", RENDER_TIMEOUT_SECONDS)
            subprocess.run(
                ["pdftoppm", "-jpeg", "-jpegopt", "quality=85", "-scale-to", str(PAGE_LONG_SIDE),
                 "-f", str(first), "-l", str(last), pdf_path, os.path.join(render_dir, "p")],
                check=True, capture_output=True, timeout=left,
            )
            # pdftoppm pads page numbers (p-1.jpg or p-001.jpg): read the number.
            for name in sorted((f for f in os.listdir(render_dir) if f.endswith(".jpg")),
                               key=lambda f: int(re.search(r"(\d+)\.jpg$", f).group(1))):
                n = int(re.search(r"(\d+)\.jpg$", name).group(1))
                s3_client.upload_file(
                    os.path.join(render_dir, name), bucket, page_key(output_prefix, n),
                    ExtraArgs=_extra_args("image/jpeg", storage_class),
                )
                os.remove(os.path.join(render_dir, name))
                done += 1
            report(done * 90 // pages)
        if done != pages:
            raise RuntimeError(f"Rendered {done} of {pages} pages")

        thumb_base = os.path.join(work_dir, "thumb")
        subprocess.run(
            ["pdftoppm", "-jpeg", "-singlefile", "-scale-to", str(THUMB_LONG_SIDE),
             "-f", "1", "-l", "1", pdf_path, thumb_base],
            check=True, capture_output=True, timeout=300,
        )
        thumbnail_key = f"{output_prefix}/thumbnail.jpg"
        s3_client.upload_file(
            thumb_base + ".jpg", bucket, thumbnail_key, ExtraArgs=_extra_args("image/jpeg", storage_class),
        )

        # Text: one form feed per page. A scanned PDF has none; that is fine.
        texts: list[str] = []
        try:
            raw = subprocess.run(
                ["pdftotext", "-layout", "-enc", "UTF-8", "-f", "1", "-l", str(pages), pdf_path, "-"],
                check=True, capture_output=True, timeout=600,
            ).stdout.decode("utf-8", "replace")
            texts = raw.split("\f")[:pages]
        except (subprocess.SubprocessError, OSError) as exc:
            log.warning("No text extracted from %s: %s", input_s3_key, exc)
        texts += [""] * (pages - len(texts))
        report(98)
        tkey = text_key(output_prefix)
        s3_client.put_object(
            Bucket=bucket, Key=tkey, Body=json.dumps(texts).encode("utf-8"),
            **{k: v for k, v in _extra_args("application/json", storage_class).items()},
        )

        return {
            "page_count": pages,
            "total_pages": total,
            "thumbnail_key": thumbnail_key,
            "pages_prefix": f"{output_prefix}/pages/",
            "text_key": tkey,
        }
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
