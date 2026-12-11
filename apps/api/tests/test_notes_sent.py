"""Notes sent to the edit (fork)."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from apps.api.routers import comments as cr


def test_marks_and_unmarks_this_versions_notes():
    aid, vid = uuid.uuid4(), uuid.uuid4()
    a = SimpleNamespace(id=uuid.uuid4(), sent_at=None)
    b = SimpleNamespace(id=uuid.uuid4(), sent_at=None)
    db = MagicMock()
    db.query.return_value.filter.return_value.all.return_value = [a, b]
    asset = SimpleNamespace(id=aid, project_id=uuid.uuid4())
    with patch.object(cr, "_get_asset", return_value=asset), \
         patch("apps.api.services.permissions.require_project_role"), \
         patch.object(cr.event_service, "publish_sync") as pub:
        out = cr.mark_notes_sent(aid, cr.MarkSentRequest(version_id=vid, comment_ids=[a.id, b.id]), db=db, current_user=MagicMock())
        assert out["updated"] == 2 and a.sent_at is not None and b.sent_at == a.sent_at
        cr.mark_notes_sent(aid, cr.MarkSentRequest(version_id=vid, comment_ids=[a.id], sent=False), db=db, current_user=MagicMock())
    assert a.sent_at is None
    assert pub.call_args.args[1] == "comments_sent"
