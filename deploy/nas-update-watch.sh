#!/usr/bin/env bash
# ============================================================
# nas-update-watch.sh - run the update FreeFrame's "Update now" asked for
# ============================================================
# Set up once in DSM: Control Panel > Task Scheduler > Create >
# Triggered Task > User-defined script.
#   User:   root
#   Event:  Boot-up
#   Script: bash /volume1/docker/freeframe/deploy/nas-update-watch.sh --loop
# Then select the task and Run it once, so it starts without a reboot.
# (--loop keeps checking every 20 seconds; only one copy runs. Without it
# the script checks once, for a scheduled task if you'd rather.)
#
# Each run: notes that it looked (heartbeat.json). If the app left
# update-requests/request.json, it runs ./nas-update.sh with the output in
# update-requests/update.log and the state in status.json, which the app
# shows. One update at a time. Files git changes, and new code folders, go
# back to the folder's owner, so running ./nas-update.sh by hand still works.
# ============================================================
set -uo pipefail

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$REPO/update-requests"
mkdir -p "$DIR" && chmod 777 "$DIR"
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

if [ "${1:-}" = "--loop" ]; then
  # Stays running in the foreground: DSM shows the task as running, and
  # nothing is left behind for DSM to clean up when a task ends (a copy sent
  # to the background could be stopped that way). --detach, for a terminal,
  # starts it in its own session and returns.
  if [ "${2:-}" = "--detach" ]; then
    setsid nohup bash "$SELF" --loop >> "$DIR/watch.log" 2>&1 < /dev/null &
    echo "Started the update watcher (log: $DIR/watch.log)"
    exit 0
  fi
  exec >> "$DIR/watch.log" 2>&1
  chmod 644 "$DIR/watch.log" 2>/dev/null || true
  exec 8>"$DIR/.loop.lock"
  flock -n 8 || { echo "$(now) another watcher is running"; exit 0; }
  echo "$(now) watching for update requests"
  while true; do
    bash "$SELF" || true
    sleep 20
  done
fi
printf '{"at":"%s"}\n' "$(now)" > "$DIR/heartbeat.json"
chmod 666 "$DIR/heartbeat.json"
# Which version is running, for the app, if nothing has said yet (a server
# last updated before the app showed its version).
if [ ! -f "$DIR/version.json" ] && [ ! -f "$DIR/.request.running" ]; then
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$REPO" \
    bash "$REPO/deploy/write-version.sh" || true
fi

[ -f "$DIR/request.json" ] || exit 0
exec 9>"$DIR/.lock"
flock -n 9 || exit 0

BRANCH="$(sed -n 's/.*"branch"[^"]*"\([^"]*\)".*/\1/p' "$DIR/request.json")"
case "$BRANCH" in ""|*[!A-Za-z0-9._/-]*) BRANCH=main ;; esac
mv "$DIR/request.json" "$DIR/.request.running"

STARTED="$(now)"
# How long the last good update's log was, so the page can show progress.
EXPECT="$(sed -n 's/.*"lines":\([0-9]*\).*/\1/p' "$DIR/status.json" 2>/dev/null | head -n 1)"
LAST_STATE="$(sed -n 's/.*"state":"\([a-z]*\)".*/\1/p' "$DIR/status.json" 2>/dev/null | head -n 1)"
[ "$LAST_STATE" = "done" ] || EXPECT="$(sed -n 's/.*"expect_lines":\([0-9]*\).*/\1/p' "$DIR/status.json" 2>/dev/null | head -n 1)"
case "$EXPECT" in ""|*[!0-9]*) EXPECT=0 ;; esac
status() { printf '{"state":"%s","branch":"%s","started_at":"%s","finished_at":%s,"commit":"%s","expect_lines":%s,"lines":%s}\n' \
  "$1" "$BRANCH" "$STARTED" "$2" "$3" "$EXPECT" "${4:-0}" > "$DIR/status.json"; chmod 666 "$DIR/status.json"; }
status running null ""
: > "$DIR/update.log"; chmod 666 "$DIR/update.log"

OWNER="$(stat -c %u:%g "$REPO")"
# Root runs git here; let it work in a folder another user owns.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$REPO"

cd "$REPO" || exit 1
if ./nas-update.sh "$BRANCH" >> "$DIR/update.log" 2>&1; then STATE="done"; else STATE=failed; fi
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || true)"

# Give back what git wrote to the folder's owner: the files, and the code
# folders around them (fork), since a folder new in this update is root's
# otherwise, and the next ./nas-update.sh by hand can't replace what's in it.
# Only the top-level folders git tracks (apps, packages, deploy…): never
# update-requests or anything else that isn't code.
chown -R "$OWNER" .git 2>/dev/null || true
git ls-files -z | xargs -0 -r chown -h "$OWNER" 2>/dev/null || true
git ls-files | awk -F/ 'NF > 1 { print $1 }' | sort -u | while IFS= read -r top; do
  [ -d "$top" ] && [ ! -L "$top" ] && chown -R "$OWNER" "$top" 2>/dev/null || true
done

status "$STATE" "\"$(now)\"" "$COMMIT" "$(wc -l < "$DIR/update.log" | tr -d ' ')"
rm -f "$DIR/.request.running"
