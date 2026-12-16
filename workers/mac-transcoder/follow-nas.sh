#!/bin/bash
# ============================================================
# Keep the Mac Studio's worker on the same code as the NAS (fork).
# ============================================================
# The NAS's API says in Redis which commit it runs (deploy:commit). Every few
# minutes this asks the worker for it and, when it changed, switches the
# worker to the image GitHub built from that commit
# (ghcr.io/smithandahalf/freeframe-api-worker:<commit>), then restarts it.
# It waits while the worker is transcoding, and for the image to be built.
#
# Install once, on the Mac (runs every 5 minutes, and at login):
#   bash ~/freeframe-worker/follow-nas.sh --install
# Remove:
#   bash ~/freeframe-worker/follow-nas.sh --uninstall
# What it did: ~/freeframe-worker/follow-nas.log
# ============================================================
set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
IMAGE="ghcr.io/smithandahalf/freeframe-api-worker"
LOCAL="freeframe-mac-worker:local"
LABEL="com.smithandahalf.freeframe-follow-nas"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$DIR/follow-nas.log"
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"

log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M')" "$*" >> "$LOG"; }

case "${1:-}" in
  --install)
    mkdir -p "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$DIR/follow-nas.sh</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>$DIR/follow-nas.err</string>
</dict>
</plist>
PL
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Installed: the worker now follows the NAS every 5 minutes. Log: $LOG"
    exit 0 ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed."
    exit 0 ;;
esac

cd "$DIR" || exit 0
docker info >/dev/null 2>&1 || exit 0          # Docker Desktop not running
cid="$(docker compose ps -q worker 2>/dev/null | head -1)"
[ -n "$cid" ] || exit 0

want="$(docker exec "$cid" sh -c 'cd /workspace && python -c "from apps.api.services.redis_service import get_redis; print(get_redis().get(\"deploy:commit\") or \"\")"' 2>/dev/null | tail -1)"
[[ "$want" =~ ^[0-9a-f]{40}$ ]] || exit 0
have="$(cat .following 2>/dev/null || true)"
[ "$want" = "$have" ] && exit 0

# Not in the middle of a transcode: try again next time.
if docker exec "$cid" sh -c 'cat /proc/[0-9]*/comm 2>/dev/null | grep -qx ffmpeg'; then
  exit 0
fi

if docker pull -q "$IMAGE:$want" >/dev/null 2>&1; then
  src="$IMAGE:$want"
else
  # Not built yet. Wait for it, up to 40 minutes, then take the newest.
  wait_file=".waiting-$want"
  [ -f "$wait_file" ] || date +%s > "$wait_file"
  (( $(date +%s) - $(cat "$wait_file") > 2400 )) || exit 0
  docker pull -q "$IMAGE:main" >/dev/null 2>&1 || { log "couldn't pull $IMAGE:main"; exit 0; }
  src="$IMAGE:main"
fi

docker tag "$src" "$LOCAL"
if docker compose up -d --force-recreate worker >/dev/null 2>&1; then
  echo "$want" > .following
  rm -f .waiting-*
  log "now on ${want:0:7} (the NAS's version), from $src"
else
  log "couldn't restart the worker on ${want:0:7}"
fi
