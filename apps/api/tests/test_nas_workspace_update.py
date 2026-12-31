"""Exercise both NAS entry points without a Docker daemon, SSH, or a real checkout."""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys

import pytest

from apps.api.services.crypto_service import encrypt_password

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def nas(tmp_path):
    for name in ("apps", "packages", "deploy", "live", "tools", "bin", "update-requests"):
        (tmp_path / name).mkdir()
    for name in ("nas-update.sh", "deploy/nas-update-watch.sh", "tools/workspace_snapshot.py",
                 "docker-compose.workspace.yml", "docker-compose.update.yml"):
        shutil.copy(ROOT / name, tmp_path / name)
    (tmp_path / "nas-update.sh").chmod(0o700)
    for name in ("docker-compose.yml", "docker-compose.override.yml", "deploy/write-version.sh"):
        (tmp_path / name).touch()
    for cmd, code in {
        "git": 'case "$1" in rev-parse) echo test;; esac',
        "flock": "exit 0", "chown": "exit 0", "stat": "echo 1:1",
        "sudo": "exit 99", "sleep": "exit 0",
        "docker": """
case "$1" in info) exit 0;; compose) shift;; *) exit 99;; esac
if [[ $1 == version ]]; then exit 0; fi
shift 2
files=""
while [[ $1 == -f ]]; do files="$files $2"; shift 2; done
echo "$1$files" >> calls
case "$1" in
  config)
    echo web
    if [[ $files == *docker-compose.workspace.yml* ]]; then echo workspace-private; fi
    exit "${CONFIG_STATUS:-0}";;
  run)
    [[ "$*" == "run --rm --no-deps -T --entrypoint python workspace-private "* ]] || exit 96
    shift 7
    if [[ ${!#} == verify-current && ${SIMULATE_EDIT:-} == 1 ]]; then
        "$PYTHON" -c 'import sqlite3, os; db=sqlite3.connect(os.environ["FF_CAST_DB"]); db.execute("UPDATE library SET rev=rev+1"); db.commit()'
    fi
    exec "$PYTHON" "$@";;
  exec) exit "${BAD_HEALTH:-0}";;
  build|up|ps) exit 0;;
  *) exit 98;;
esac
""",
    }.items():
        f = tmp_path / "bin" / cmd
        f.write_text("#!/bin/bash\n" + code + "\n")
        f.chmod(0o700)
    db = tmp_path / "library.sqlite"
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TABLE library(project TEXT,item TEXT,rev INT,payload TEXT)")
        for item, record in [
            ("voicea", dict(kind="voice", id="a", name="Synthetic character")),
            ("cut:v:x", dict(version="v", analysis="x", labels={"V1": "Synthetic character"},
                             decisions=[{"action": "ignore"}])),
        ]:
            conn.execute("INSERT INTO library VALUES ('p',?,3,?)", (item, encrypt_password(json.dumps(record))))

    def run(setting, watcher=False, branch="test", **extra):
        (tmp_path / ".env.prod").write_text(setting)
        (tmp_path / "calls").write_text("")
        env = dict(os.environ, PYTHON=sys.executable, PATH=str(tmp_path / "bin")+":"+os.environ["PATH"],
                   PYTHONPATH=str(ROOT)+os.pathsep+os.getenv("PYTHONPATH", ""),
                   FF_CAST_DB=str(db), FF_CAST_REQUIRE_EXISTING="1")
        env.pop("NEXT_PUBLIC_WORKSPACE", None)
        env.pop("NEXT_PUBLIC_BASE_PATH", None)
        args = ["bash", "nas-update.sh", branch]
        if watcher:
            (tmp_path / "update-requests/request.json").write_text('{"branch":"test"}')
            args = ["bash", "deploy/nas-update-watch.sh"]
        result = subprocess.run(args, cwd=tmp_path, env={**env, **extra}, capture_output=True, text=True, timeout=60)
        if watcher:
            status = json.loads((tmp_path / "update-requests/status.json").read_text())
            success = status["state"] == "done"
        else:
            success = result.returncode == 0
        assert "Synthetic character" not in result.stdout + result.stderr
        return success, (tmp_path / "calls").read_text().splitlines()
    return run


def test_update_now_and_ssh_keep_existing_records(nas, tmp_path):
    before = (tmp_path / "library.sqlite").read_bytes()
    for watcher in (False, True):
        ok, calls = nas("NEXT_PUBLIC_WORKSPACE=1\n", watcher)
        assert ok and [c.split()[0] for c in calls] == ["config", "build", "build", "run", "run", "up", "exec", "ps"]
        assert all(c.endswith("docker-compose.override.yml docker-compose.workspace.yml") for c in calls)
    saved = list(tmp_path.glob("backups/workspace-*/characters.sqlite"))
    assert len(saved) == 2
    for path in saved:
        assert path.stat().st_mode & 0o077 == 0
        with sqlite3.connect(path) as db:
            assert db.execute("SELECT count(*) FROM library").fetchone() == (2,)
    assert (tmp_path / "library.sqlite").read_bytes() == before
    for setting in ("NEXT_PUBLIC_WORKSPACE=0", ""):
        ok, calls = nas(setting)
        assert ok and calls and all("workspace.yml" not in c for c in calls)


