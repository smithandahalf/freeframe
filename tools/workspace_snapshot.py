"""Take a verified encrypted Character Lab SQLite snapshot inside the private service.

Run via nas-workspace-backup.sh. There is deliberately no restore-to-live operation.
"""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory


def inventory(db, decrypt):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity check failed")
    counts = dict(projects=0, faces=0, voices=0, snapshots=0, labels=0, decisions=0)
    projects = set()
    for project, item, rev, payload in db.execute("SELECT project,item,rev,payload FROM library"):
        if not project or not isinstance(rev, int) or rev < 1:
            raise ValueError("Invalid library record")
        projects.add(project)
        row = json.loads(decrypt(payload))
        if item.startswith("cut:") and item == f"cut:{row['version']}:{row['analysis']}":
            counts["snapshots"] += 1
            counts["labels"] += len(row["labels"])
            counts["decisions"] += len(row["decisions"])
        elif row["kind"] in ("voice", "face") and item == row["kind"] + row["id"]:
            counts[row["kind"] + "s"] += 1
        else:
            raise ValueError("Unexpected library record")
    counts["projects"] = len(projects)
    if not projects:
        raise ValueError("No library records found")
    return counts


def inspect_copy(path, decrypt):
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        return inventory(db, decrypt)


def snapshot(source, output, decrypt):
    # Read a consistent snapshot, including committed pages in a WAL.
    with TemporaryDirectory() as folder:
        copy = Path(folder) / "library.sqlite"
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            with closing(sqlite3.connect(copy)) as target:
                db.backup(target)
                target.execute("PRAGMA journal_mode=DELETE")
        counts = inspect_copy(copy, decrypt)
        with copy.open("rb") as handle:
            import shutil
            shutil.copyfileobj(handle, output)
        return counts


def main():
    from apps.api.services.crypto_service import decrypt_password
    if sys.argv[1:] == ["backup"] and not sys.stdout.isatty():
        snapshot(Path(os.environ["FF_CAST_DB"]), sys.stdout.buffer, decrypt_password)
    elif sys.argv[1:] == ["verify"]:
        with TemporaryDirectory() as folder:
            import shutil
            path = Path(folder) / "rehearsal.sqlite"
            with path.open("xb") as handle:
                shutil.copyfileobj(sys.stdin.buffer, handle)
            print(json.dumps(inspect_copy(path, decrypt_password)))
    else:
        raise ValueError("Use nas-workspace-backup.sh")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Cannot verify the character library. Keep the existing data and check the service, storage and original encryption settings.")
