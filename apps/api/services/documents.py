"""Documents (fork): presigned links to a PDF version's rendered pages.

`tasks.transcode_tasks._process_document` renders page N to
`<s3_key_processed>page-NNNN.jpg` (s3_key_processed is the pages/ prefix) and
records `page_count`. These links are what the viewer pages through.
"""
from ..models.asset import MediaFile
from .s3_service import generate_presigned_get_url

PAGE_LINK_SECONDS = 4 * 3600


def page_keys(media_file: MediaFile) -> list[str]:
    prefix = media_file.s3_key_processed or ""
    if not prefix.endswith("/pages/") or not media_file.page_count:
        return []
    return [f"{prefix}page-{i:04d}.jpg" for i in range(1, media_file.page_count + 1)]


def page_urls(media_file: MediaFile) -> list[str]:
    return [generate_presigned_get_url(k, expires_in=PAGE_LINK_SECONDS) for k in page_keys(media_file)]
