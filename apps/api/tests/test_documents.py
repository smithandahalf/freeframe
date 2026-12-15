"""Documents (fork): PDF upload typing, page rendering, page links, routing.

Poppler is not needed: the processor's subprocess calls are faked, which pins
the commands and the keys it writes instead.
"""
import json
import os
import re
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from apps.api.models.asset import AssetType
from apps.api.schemas.upload import ALLOWED_MIME_TYPES, mime_to_asset_type
from apps.api.services import documents
from apps.api.services.downloads import ORIGINAL, download_choices
import packages.transcoder.document_processor as dp


def test_pdf_is_an_accepted_document():
    assert "application/pdf" in ALLOWED_MIME_TYPES
    assert mime_to_asset_type("application/pdf") == AssetType.document


def test_page_keys_follow_the_processor():
    mf = SimpleNamespace(s3_key_processed="processed/p/a/v/pages/", page_count=3)
    assert documents.page_keys(mf) == [
        "processed/p/a/v/pages/page-0001.jpg",
        "processed/p/a/v/pages/page-0002.jpg",
        "processed/p/a/v/pages/page-0003.jpg",
    ]
    assert documents.page_keys(mf)[0] == dp.page_key("processed/p/a/v", 1)


@pytest.mark.parametrize("processed,count", [(None, 3), ("processed/x/thumb.webp", 3), ("processed/x/pages/", None)])
def test_no_page_links_without_rendered_pages(processed, count):
    assert documents.page_keys(SimpleNamespace(s3_key_processed=processed, page_count=count)) == []


def test_a_document_downloads_only_as_the_pdf():
    mf = SimpleNamespace(s3_key_raw="raw/x/original.pdf", original_filename="Script.pdf",
                         file_size_bytes=1000, s3_key_processed="processed/x/pages/", s3_key_download=None)
    choices = download_choices(AssetType.document, mf, allow_original=True)
    assert [c.id for c in choices] == [ORIGINAL]


def test_documents_render_on_the_nas_worker():
    import apps.api.routers.upload as upload
    db = MagicMock()
    for asset_type, queue in [(AssetType.document, "transcoding"), (AssetType.video, "transcoding_b")]:
        db.query.return_value.filter.return_value.scalar.return_value = asset_type
        with patch("apps.api.database.SessionLocal", return_value=db):
            assert upload._processing_queue(uuid.uuid4()) == queue


def _fake_poppler(pages: int, text: bytes):
    calls = []

    def run(cmd, **kwargs):
        calls.append(cmd)
        tool = cmd[0]
        if tool == "pdfinfo":
            return SimpleNamespace(stdout=f"Title: x\nPages:          {pages}\n")
        if tool == "pdftoppm" and "-singlefile" in cmd:
            open(cmd[-1] + ".jpg", "wb").close()
            return SimpleNamespace(stdout=b"")
        if tool == "pdftoppm":
            base = cmd[-1]
            first = int(cmd[cmd.index("-f") + 1])
            last = int(cmd[cmd.index("-l") + 1])
            width = len(str(last))
            for i in range(first, last + 1):
                open(f"{base}-{i:0{width}d}.jpg", "wb").close()
            return SimpleNamespace(stdout=b"")
        if tool == "pdftotext":
            return SimpleNamespace(stdout=text)
        raise AssertionError(f"unexpected command {cmd}")

    return run, calls


def test_processor_renders_every_page_and_the_text():
    s3 = MagicMock()
    s3.download_file.side_effect = lambda b, k, path: open(path, "wb").close()
    run, calls = _fake_poppler(12, b"one\ftwo\fthree")
    with patch.object(dp.subprocess, "run", side_effect=run):
        out = dp.process_document(s3, "bucket", "raw/x/original.pdf", "processed/p/a/v")

    assert out["page_count"] == 12
    assert out["pages_prefix"] == "processed/p/a/v/pages/"
    uploaded = [c.args[2] for c in s3.upload_file.call_args_list]
    # zero-padded p-01..p-12 from pdftoppm become page-0001..page-0012, in order
    assert uploaded[:12] == [dp.page_key("processed/p/a/v", i) for i in range(1, 13)]
    assert uploaded[12] == "processed/p/a/v/thumbnail.jpg"
    text = json.loads(s3.put_object.call_args.kwargs["Body"])
    assert len(text) == 12 and text[:3] == ["one", "two", "three"] and text[3] == ""


def test_processor_reports_progress_as_pages_are_done():
    s3 = MagicMock()
    s3.download_file.side_effect = lambda b, k, path: open(path, "wb").close()
    run, _calls = _fake_poppler(25, b"")
    seen = []
    with patch.object(dp.subprocess, "run", side_effect=run):
        dp.process_document(s3, "bucket", "raw/x.pdf", "processed/x", progress_cb=seen.append)
    assert seen[:3] == [36, 72, 90] and seen[-1] == 98


def test_processor_caps_long_documents():
    s3 = MagicMock()
    s3.download_file.side_effect = lambda b, k, path: open(path, "wb").close()
    run, calls = _fake_poppler(900, b"")
    with patch.object(dp.subprocess, "run", side_effect=run):
        out = dp.process_document(s3, "bucket", "raw/x.pdf", "processed/x", max_pages=50)
    assert out["page_count"] == 50 and out["total_pages"] == 900
    renders = [c for c in calls if c[0] == "pdftoppm" and "-singlefile" not in c]
    assert renders[-1][renders[-1].index("-l") + 1] == "50"


# ---------------------------------------------------------------- share page style (fork)

def test_share_page_style_defaults_to_review_and_validates():
    from pydantic import ValidationError
    from apps.api.schemas.share import ShareLinkAppearance
    assert ShareLinkAppearance().page_style == "review"
    assert ShareLinkAppearance(page_style="reel").page_style == "reel"
    with pytest.raises(ValidationError):
        ShareLinkAppearance(page_style="slideshow")
