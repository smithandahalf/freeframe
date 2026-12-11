"""Watch together: signals are checked, capped and relayed, never stored."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.routers import watch

AID = uuid.uuid4()


def _db(asset):
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = asset
    return db


def _user():
    return SimpleNamespace(id=uuid.uuid4(), name="Dana", avatar_color="#ff8800")


class _Redis:
    def __init__(self):
        self.store = {}

    def get(self, k):
        return self.store.get(k)

    def set(self, k, v, ex=None):
        self.store[k] = v


def test_a_signal_is_relayed_to_the_assets_room():
    asset = SimpleNamespace(id=AID, project_id=uuid.uuid4())
    user = _user()
    with patch.object(watch, "require_asset_access") as gate, \
         patch("apps.api.services.redis_service.get_redis", return_value=_Redis()), \
         patch.object(watch.event_service, "publish_sync") as pub:
        watch.send_signal(
            AID,
            watch.WatchSignal(kind="state", session="tab-1", data={"t": 12.5, "playing": True}),
            db=_db(asset),
            current_user=user,
        )
    gate.assert_called_once()
    room, event, payload = pub.call_args.args
    assert room == f"watch:{AID}" and event == "watch"
    assert payload["kind"] == "state" and payload["name"] == "Dana"
    assert payload["data"] == {"t": 12.5, "playing": True}
    assert payload["user_id"] == str(user.id)


def test_access_is_checked_once_a_minute_not_per_pointer_move():
    asset = SimpleNamespace(id=AID, project_id=uuid.uuid4())
    user, r = _user(), _Redis()
    with patch.object(watch, "require_asset_access") as gate, \
         patch("apps.api.services.redis_service.get_redis", return_value=r), \
         patch.object(watch.event_service, "publish_sync"):
        for _ in range(5):
            watch.send_signal(
                AID, watch.WatchSignal(kind="cursor", session="tab-1", data={"x": 0.5, "y": 0.5}),
                db=_db(asset), current_user=user,
            )
    gate.assert_called_once()


def test_no_access_no_relay():
    asset = SimpleNamespace(id=AID, project_id=uuid.uuid4())
    with patch.object(watch, "require_asset_access", side_effect=HTTPException(403)), \
         patch("apps.api.services.redis_service.get_redis", return_value=_Redis()), \
         patch.object(watch.event_service, "publish_sync") as pub:
        with pytest.raises(HTTPException) as e:
            watch.send_signal(
                AID, watch.WatchSignal(kind="hello", session="tab-1"), db=_db(asset), current_user=_user(),
            )
    assert e.value.status_code == 403
    pub.assert_not_called()


def test_oversized_and_missing():
    big = watch.WatchSignal(kind="draw", session="tab-1", data={"pts": "x" * 20_000})
    with pytest.raises(HTTPException) as e:
        watch.send_signal(AID, big, db=_db(None), current_user=_user())
    assert e.value.status_code == 413
    with pytest.raises(HTTPException) as e:
        watch.send_signal(AID, watch.WatchSignal(kind="hello", session="tab-1"), db=_db(None), current_user=_user())
    assert e.value.status_code == 404


def test_unknown_kinds_are_refused():
    with pytest.raises(Exception):
        watch.WatchSignal(kind="exec", session="tab-1")


def test_a_share_link_guest_joins_by_name():
    asset = SimpleNamespace(id=AID, project_id=uuid.uuid4())
    with patch.object(watch, "_check_share_access") as gate, \
         patch.object(watch.event_service, "publish_sync") as pub:
        watch.send_signal(
            AID,
            watch.WatchSignal(kind="hello", session="tab-9", guest_name="  Pat   Lee "),
            share="tok", share_session=None, db=_db(asset), current_user=None,
        )
    gate.assert_called_once()
    payload = pub.call_args.args[2]
    assert payload["name"] == "Pat Lee (guest)" and payload["user_id"] == "guest:tab-9"


def test_a_guest_must_say_who_they_are_and_strangers_need_a_link():
    asset = SimpleNamespace(id=AID, project_id=uuid.uuid4())
    with patch.object(watch, "_check_share_access"), patch.object(watch.event_service, "publish_sync"):
        with pytest.raises(HTTPException) as e:
            watch.send_signal(AID, watch.WatchSignal(kind="hello", session="tab-9"), share="tok", share_session=None, db=_db(asset), current_user=None)
    assert e.value.status_code == 422
    with pytest.raises(HTTPException) as e:
        watch.send_signal(AID, watch.WatchSignal(kind="hello", session="tab-9"), db=_db(asset), current_user=None)
    assert e.value.status_code == 401
