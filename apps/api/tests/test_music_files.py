"""A piece of music's temp and master (fork): uploaded or linked, the old one
kept in its history."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

import apps.api.routers.editorial as ed

P = uuid.uuid4()


def _setup():
    asset = SimpleNamespace(id=uuid.uuid4(), project_id=P)
    src = SimpleNamespace(files={})
    return asset, src


def test_upload_then_replace_keeps_the_old_one_in_history():
    asset, src = _setup()
    user = SimpleNamespace(name="Mike", email="m@x")
    db = MagicMock()
    with patch.object(ed, "_asset", return_value=asset), patch.object(ed, "_music_source", return_value=src):
        ed.set_music_file(asset.id, ed.MusicFileSet(source_name="Song", slot="temp", key=f"music-files/{P}/a/temp.mp3", name="temp.mp3"), db, user)
        out = ed.set_music_file(asset.id, ed.MusicFileSet(source_name="Song", slot="temp", url="https://example.com/v2.wav"), db, user)
    assert out["temp"]["link"] == "https://example.com/v2.wav"
    assert out["history"][0]["name"] == "temp.mp3"
    assert "key" not in out["temp"]


def test_a_file_from_another_project_is_refused():
    asset, src = _setup()
    with patch.object(ed, "_asset", return_value=asset), patch.object(ed, "_music_source", return_value=src):
        with pytest.raises(HTTPException):
            ed.set_music_file(asset.id, ed.MusicFileSet(source_name="Song", slot="master", key="music-files/other/x.wav"), MagicMock(), SimpleNamespace())


def test_rows_show_no_storage_keys():
    out = ed.music_files_out({"master": {"name": "M.wav", "key": "music-files/p/k/M.wav", "size": 5}})
    assert out == {"master": {"name": "M.wav", "size": 5, "type": "", "at": None, "by": "", "link": None}}
