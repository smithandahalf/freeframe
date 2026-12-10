"""Upload links: only live links work, and only for uploads they started."""
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from apps.api.models.upload_link import UploadLink
from apps.api.routers import upload_links as ul


def _link(**kw):
    base = dict(
        id=uuid.uuid4(), project_id=uuid.uuid4(), folder_id=uuid.uuid4(), token="t", title="Stems",
        created_by=uuid.uuid4(), is_enabled=True, expires_at=None, deleted_at=None, upload_count=0,
    )
    base.update(kw)
    return UploadLink(**base)


def test_expiry():
    assert not ul._expired(_link())
    assert ul._expired(_link(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
    assert not ul._expired(_link(expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
    # A naive timestamp is read as UTC.
    assert ul._expired(_link(expires_at=datetime.utcnow() - timedelta(minutes=1)))


def _db_returning(*rows):
    db = MagicMock()
    db.query.return_value = db
    db.filter.return_value = db
    db.first.side_effect = list(rows)
    return db


@pytest.mark.parametrize("why", ["missing", "disabled", "expired"])
def test_a_link_that_is_not_live_is_one_plain_404(why):
    link = None if why == "missing" else _link(
        is_enabled=why != "disabled",
        expires_at=datetime.now(timezone.utc) - timedelta(hours=1) if why == "expired" else None,
    )
    with pytest.raises(HTTPException) as exc:
        ul._live_link(_db_returning(link), "t")
    assert exc.value.status_code == 404
    assert exc.value.detail == "This upload link isn't active"


def test_only_uploads_this_link_started_go_through():
    link = _link()
    version = MagicMock(created_by=link.created_by, asset_id=uuid.uuid4())
    in_folder = MagicMock(project_id=link.project_id, folder_id=link.folder_id)
    assert ul._require_link_upload(_db_returning(in_folder), link, version) is version

    # Someone else's upload, even in the same folder.
    other = MagicMock(created_by=uuid.uuid4(), asset_id=uuid.uuid4())
    with pytest.raises(HTTPException) as exc:
        ul._require_link_upload(_db_returning(in_folder), link, other)
    assert exc.value.status_code == 403

    # The creator's own upload elsewhere in the project.
    elsewhere = MagicMock(project_id=link.project_id, folder_id=uuid.uuid4())
    with pytest.raises(HTTPException):
        ul._require_link_upload(_db_returning(elsewhere), link, version)

    with pytest.raises(HTTPException):
        ul._require_link_upload(_db_returning(), link, None)
