#!/usr/bin/env bash
# From the production FreeFrame checkout. Only the preview UI is separate.
# All changes made through it are real changes to your project.
set -euo pipefail
BRANCH=codex/character-directory
NAME=freeframe-web-character-lab
IMAGE="$NAME:local"
say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then DOCKER=(sudo docker); fi
owned() {
  local id
  id="$("${DOCKER[@]}" ps -aq --filter "name=^/$NAME\$")"
  [ -n "$id" ] || return 1
  [ "$("${DOCKER[@]}" inspect -f '{{index .Config.Labels "freeframe.character-lab"}}' "$id")" = yes ] || fail "Unrelated container under $NAME. Stopping."
}
if [ "${1:-}" = remove ]; then
  if owned; then "${DOCKER[@]}" rm -f "$NAME"; fi
  say "Character preview stopped."
  exit 0
fi
[ -f .env.prod ] || fail "Run in the FreeFrame directory."
[ -z "${1:-}" ] || fail "Use no arguments to start, or remove to stop."
SHA="$(git rev-parse --verify "refs/remotes/origin/$BRANCH^{commit}")"
if [ -n "${CHARACTER_PREVIEW_SHA:-}" ] && [ "$SHA" != "$CHARACTER_PREVIEW_SHA" ]; then
  fail "Preview branch has moved. Check its current revision before building."
fi
say "Preparing $BRANCH $SHA"
TRAEFIK="$("${DOCKER[@]}" ps --filter label=com.docker.compose.service=traefik --format '{{.Names}}')"
[ -n "$TRAEFIK" ] && [[ "$TRAEFIK" != *$'\n'* ]] || fail "Expected one running FreeFrame Traefik."
NET="$("${DOCKER[@]}" inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' "$TRAEFIK")"
[ -n "$NET" ] && [[ "$NET" != *$'\n'* ]] || fail "Ambiguous network. No changes made."
say "Building only the character lab frontend."
git archive "$SHA:apps/web" | "${DOCKER[@]}" build -f Dockerfile.prod \
  --build-arg NEXT_PUBLIC_API_URL=/api \
  --build-arg NEXT_PUBLIC_BASE_PATH=/character-lab \
  -t "$IMAGE" -
# Keep the previous preview serving until the new image answers on its own.
probe="${NAME}-check-$$"
cleanup_probe() { "${DOCKER[@]}" rm -f "$probe" >/dev/null 2>&1 || true; }
"${DOCKER[@]}" run -d --name "$probe" --network none -e NEXT_PUBLIC_BASE_PATH=/character-lab \
  --cap-drop ALL --security-opt no-new-privileges:true "$IMAGE" >/dev/null
trap cleanup_probe EXIT
ready=no
for _ in $(seq 1 45); do
  if "${DOCKER[@]}" exec "$probe" wget -q --spider http://127.0.0.1:3000/character-lab/login; then
    ready=yes
    break
  fi
  sleep 1
done
[ "$ready" = yes ] || fail "The new web image did not answer. No running preview was replaced."
cleanup_probe
trap - EXIT
if owned; then "${DOCKER[@]}" rm -f "$NAME"; fi
"${DOCKER[@]}" run -d --name "$NAME" \
  --network "$NET" \
  --label freeframe.character-lab=yes \
  -e NEXT_PUBLIC_BASE_PATH=/character-lab \
  -e API_INTERNAL_URL=http://api:8000 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --restart unless-stopped \
  --label traefik.enable=true \
  --label "traefik.docker.network=$NET" \
  --label 'traefik.http.routers.ffcharacters.rule=Path(`/character-lab`) || PathPrefix(`/character-lab/`)' \
  --label traefik.http.routers.ffcharacters.entrypoints=web \
  --label traefik.http.routers.ffcharacters.priority=100 \
  --label traefik.http.routers.ffcharacters.service=ffcharacters \
  --label 'traefik.http.routers.ffcharacters-secure.rule=Path(`/character-lab`) || PathPrefix(`/character-lab/`)' \
  --label traefik.http.routers.ffcharacters-secure.entrypoints=websecure \
  --label traefik.http.routers.ffcharacters-secure.tls=true \
  --label traefik.http.routers.ffcharacters-secure.priority=100 \
  --label traefik.http.routers.ffcharacters-secure.service=ffcharacters \
  --label traefik.http.services.ffcharacters.loadbalancer.server.port=3000 \
  "$IMAGE" >/dev/null

say "Waiting for it to answer"
for _ in $(seq 1 60); do
  if "${DOCKER[@]}" exec "$NAME" wget -q --spider "http://127.0.0.1:3000/character-lab/login" 2>/dev/null; then
    say "Ready: open  https://<your server>/character-lab  (preview $SHA)."
    say "Use a separate browser window. Edits and comments affect the real project."
    exit 0
  fi
  sleep 2
done
"${DOCKER[@]}" logs --tail 40 "$NAME" >&2 || true
fail "the preview didn't come up; production is unaffected. 'bash /tmp/ff-character-lab.sh remove' cleans it away."
