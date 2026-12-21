"""Which video each Continuity build is of (fork): for the Review viewer's
Tools menu, without the rows."""

import uuid
from unittest.mock import MagicMock, patch

from apps.api.models.continuity import ContinuityDoc, ContinuityVersion
from apps.api.routers import continuity


def _db(doc, versions):
    db = MagicMock()

    def query(model):
        q = MagicMock()
        q.filter.return_value = q
        q.order_by.return_value = q
        q.limit.return_value = q
        q.first.return_value = doc if model is ContinuityDoc else None
        q.all.return_value = versions if model is ContinuityVersion else []
        return q

    db.query.side_effect = query
    return db


def test_current_build_and_older_ones_by_version():
    v3 = uuid.uuid4()
    doc = ContinuityDoc()
    doc.version_id = v3
    old = ContinuityVersion()
    old.id = uuid.uuid4()
    old.version_number = 2
    with patch.object(continuity, "_asset", return_value=MagicMock(id=uuid.uuid4())):
        out = continuity.continuity_versions(uuid.uuid4(), _db(doc, [old]), MagicMock())
    assert out == {"current": str(v3), "history": [{"id": str(old.id), "version_number": 2}]}


def test_nothing_built():
    with patch.object(continuity, "_asset", return_value=MagicMock(id=uuid.uuid4())):
        out = continuity.continuity_versions(uuid.uuid4(), _db(None, []), MagicMock())
    assert out == {"current": None, "history": []}
