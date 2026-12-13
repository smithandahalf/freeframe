"""Seen by: one row per person per version, furthest point only moves forward."""
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

from apps.api.models.view import AssetView
from apps.api.services import views


def _db(existing=None):
    db = MagicMock()
    db.query.return_value = db
    db.filter.return_value = db
    db.first.return_value = existing
    return db


def test_one_key_per_person_account_then_email_then_browser():
    uid = uuid.uuid4()
    assert views.viewer_key(user_id=uid, guest_email="x@y.z") == f"u:{uid}"
    assert views.viewer_key(guest_email=" Dana@Example.com ") == "g:dana@example.com"
    assert views.viewer_key(browser_id="abcDEF12-_") == "a:abcDEF12-_"
    # Nothing usable: no row at all.
    assert views.viewer_key() is None
    assert views.viewer_key(guest_email="not-an-email") is None
    assert views.viewer_key(browser_id="short") is None
    assert views.viewer_key(browser_id="has spaces in it") is None


def test_first_report_makes_the_row():
    db = _db()
    vid = uuid.uuid4()
    views.record_view(db, vid, "u:1", position=12.5, duration=100, name="Mike", email="m@x.com")
    row = db.add.call_args.args[0]
    assert isinstance(row, AssetView)
    assert row.version_id == vid and row.viewer_key == "u:1"
    assert row.furthest_seconds == 12.5 and row.duration_seconds == 100
    assert row.sessions == 1 and row.viewer_name == "Mike"
    db.commit.assert_called_once()


def test_furthest_point_never_goes_back_and_is_capped_at_the_end():
    row = AssetView(furthest_seconds=60.0, duration_seconds=100.0, sessions=1,
                    last_seen_at=datetime.now(timezone.utc))
    db = _db(row)
    views.record_view(db, uuid.uuid4(), "u:1", position=10, duration=100)
    assert row.furthest_seconds == 60.0  # rewound to rewatch: still got to 60
    views.record_view(db, uuid.uuid4(), "u:1", position=250, duration=100)
    assert row.furthest_seconds == 100.0
    assert row.sessions == 1
    # No new AssetView row (a sitting of the watch history may be added).
    from apps.api.models.view import AssetView
    assert not [c for c in db.add.call_args_list if isinstance(c.args[0], AssetView)]


def test_a_long_gap_starts_a_new_sitting():
    row = AssetView(furthest_seconds=5.0, duration_seconds=100.0, sessions=2,
                    last_seen_at=datetime.now(timezone.utc) - timedelta(hours=3))
    views.record_view(_db(row), uuid.uuid4(), "g:dana@example.com", position=6, duration=100)
    assert row.sessions == 3


def test_watched_fraction():
    assert views.watched_fraction(50, 200) == 0.25
    assert views.watched_fraction(300, 200) == 1.0
    assert views.watched_fraction(10, None) is None
