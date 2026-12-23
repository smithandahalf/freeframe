#!/usr/bin/env bash
# ============================================================
# nas-preview.sh - a preview of the web app beside production (fork)
# ============================================================
# Serves the branch preview/playback (#384, #389, #399 and #401 on main, with
# temporary playback diagnostics) at  http://<your server>/preview , next to the normal app at
# http://<your server>/ . Run it from the FreeFrame folder on the NAS:
#
#   bash nas-preview.sh           # build (or rebuild) and start the preview
#   bash nas-preview.sh remove    # stop it and delete it again
#
# What it does, and what it leaves alone:
#   - checks the branch out into a SEPARATE folder (../freeframe-preview,
#     a git worktree); the production folder's files are never touched
#   - builds ONE extra image, freeframe-web-preview, from that folder
#   - starts ONE extra container, freeframe-web-preview, on the production
#     network, and tells Traefik to send /preview to it
#   - production's containers are not rebuilt, restarted or changed; no
#     database migration; media are not touched
#
# The preview is only the web app (the PRs change nothing else): it talks to
# the same API, database and media as production. Watching and seeking only
# read; a comment, mark or setting made in the preview is saved for real,
# exactly as in production.
# ============================================================
set -euo pipefail
umask 022

BRANCH="preview/playback"
NAME="freeframe-web-preview"
IMAGE="freeframe-web-preview:latest"

say()  { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel 2>/dev/null)" || fail "run this from the FreeFrame folder on the NAS"
WT="$(cd .. && pwd)/freeframe-preview"

DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  DOCKER=(sudo docker)
  sudo -v
  # The build outlasts sudo's memory of the password: keep it fresh, so it
  # isn't asked for again, unattended, at the end.
  ( while sudo -n -v 2>/dev/null; do sleep 45; done ) &
  KEEP=$!
  trap 'kill "$KEEP" 2>/dev/null || true' EXIT
fi

if [ "${1:-}" = "remove" ]; then
  say "Removing the preview (production is not touched)"
  "${DOCKER[@]}" rm -f "$NAME" >/dev/null 2>&1 || true
  "${DOCKER[@]}" image rm "$IMAGE" >/dev/null 2>&1 || true
  if [ -d "$WT" ]; then git worktree remove --force "$WT"; fi
  git worktree prune
  say "Done. http://<your server>/preview is gone; the Mac app's server can go back to the normal address."
  exit 0
fi

[ -f .env.prod ] || fail ".env.prod not found in $(pwd)"

say "Fetching $BRANCH (production's checkout stays as it is)"
git fetch origin "$BRANCH"
# By its id: FETCH_HEAD belongs to this folder, and the preview's own folder
# has none (a second run failed on it).
NEW="$(git rev-parse FETCH_HEAD)"
if [ -d "$WT" ]; then
  git -C "$WT" checkout --quiet --force --detach "$NEW"
else
  git worktree add --quiet --detach "$WT" "$NEW"
fi
SHA="$(git -C "$WT" rev-parse --short HEAD)"
say "Preview code: $BRANCH at $SHA"

# Production's Traefik, and the network it reaches the app on.
TRAEFIK="$("${DOCKER[@]}" ps --filter "label=com.docker.compose.service=traefik" --format '{{.Names}}' | head -n 1)"
[ -n "$TRAEFIK" ] || fail "production's Traefik container isn't running; is FreeFrame up?"
NET="$("${DOCKER[@]}" inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' "$TRAEFIK" | head -n 1)"
[ -n "$NET" ] || fail "couldn't find Traefik's network"
say "Production Traefik: $TRAEFIK, network $NET"

say "Building the preview web image (a few minutes)"
"${DOCKER[@]}" build \
  -f "$WT/apps/web/Dockerfile.prod" \
  --build-arg NEXT_PUBLIC_API_URL=/api \
  --build-arg NEXT_PUBLIC_BASE_PATH=/preview \
  --build-arg NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS=1 \
  --build-arg "NEXT_PUBLIC_PREVIEW_LABEL=$BRANCH $SHA" \
  -t "$IMAGE" "$WT/apps/web"

say "Starting the preview at /preview"
# The build can outlast sudo's memory of the password: asked for once, here,
# until it's right. Then a removal that fails says so.
if [ "${DOCKER[0]}" = sudo ]; then until sudo -v; do :; done; fi
if [ -n "$("${DOCKER[@]}" ps -aq --filter "name=^/$NAME\$")" ]; then
  "${DOCKER[@]}" rm -f "$NAME" >/dev/null || fail "couldn't remove the old preview container; production is unaffected. Run this again."
fi
"${DOCKER[@]}" run -d --name "$NAME" \
  --network "$NET" \
  --env-file .env.prod \
  -e NEXT_PUBLIC_BASE_PATH=/preview \
  -e API_INTERNAL_URL=http://api:8000 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --restart unless-stopped \
  --label traefik.enable=true \
  --label "traefik.docker.network=$NET" \
  --label 'traefik.http.routers.ffpreview.rule=PathPrefix(`/preview`)' \
  --label traefik.http.routers.ffpreview.entrypoints=web \
  --label traefik.http.routers.ffpreview.priority=100 \
  --label traefik.http.routers.ffpreview.service=ffpreview \
  --label 'traefik.http.routers.ffpreview-secure.rule=PathPrefix(`/preview`)' \
  --label traefik.http.routers.ffpreview-secure.entrypoints=websecure \
  --label traefik.http.routers.ffpreview-secure.tls=true \
  --label traefik.http.routers.ffpreview-secure.priority=100 \
  --label traefik.http.routers.ffpreview-secure.service=ffpreview \
  --label traefik.http.services.ffpreview.loadbalancer.server.port=3000 \
  "$IMAGE" >/dev/null

say "Waiting for it to answer"
for _ in $(seq 1 60); do
  if "${DOCKER[@]}" exec "$NAME" wget -q --spider "http://127.0.0.1:3000/preview/login" 2>/dev/null; then
    say "Ready: open  http://<your server>/preview  (preview $SHA)."
    say "Every preview page shows 'Preview · playback diagnostics' in its bottom-left corner. No label: not the preview."
    exit 0
  fi
  sleep 2
done
"${DOCKER[@]}" logs --tail 40 "$NAME" >&2 || true
fail "the preview didn't come up; production is unaffected. 'bash nas-preview.sh remove' cleans it away."
