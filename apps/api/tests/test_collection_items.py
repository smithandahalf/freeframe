"""Hand-picked collections and the time rules for smart ones (fork)."""
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.routers import metadata as md
from apps.api.schemas.metadata import CollectionItemsAdd
from apps.api.services.smart_filter import RuleError, _condition

PID, CID = uuid.uuid4(), uuid.uuid4()


def _coll(manual=True):
    return SimpleNamespace(id=CID, project_id=PID, name="Selects", filter_rules={}, is_manual=manual)


def test_adding_skips_duplicates_and_other_projects():
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db = MagicMock()
    # ours: a, b (c is another project's); already in: a
    db.query.return_value.filter.return_value.all.side_effect = [
        [SimpleNamespace(id=a), SimpleNamespace(id=b)],
        [SimpleNamespace(asset_id=a)],
    ]
    with patch.object(md, "require_project_role"), \
         patch.object(md, "_live_collection", return_value=_coll()), \
         patch.object(md, "_collection_to_response", return_value="ok"):
        out = md.add_collection_items(PID, CID, CollectionItemsAdd(asset_ids=[a, b, c, b]), db=db, current_user=MagicMock())
    assert out == "ok"
    added = [call.args[0].asset_id for call in db.add.call_args_list]
    assert added == [b]


def test_rule_collections_take_no_items():
    with patch.object(md, "require_project_role"), \
         patch.object(md, "_live_collection", return_value=_coll(manual=False)):
        with pytest.raises(HTTPException) as e:
            md.add_collection_items(PID, CID, CollectionItemsAdd(asset_ids=[uuid.uuid4()]), db=MagicMock(), current_user=MagicMock())
    assert e.value.status_code == 409


def test_manual_is_not_smart():
    assert md._is_smart(SimpleNamespace(is_manual=True, filter_rules={"conditions": [1]})) is False
    assert md._is_smart(SimpleNamespace(is_manual=False, filter_rules={"conditions": [1]})) is True


def test_time_rules():
    recent = str(_condition({"field": "uploaded_days", "op": "lt", "value": 7}, {}).compile())
    assert "assets.created_at >" in recent
    longer = str(_condition({"field": "duration", "op": "gt", "value": 600}, {}).compile())
    assert "duration_seconds >" in longer
    with pytest.raises(RuleError):
        _condition({"field": "duration", "op": "is", "value": 3}, {})
    with pytest.raises(RuleError):
        _condition({"field": "uploaded_days", "op": "lt", "value": -1}, {})
