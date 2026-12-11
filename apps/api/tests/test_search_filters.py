"""Search page filters on /me/assets."""
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from apps.api.routers.me import _apply_search_filters



def test_no_filters_leave_the_query_alone():
    q = MagicMock()
    assert _apply_search_filters(q, MagicMock()) is q
    q.filter.assert_not_called()


def test_each_filter_narrows():
    q = MagicMock()
    q.filter.return_value = q
    user = MagicMock()
    _apply_search_filters(
        q, user, status="approved", asset_type="video,audio", assignee="me",
        min_duration=0, max_duration=30, transcript="budget review",
    )
    text = " | ".join(
        str(a.compile()) for call in q.filter.call_args_list for a in call.args
    )
    assert "assets.status" in text
    assert "assets.asset_type IN" in text
    assert "assets.assignee_id" in text
    assert "duration_seconds" in text
    assert "transcripts.text" in text


@pytest.mark.parametrize("kw", [{"status": "nope"}, {"asset_type": "film"}, {"assignee": "someone"}])
def test_bad_values_are_refused(kw):
    with pytest.raises(HTTPException) as e:
        _apply_search_filters(MagicMock(), MagicMock(), **kw)
    assert e.value.status_code == 422
