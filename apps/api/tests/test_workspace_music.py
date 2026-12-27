from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from apps.api import workspace_music as wm
from apps.api.models.editorial import MusicSource


def song(key=None):
    return MusicSource(id=uuid4(), project_id=uuid4(), source_name="Night.wav", title="Night",
                       files={"temp": {"key": key}} if key else {}, composer="Writer")


def test_reconstruct_across_projects_without_publishing_name_matches():
    a, b, c, private = song("old"), song("new"), song(), song("new")
    private.files["history"] = [{"key": "old"}]
    projects = {str(r.project_id): {} for r in (a, b, c)}
    result = wm.catalog([private], [a, b, c, song("old")], projects, {(c.project_id, c.source_name): 1}, a.project_id)
    row = result["library"][0]
    assert set(row["projects"]) == {str(a.project_id), str(b.project_id)}
    assert row["suggestions"] == [{"project": str(c.project_id), "source": str(c.id), "name": c.source_name}]
    assert len(result["tracks"]) == 1
    assert not c.files


def test_assign_preserves_credits_rights_and_private_metadata():
    lib, dst = song("new"), song()
    lib.license_status, lib.notes = "Approved", "Private"
    wm.mark(lib, favorite=True, collections=["Shortlist"])
    dst.composer, dst.license_status, dst.notes = "Existing", "Pending", "Local"
    wm.assign(MagicMock(), dst.project_id, [lib], [dst], [lib.id])
    assert (dst.composer, dst.license_status, dst.notes) == ("Existing", "Pending", "Local")
    assert wm.keys(dst) == {"new"} and "favorite" not in wm.info(dst)
    assert wm.info(lib)["favorite"]
    wm.mark(dst, removed=True)
    out = wm.catalog([lib], [dst], {str(dst.project_id): {}}, {}, dst.project_id)
    assert not out["tracks"] and not out["library"][0]["projects"]
    assert wm.keys(lib) == {"new"}


def test_conflicts_and_foreign_ids_fail_closed():
    lib, dst = song("new"), song("old")
    for ids, target, status in [([uuid4()], None, 404), ([lib.id], uuid4(), 404), ([lib.id], None, 409)]:
        with pytest.raises(HTTPException) as exc:
            wm.assign(MagicMock(), dst.project_id, [lib], [dst], ids, target)
        assert exc.value.status_code == status
    assert wm.keys(dst) == {"old"}


def test_project_upload_does_not_overwrite_same_named_track(monkeypatch):
    pid, user, db = uuid4(), SimpleNamespace(name="Editor"), MagicMock()
    monkeypatch.setattr(wm, "_asset", lambda *args, **kw: SimpleNamespace(project_id=pid))
    monkeypatch.setattr(wm, "get_workspace", lambda *args: SimpleNamespace(id=uuid4()))
    prior = song("other")
    db.query.return_value.filter.return_value.order_by.return_value.with_for_update.return_value.all.return_value = [prior]
    db.query.return_value.filter.return_value.with_for_update.return_value.first.return_value = None
    body = wm.MusicRequest(action="upload", asset=uuid4(), upload={"source_name": prior.source_name,
                           "slot": "temp", "key": f"music-files/{pid}/1/night.wav"})
    wm.music(body, db, user)
    src, lib = [call.args[0] for call in db.add.call_args_list]
    assert wm.keys(prior) == {"other"} and lib.source_name != prior.source_name
    assert wm.info(lib)["origin"] == str(src.id)
    assert wm.keys(lib) == wm.keys(src) == {body.upload.key}
    body.upload.key = "music-files/other/file"
    with pytest.raises(HTTPException):
        wm.music(body, db, user)


def test_original_upload_key_recovers_only_visible_projects():
    pid, hidden = str(uuid4()), str(uuid4())
    entry = song(f"music-files/{pid}/one/theme.wav")
    entry.files["history"] = [{"key": f"music-files/{hidden}/two/theme.wav"}]
    row = wm.catalog([entry], [], {pid: {}}, {}, None)["library"][0]
    assert row["projects"] == row["historical"] == [pid]


def test_viewer_cannot_assign_and_cues_block_removal(monkeypatch):
    db, pid, user = MagicMock(), uuid4(), SimpleNamespace(id=uuid4())
    row = song("used")
    row.project_id = pid
    db.query.return_value.join.return_value.filter.return_value.all.return_value = [
        (SimpleNamespace(id=pid, name="Example"), wm.ProjectRole.viewer)]
    def denied(db, project, who, role):
        assert project == pid and role == wm.ProjectRole.editor
        raise HTTPException(403)
    monkeypatch.setattr(wm, "require_project_role", denied)
    with pytest.raises(HTTPException) as exc:
        wm.music(wm.MusicRequest(action="assign", project=pid, ids=[row.id]), db, user)
    assert exc.value.status_code == 403
    monkeypatch.setattr(wm, "require_project_role", lambda *args: None)
    monkeypatch.setattr(wm, "get_workspace", lambda *args, **kwargs: None)
    db.query.return_value.order_by.return_value.with_for_update.return_value.filter.return_value.all.return_value = [row]
    db.query.return_value.join.return_value.filter.return_value.all.side_effect = [
        [(SimpleNamespace(id=pid, name="Example"), wm.ProjectRole.editor)], [(pid, row.source_name)]]
    with pytest.raises(HTTPException) as exc:
        wm.music(wm.MusicRequest(action="remove", project=pid, ids=[row.id]), db, user)
    assert exc.value.status_code == 409
    db.commit.assert_not_called()
