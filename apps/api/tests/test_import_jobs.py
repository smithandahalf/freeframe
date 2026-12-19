"""Background AAF imports (fork): the upload is answered with a job; the
AAF is read and saved after, and the job says how it went."""
import os
import tempfile
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.models.asset import Asset
from apps.api.models.user import User
from apps.api.routers import editorial as ed
from apps.api.services import aaf_import, import_jobs


def _store(monkeypatch):
    jobs: dict = {}
    monkeypatch.setattr(import_jobs, "get", lambda j: dict(jobs.get(j, {})))
    monkeypatch.setattr(import_jobs, "update", lambda j, **f: jobs.__setitem__(j, {**jobs.get(j, {}), **f}))
    return jobs


def _aaf():
    fd, path = tempfile.mkstemp(suffix=".aaf")
    os.write(fd, b"x")
    os.close(fd)
    return path


def _db(asset, user):
    db = MagicMock()

    def query(model):
        q = MagicMock()
        q.filter.return_value.first.return_value = asset if model is Asset else user if model is User else None
        return q

    db.query.side_effect = query
    return db


def test_a_background_import_is_read_saved_and_its_file_removed(monkeypatch):
    jobs = _store(monkeypatch)
    asset = SimpleNamespace(id=uuid.uuid4(), project_id=uuid.uuid4(), name="Cut")
    user = SimpleNamespace(id=uuid.uuid4())
    monkeypatch.setattr("apps.api.database.SessionLocal", lambda: _db(asset, user))
    data = SimpleNamespace(sequence_name="DDD_LP")
    monkeypatch.setattr(aaf_import, "read_aaf", lambda p: data)
    monkeypatch.setattr(ed, "keep_aaf", lambda p, a, n: "key")
    seen = {}
    monkeypatch.setattr(ed, "apply_import", lambda db, a, d, t, n, u, f, k: seen.update(a=a, d=d, k=k) or {"replaced": True})
    path = _aaf()
    ed.run_import_job("j1", asset.id, path, None, None, user.id, "cut.aaf")
    assert jobs["j1"]["state"] == "done" and jobs["j1"]["replaced"] is True and jobs["j1"]["sequence"] == "DDD_LP"
    assert seen == {"a": asset, "d": data, "k": "key"}
    assert not os.path.exists(path)


def test_a_bad_aaf_fails_the_job_with_the_reason(monkeypatch):
    jobs = _store(monkeypatch)
    monkeypatch.setattr("apps.api.database.SessionLocal", lambda: _db(None, None))

    def bad(p):
        raise aaf_import.AafError("No sequence in that AAF")

    monkeypatch.setattr(aaf_import, "read_aaf", bad)
    path = _aaf()
    ed.run_import_job("j2", uuid.uuid4(), path, None, None, uuid.uuid4(), "x.aaf")
    assert jobs["j2"] == {"state": "failed", "error": "No sequence in that AAF"}
    assert not os.path.exists(path)


def test_a_cancelled_import_saves_nothing(monkeypatch):
    jobs = _store(monkeypatch)
    jobs["j3"] = {"state": "queued"}
    monkeypatch.setattr("apps.api.database.SessionLocal", lambda: _db(None, None))

    def read(p):
        jobs["j3"]["state"] = "cancelled"  # cancelled while it was read
        return SimpleNamespace(sequence_name="S")

    monkeypatch.setattr(aaf_import, "read_aaf", read)
    called = []
    monkeypatch.setattr(ed, "apply_import", lambda *a: called.append(a) or {})
    ed.run_import_job("j3", uuid.uuid4(), _aaf(), None, None, uuid.uuid4(), "x.aaf")
    assert jobs["j3"]["state"] == "cancelled" and called == []
