"""Local recovery rehearsal with generated records and a throwaway encryption key."""
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from cryptography.fernet import Fernet, InvalidToken

from workspace_snapshot import compare_backup, inspect_copy, snapshot, nightly


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "library.sqlite"
        self.key = Fernet(Fernet.generate_key())
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.execute("pragma journal_mode=wal")
        self.db.execute("create table library(project text, item text, rev integer, payload text)")

    def add(self, name, record):
        payload = self.key.encrypt(json.dumps(record).encode()).decode()
        self.db.execute("insert into library values('project',?,2,?)", (name, payload))
        self.db.commit()

    def test_roundtrip_includes_wal_and_preserves_source(self):
        for kind in ("face", "voice"):
            self.add(kind + "1", dict(kind=kind, id="1", name="Synthetic role"))
        self.add("cut:v:a", dict(version="v", analysis="a", labels={"F1":"Synthetic role"},
                                 decisions=[{"action":"omit"}, {"action":"ignore"}]))
        original = self.db.execute("select * from library").fetchall()
        out = io.BytesIO()
        counts = snapshot(self.path, out, self.key.decrypt)
        self.assertEqual(counts, dict(projects=1, faces=1, voices=1, snapshots=1, labels=1, decisions=2))
        self.assertNotIn(b"Synthetic role", out.getvalue())
        restored = self.path.with_name("restored.sqlite")
        restored.write_bytes(out.getvalue())
        self.assertEqual(inspect_copy(restored, self.key.decrypt), counts)
        self.assertEqual(original, self.db.execute("select * from library").fetchall())
        with self.assertRaises(InvalidToken):
            inspect_copy(restored, Fernet(Fernet.generate_key()).decrypt)
        restored.write_bytes(out.getvalue()[:70])
        with self.assertRaises(sqlite3.DatabaseError):
            inspect_copy(restored, self.key.decrypt)

    def test_rehearsal_detects_equal_counts_with_different_corrections(self):
        self.add("face1", dict(kind="face", id="1", name="Original"))
        saved = self.path.with_name("nightly.sqlite")
        with saved.open("wb") as out:
            snapshot(self.path, out, self.key.decrypt)
        data = saved.read_bytes()
        self.assertTrue(compare_backup(self.path, saved, self.key.decrypt)["identical"])
        changed = self.key.encrypt(json.dumps(dict(kind="face", id="1", name="Changed")).encode()).decode()
        self.db.execute("UPDATE library SET payload=?,rev=3", (changed,))
        self.db.commit()
        result = compare_backup(self.path, saved, self.key.decrypt)
        self.assertEqual(result["live"], result["restored"])
        self.assertFalse(result["identical"])
        self.assertNotIn("Changed", json.dumps(result))
        self.assertEqual(saved.read_bytes(), data)
        self.assertEqual(self.db.execute("SELECT rev FROM library").fetchone(), (3,))
        with self.assertRaises(InvalidToken):
            compare_backup(self.path, saved, Fernet(Fernet.generate_key()).decrypt)

    def test_nightly_rotation_preserves_manual_and_last_good_on_error(self):
        from datetime import date
        folder = self.path.parent
        manual = folder / "characters.sqlite"
        manual.write_bytes(b"manual")
        self.add("voice1", dict(kind="voice", id="1"))
        def save(day, key=self.key):
            return nightly(self.path, folder, key.decrypt, date(2026, 12, day), 2)
        for day in (1, 2, 2):
            self.assertEqual(save(day)["voices"], 1)
        with self.assertRaises(InvalidToken):
            save(3, Fernet(Fernet.generate_key()))
        self.assertEqual(len(list(folder.glob("characters-*.sqlite"))), 2)
        self.assertFalse(list(folder.glob(".partial-*")))
        save(3)
        self.assertEqual(manual.read_bytes(), b"manual")
        self.assertFalse((folder / "characters-2026-12-01.sqlite").exists())
        for day in (2, 3):
            f = folder / f"characters-2026-12-0{day}.sqlite"
            self.assertEqual(f.stat().st_mode & 0o777, 0o600)
            self.assertEqual(inspect_copy(f, self.key.decrypt)["voices"], 1)

    def test_missing_empty_or_unreadable_source_never_exports(self):
        out = io.BytesIO()
        missing = self.path.with_name("missing.sqlite")
        with self.assertRaises(sqlite3.OperationalError):
            snapshot(missing, out, self.key.decrypt)
        self.assertFalse(missing.exists())
        with self.assertRaises(ValueError):
            snapshot(self.path, out, self.key.decrypt)
        self.add("face1", dict(kind="face", id="1"))
        with self.assertRaises(InvalidToken):
            snapshot(self.path, out, Fernet(Fernet.generate_key()).decrypt)
        self.assertEqual(out.getvalue(), b"")


if __name__ == "__main__":
    unittest.main()