def test_candidate_rejects_unreadable_or_absent_library_before_restart(nas, tmp_path):
    for env in ({"JWT_SECRET": "different-synthetic-secret-for-testing"},
                {"FF_CAST_DB": str(tmp_path / "missing.sqlite")}, {"FF_CAST_REQUIRE_EXISTING": "0"}, {"SIMULATE_EDIT": "1"}):
        ok, calls = nas("NEXT_PUBLIC_WORKSPACE=1", **env)
        assert not ok and any(c.startswith("run ") for c in calls)
        assert not any(c.startswith("up ") for c in calls)
    assert not (tmp_path / "missing.sqlite").exists()
    assert not list(tmp_path.glob("backups/workspace-*/characters.sqlite"))


def test_missing_overlay_conflicting_settings_and_partial_config_stop(nas, tmp_path):
    flag = "NEXT_PUBLIC_WORKSPACE=1"
    for text, env in [(flag+"\nNEXT_PUBLIC_BASE_PATH=/workspace-preview", {}), (flag+"\n"+flag, {}), (flag, {"CONFIG_STATUS":"1"}), ("", {"NEXT_PUBLIC_WORKSPACE":"1"})]:
        ok, calls = nas(text, **env)
        assert not ok and not any(c.startswith("build ") for c in calls)
    (tmp_path / "docker-compose.workspace.yml").unlink()
    assert nas(flag) == (False, [])


@pytest.mark.parametrize(("private", "preview", "expected"), [
    ("a" * 64, "false:yes", "a" * 64),
    ("b" * 64, "true:yes", "b" * 64),
    ("", "true:yes", "freeframe-workspace-speakers"),
    ("", "false:yes", None),
    ("", "true:no", None),
    ("a" * 64 + "\n" + "b" * 64, "true:yes", None),
    ("error", "true:yes", None),
])
def test_manual_snapshot_selects_running_service(tmp_path, private, preview, expected):
    docker = tmp_path / "docker"
    docker.write_text("""#!/bin/sh
case "$1" in
  info) exit 0 ;;
  ps)
    case "$*" in
      *project=trial*service=workspace-private*) ;;
      *) exit 2 ;;
    esac
    [ "$PRIVATE" != error ] || exit 3
    printf '%s' "$PRIVATE" ;;
  inspect) echo "$PREVIEW" ;;
  exec)
    echo "$3" >> "$LOG"
    case "$7" in
      backup) echo snapshot ;;
      verify) grep -qx snapshot && echo verified ;;
      *) exit 4 ;;
    esac ;;
  *) exit 5 ;;
esac
""")
    docker.chmod(0o700)
    log = tmp_path / "used"
    result = subprocess.run(
        ["bash", str(ROOT / "nas-workspace-backup.sh"), str(tmp_path)],
        env=dict(os.environ, PATH=f"{tmp_path}:{os.environ['PATH']}", PRIVATE=private,
                 PREVIEW=preview, LOG=str(log), COMPOSE_PROJECT_NAME="trial"),
        capture_output=True, text=True,
    )
    files = list(tmp_path.glob("workspace-*/characters.sqlite"))
    if expected:
        assert result.returncode == 0, result.stderr
        assert log.read_text().splitlines() == [expected, expected]
        assert len(files) == 1 and files[0].read_text() == "snapshot\n"
    else:
        assert result.returncode != 0
        assert not log.exists() and not files

def test_off_preflight_never_builds_or_updates(nas, tmp_path):
    (tmp_path / "bin" / "git").write_text("#!/bin/sh\nexit 1\n")
    option = "--check-workspace-off"
    for flag in ("", "NEXT_PUBLIC_WORKSPACE=0"):
        ok, calls = nas(flag, branch=option)
        assert ok and len(calls) == 1 and calls[0].startswith("config ")
        assert "docker-compose.workspace.yml" not in calls[0]
    assert not nas("NEXT_PUBLIC_WORKSPACE=1", branch=option)[0]
    assert not nas("", branch=option, CONFIG_STATUS="1")[0]
    assert not nas("", branch="codex/preview-workspace")[0]
    (tmp_path / "docker-compose.workspace.yml").unlink()
    assert not nas("", branch=option)[0]


def test_pinned_workspace_channel(nas, tmp_path):
    settings = "NEXT_PUBLIC_WORKSPACE=1\nUPDATE_BRANCH=production/workspace\n"
    assert nas(settings, branch="main") == (False, [])
    assert nas(settings, watcher=True) == (False, [])
    assert nas(settings + "UPDATE_BRANCH=other\n", branch="production/workspace") == (False, [])
    assert nas(settings, branch="production/workspace")[0]
    assert nas(settings, branch="production/workspace", BAD_HEALTH="1")[0] is False


def test_existing_spool_must_be_external(nas, tmp_path):
    flag = "NEXT_PUBLIC_WORKSPACE=1\nFF_KEEP_STUDIO_QUEUE=1\n"
    assert nas(flag) == (False, [])
    shutil.copy(ROOT / "docker-compose.workspace-queue.yml", tmp_path)
    ok, calls = nas(flag)
    assert ok and all(c.endswith("docker-compose.workspace-queue.yml") for c in calls)
    assert nas(flag + "FF_KEEP_STUDIO_QUEUE=0\n") == (False, [])
