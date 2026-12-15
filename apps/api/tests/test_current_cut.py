"""The project's current cut (fork): set by hand, else the newest version's cut."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.routers import editorial

A, B = str(uuid.uuid4()), str(uuid.uuid4())
CUTS = [{"asset_id": A, "asset_name": "Cut 14", "newest_version_at": "2026-12-14", "version_number": 4},
        {"asset_id": B, "asset_name": "Old cut", "newest_version_at": "2026-12-01", "version_number": 1}]


def _db(pin):
    db = MagicMock()
    row = editorial.VfxSettings(project_id=uuid.uuid4(), columns=[], handles=8)
    row.current_cut_asset_id = uuid.UUID(pin) if pin else None
    db.query.return_value.filter.return_value.first.return_value = row
    return db


def test_newest_version_wins_without_a_pick(monkeypatch):
    monkeypatch.setattr(editorial, "_cuts", lambda db, pid: CUTS)
    assert editorial.current_cut_id(_db(None), uuid.uuid4()) == A


def test_a_picked_cut_wins(monkeypatch):
    monkeypatch.setattr(editorial, "_cuts", lambda db, pid: CUTS)
    assert editorial.current_cut_id(_db(B), uuid.uuid4()) == B


def test_a_picked_cut_that_is_gone_falls_back(monkeypatch):
    monkeypatch.setattr(editorial, "_cuts", lambda db, pid: CUTS)
    assert editorial.current_cut_id(_db(str(uuid.uuid4())), uuid.uuid4()) == A
