#!/usr/bin/env bash
# ============================================================
# Run the Mac Studio's FreeFrame transcode worker from this fork.
# ============================================================
# Usage, on the Mac:
#   ~/freeframe-src/workers/mac-transcoder/update.sh
#
# Until now the Mac worker ran the upstream image
# (ghcr.io/techiebutler/freeframe-api:1.23.1), so the fork's transcoder changes
# never ran there. This script:
#   1. updates ~/freeframe-src (git pull, fast-forward only)
#   2. builds the worker image from it (apps/api/Dockerfile.prod, native arm64)
#   3. rewrites ~/freeframe-worker/docker-compose.yml to use that image and to
#      take ONLY the Mac's queue (transcoding_b) -- the upstream setup had no
#      -Q, so it could also pick up the NAS's jobs with older code
#   4. recreates the container, keeping ~/freeframe-worker/.env.worker as is
#
# The first run backs the old compose file up to docker-compose.yml.upstream.
# To go back:  cd ~/freeframe-worker && cp docker-compose.yml.upstream docker-compose.yml && docker compose up -d --force-recreate
#
# Settings (environment, optional):
#   MAC_WORKER_CONCURRENCY   parallel transcodes (default 4)
# ============================================================
set -euo pipefail

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="${FREEFRAME_WORKER_DIR:-$HOME/freeframe-worker}"
IMAGE="freeframe-mac-worker:local"
CONCURRENCY="${MAC_WORKER_CONCURRENCY:-4}"
MARK="# Managed by freeframe workers/mac-transcoder/update.sh"

say()  { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || fail "Docker is not installed"
docker info >/dev/null 2>&1 || fail "Docker is not running (start Docker Desktop)"
[ -f "$WORK/.env.worker" ] || fail "$WORK/.env.worker not found"

say "Updating $SRC"
git -C "$SRC" pull --ff-only -q
git -C "$SRC" log --oneline -1

say "Building $IMAGE (the first build takes a few minutes)"
docker build -q -t "$IMAGE" -f "$SRC/apps/api/Dockerfile.prod" "$SRC" >/dev/null
echo "built"

if [ -f "$WORK/docker-compose.yml" ] && ! grep -q "$MARK" "$WORK/docker-compose.yml"; then
  cp "$WORK/docker-compose.yml" "$WORK/docker-compose.yml.upstream"
  echo "Saved the old compose file as docker-compose.yml.upstream"
fi

say "Writing $WORK/docker-compose.yml"
cat > "$WORK/docker-compose.yml" <<YML
$MARK
# Re-run update.sh to change it; edits here are overwritten.
services:
  worker:
    image: $IMAGE
    restart: unless-stopped
    env_file:
      - .env.worker
    environment:
      - PYTHONPATH=/workspace
    # Only the Mac's queue. The NAS worker takes "transcoding".
    command: >
      sh -c "cd /workspace && exec celery -A apps.api.tasks.celery_app worker
      -Q transcoding_b -n mac@%h --concurrency=$CONCURRENCY --loglevel=info"
YML

say "Restarting the worker"
(cd "$WORK" && docker compose up -d --force-recreate --remove-orphans)

sleep 12
say "Status"
docker ps --filter "label=com.docker.compose.project.working_dir=$WORK" --format '{{.Names}}  {{.Image}}  {{.Status}}'
docker compose -f "$WORK/docker-compose.yml" logs --tail 40 worker 2>&1 | grep -E "transcoding_b|ready|ERROR|Error" | tail -5 || true
echo
echo "The worker should list only 'transcoding_b' under [queues] and end with 'ready'."
