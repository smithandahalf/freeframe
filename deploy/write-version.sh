#!/usr/bin/env bash
# ============================================================
# write-version.sh - note which commit this server is running (fork)
# ============================================================
# Writes update-requests/version.json, which the app shows as its version
# and compares with GitHub to say when an update is available.
# nas-update.sh runs it after a successful restart; the update watcher runs
# it once if the file is missing (assuming what's checked out is running).
# Usage: deploy/write-version.sh [branch]
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$REPO/update-requests"
mkdir -p "$DIR" 2>/dev/null || true
cd "$REPO" || exit 1
esc() { sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037'; }
SHA="$(git rev-parse HEAD 2>/dev/null)" || exit 1
BRANCH="${1:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null)}"
TITLE="$(git log -1 --format=%s | esc)"
DATE="$(git log -1 --format=%cI)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TMP="$DIR/.version.json.tmp"
printf '{"commit":"%s","branch":"%s","title":"%s","date":"%s","deployed_at":"%s"}\n' \
  "$SHA" "$(printf '%s' "$BRANCH" | esc)" "$TITLE" "$DATE" "$NOW" > "$TMP" \
  && chmod 666 "$TMP" && mv -f "$TMP" "$DIR/version.json"
