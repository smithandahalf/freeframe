"""An AAF waits for its video (fork): no import onto a version that is still
uploading or processing, since picture sync needs the whole file."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from apps.api.models.asset import ProcessingStatus
from apps.api.routers.editorial import _require_ready


def _db(status):
    db = MagicMock()
    row = None if status is None else SimpleNamespace(processing_status=status)
    db.query.return_value.filter.return_value.first.return_value = row
    return db


@pytest.mark.parametrize("status", [ProcessingStatus.uploading, ProcessingStatus.processing])
def test_refuses_a_video_not_ready(status):
    with pytest.raises(HTTPException) as err:
        _require_ready(_db(status), uuid.uuid4())
    assert err.value.status_code == 409
    assert "still uploading or processing" in err.value.detail


@pytest.mark.parametrize("status", [ProcessingStatus.ready, ProcessingStatus.failed, None])
def test_lets_the_rest_through(status):
    _require_ready(_db(status), uuid.uuid4())


def test_no_version_at_all():
    _require_ready(MagicMock(), None)
