#!/usr/bin/env bash
# From the production FreeFrame checkout. Separate preview UI and private speaker approval service.
# All changes made through it are real changes to your project.
set -euo pipefail
BRANCH=codex/preview-workspace
NAME=freeframe-web-workspace-preview
IMAGE="$NAME:local"
SPEAKERS=freeframe-workspace-speakers
say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then DOCKER=(sudo docker); fi
owned() {
  local id name="${1:-$NAME}"
  id="$("${DOCKER[@]}" ps -aq --filter "name=^/$name\$")"
  [ -n "$id" ] || return 1
  [ "$("${DOCKER[@]}" inspect -f '{{index .Config.Labels "freeframe.workspace-preview"}}' "$id")" = yes ] || fail "Unrelated container under $name. Stopping."
}
if [ "${1:-}" = remove ]; then
  if owned; then "${DOCKER[@]}" rm -f "$NAME"; fi
  if owned "$SPEAKERS"; then "${DOCKER[@]}" rm -f "$SPEAKERS"; fi
  say "Workspace preview stopped."
  exit 0
fi
[ -f .env.prod ] || fail "Run in the FreeFrame directory."
[ -z "${1:-}" ] || fail "Use no arguments to start, or remove to stop."
SHA="$(git rev-parse --verify "refs/remotes/origin/$BRANCH^{commit}")"
say "Preparing $BRANCH $SHA"
TRAEFIK="$("${DOCKER[@]}" ps --filter label=com.docker.compose.service=traefik --format '{{.Names}}')"
[ -n "$TRAEFIK" ] && [[ "$TRAEFIK" != *$'\n'* ]] || fail "Expected one running FreeFrame Traefik."
NET="$("${DOCKER[@]}" inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' "$TRAEFIK")"
[ -n "$NET" ] && [[ "$NET" != *$'\n'* ]] || fail "Ambiguous network. No changes made."
API="$("${DOCKER[@]}" ps --filter "network=$NET" --filter label=com.docker.compose.service=api --format '{{.ID}}')"
[ -n "$API" ] && [[ "$API" != *$'\n'* ]] || fail "Expected one FreeFrame API on this network."
API_IMAGE="$("${DOCKER[@]}" inspect -f '{{.Image}}' "$API")"
say "Building the workspace frontend."
git archive "$SHA:apps/web" | "${DOCKER[@]}" build -f Dockerfile.prod \
  --build-arg NEXT_PUBLIC_API_URL=/api \
  --build-arg NEXT_PUBLIC_BASE_PATH=/workspace-preview \
  -t "$IMAGE" -
# Reuse the live API image for its auth, authorization and transcript memory.
# No migration, public port, Traefik route or change to the production API.
say "Starting private speaker approval service."
if owned "$SPEAKERS"; then "${DOCKER[@]}" rm -f "$SPEAKERS"; fi
# Pass only the required settings through a pipe. Never log or persist an env file.
"${DOCKER[@]}" inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API" |
  grep -E '^(DATABASE_URL|REDIS_URL|JWT_SECRET|JWT_ALGORITHM|TRANSCRIPTION_ENABLED|WHISPER_LANGUAGE)=' |
  "${DOCKER[@]}" create --name "$SPEAKERS" --network "$NET" --env-file /dev/stdin \
    --label freeframe.workspace-preview=yes --label traefik.enable=false \
    --cap-drop ALL --security-opt no-new-privileges:true --restart unless-stopped \
    "$API_IMAGE" python -m uvicorn workspace_speakers:app --host 0.0.0.0 --port 8000 --no-access-log >/dev/null
git archive "$SHA:apps/api" workspace_speakers.py | "${DOCKER[@]}" cp - "$SPEAKERS:/workspace/"
"${DOCKER[@]}" start "$SPEAKERS" >/dev/null
ready=no
for _ in $(seq 1 30); do
  if "${DOCKER[@]}" exec "$SPEAKERS" curl -fsS --max-time 3 http://127.0.0.1:8000/health >/dev/null 2>&1; then
    ready=yes
    break
  fi
  sleep 2
done
[ "$ready" = yes ] || fail "Speaker service failed its health check. The preview UI was not replaced."
say "Speaker approvals ready."
if owned; then "${DOCKER[@]}" rm -f "$NAME"; fi
"${DOCKER[@]}" run -d --name "$NAME" \
  --network "$NET" \
  --label freeframe.workspace-preview=yes \
  -e NEXT_PUBLIC_BASE_PATH=/workspace-preview \
  -e FF_WORKSPACE_SPEAKERS=1 \
  -e FF_STUDIO_SPOOL=/app/studio-spool \
  -v freeframe-workspace-studio:/app/studio-spool \
  -e API_INTERNAL_URL=http://api:8000 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --restart unless-stopped \
  --label traefik.enable=true \
  --label "traefik.docker.network=$NET" \
  --label 'traefik.http.routers.ffworkspace.rule=Path(`/workspace-preview`) || PathPrefix(`/workspace-preview/`)' \
  --label traefik.http.routers.ffworkspace.entrypoints=web \
  --label traefik.http.routers.ffworkspace.priority=100 \
  --label traefik.http.routers.ffworkspace.service=ffworkspace \
  --label 'traefik.http.routers.ffworkspace-secure.rule=Path(`/workspace-preview`) || PathPrefix(`/workspace-preview/`)' \
  --label traefik.http.routers.ffworkspace-secure.entrypoints=websecure \
  --label traefik.http.routers.ffworkspace-secure.tls=true \
  --label traefik.http.routers.ffworkspace-secure.priority=100 \
  --label traefik.http.routers.ffworkspace-secure.service=ffworkspace \
  --label traefik.http.services.ffworkspace.loadbalancer.server.port=3000 \
  "$IMAGE" >/dev/null

say "Waiting for it to answer"
for _ in $(seq 1 60); do
  if "${DOCKER[@]}" exec "$NAME" wget -q --spider "http://127.0.0.1:3000/workspace-preview/login" 2>/dev/null; then
    say "Ready: open  http://<your server>/workspace-preview  (preview $SHA)."
    say "Use a separate browser window. Edits and comments affect the real project."
    exit 0
  fi
  sleep 2
done
"${DOCKER[@]}" logs --tail 40 "$NAME" >&2 || true
fail "the preview didn't come up; production is unaffected. 'bash /tmp/ff-workspace.sh remove' cleans it away."
