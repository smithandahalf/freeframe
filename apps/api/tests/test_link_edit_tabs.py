"""Tracker links (fork): editing only on the tabs the link says."""
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

import apps.api.routers.tracker_links as tl


def _link(tabs):
    return SimpleNamespace(edit_enabled=True, edit_tabs=tabs, include_adr=True)


def test_every_tab_unless_the_link_says():
    assert tl.edit_tabs_of(_link(None)) == ["vfx", "music", "titles", "adr"]
    assert tl.edit_tabs_of(_link(["adr"])) == ["adr"]


def test_a_view_only_tab_refuses_edits():
    me = SimpleNamespace(can_edit=True)
    with patch.object(tl, "_viewer", return_value=(_link(["adr"]), me)):
        assert tl._editor(MagicMock(), "t", "s", "adr")[1] is me
        with pytest.raises(HTTPException) as e:
            tl._editor(MagicMock(), "t", "s", "music")
    assert e.value.status_code == 403


def test_choosing_all_tabs_stores_none():
    link = SimpleNamespace(edit_tabs=["adr"], edit_enabled=False, edit_password_hash="x", project_id=None)
    body = tl.LinkIn(edit_tabs=["vfx", "music", "titles", "adr"])
    tl._apply(MagicMock(), link, body)
    assert link.edit_tabs is None
    tl._apply(MagicMock(), link, tl.LinkIn(edit_tabs=["adr"]))
    assert link.edit_tabs == ["adr"]
