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


def compare_backup(source, backup, decrypt):
    """Check the restored copy against a consistent live read without printing records."""
    from itertools import zip_longest
    with TemporaryDirectory() as folder:
        import shutil
        copy = Path(folder) / "restored.sqlite"
        shutil.copyfile(backup, copy)
        with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as live, \
                closing(sqlite3.connect(copy.as_uri() + "?mode=ro", uri=True)) as saved:
            for db in (live, saved):
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("BEGIN")
            result = {"live": inventory(live, decrypt), "restored": inventory(saved, decrypt)}
            query = "SELECT project,item,rev,payload FROM library ORDER BY project,item"
            result["identical"] = all(a == b for a, b in zip_longest(live.execute(query), saved.execute(query)))
            return result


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


def nightly(source, folder, decrypt, day, keep=14):
    """Publish a complete, verified file before pruning our own daily copies."""
    from tempfile import NamedTemporaryFile
    import re
    if keep < 1:
        raise ValueError("Keep at least one snapshot")
    final = folder / f"characters-{day.isoformat()}.sqlite"
    if final.exists():
        return inspect_copy(final, decrypt)
    with NamedTemporaryFile(dir=folder, prefix=".partial-", delete=False) as out:
        tmp = Path(out.name)
        try:
            counts = snapshot(source, out, decrypt)
            out.flush()
            os.fsync(out.fileno())
            if inspect_copy(tmp, decrypt) != counts:
                raise ValueError("Snapshot counts changed")
            os.replace(tmp, final)
        finally:
            tmp.unlink(missing_ok=True)
    files = sorted(p for p in folder.iterdir()
                   if re.fullmatch(r"characters-\d{4}-\d{2}-\d{2}\.sqlite", p.name)
                   and p.name < final.name and p.is_file() and not p.is_symlink())
    for old in files[:max(0, len(files) + 1 - keep)]:
        old.unlink()
    return counts


def run_nightly(decrypt):
    from datetime import datetime, timedelta
    import time
    os.umask(0o077)
    os.environ.setdefault("TZ", "America/Los_Angeles")
    time.tzset()
    source = Path(os.environ["FF_CAST_DB"])
    folder = Path("/backups")
    hour = int(os.getenv("BACKUP_HOUR", "3"))
    keep = int(os.getenv("BACKUP_KEEP", "14"))
    if not 0 <= hour <= 23 or keep < 1:
        raise ValueError("Invalid schedule")
    completed = None
    while True:
        day = (datetime.now() - timedelta(hours=hour)).date()
        if completed != day:
            try:
                counts = nightly(source, folder, decrypt, day, keep)
                print("Verified character backup", day, json.dumps(counts), flush=True)
                completed = day
            except Exception:
                print("No verified character backup yet. Retrying in five minutes.", file=sys.stderr, flush=True)
                time.sleep(300)
                continue
        time.sleep(60)


def main():
    from apps.api.services.crypto_service import decrypt_password
    if sys.argv[1:] == ["nightly"]:
        run_nightly(decrypt_password)
    elif sys.argv[1:] == ["rehearse"]:
        import re
        backups = sorted(p for p in Path("/backups").iterdir()
                         if re.fullmatch(r"characters-\d{4}-\d{2}-\d{2}\.sqlite", p.name)
                         and not p.is_symlink() and p.is_file())
        if not backups:
            sys.exit("No dated character backup found.")
        latest = backups[-1]
        print("Checking", latest.name, flush=True)
        print(json.dumps(compare_backup(Path(os.environ["FF_CAST_DB"]), latest, decrypt_password)))
    elif sys.argv[1:] == ["backup"] and not sys.stdout.isatty():
        snapshot(Path(os.environ["FF_CAST_DB"]), sys.stdout.buffer, decrypt_password)
    elif sys.argv[1:] in (["verify"], ["verify-current"]):
        with TemporaryDirectory() as folder:
            import shutil
            path = Path(folder) / "rehearsal.sqlite"
            with path.open("xb") as handle:
                shutil.copyfileobj(sys.stdin.buffer, handle)
            if sys.argv[1] == "verify-current":
                # Use the same startup validation as the new private service,
                # including write access and the existing-library requirement.
                from apps.api import workspace_cast
                if os.environ.get("FF_CAST_REQUIRE_EXISTING") != "1":
                    raise ValueError("Existing library required")
                workspace_cast.verify_existing()
                result = compare_backup(Path(os.environ["FF_CAST_DB"]), path, decrypt_password)
                if not result["identical"]:
                    raise ValueError("Library changed during verification")
                print(json.dumps(result))
            else:
                print(json.dumps(inspect_copy(path, decrypt_password)))
    else:
        raise ValueError("Use nas-workspace-backup.sh")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Cannot verify the character library. Keep the existing data and check the service, storage and original encryption settings.")
