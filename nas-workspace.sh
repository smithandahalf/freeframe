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
[[ -z "${1:-}" || "$1" == check ]] || fail "Use check to test discovery, no arguments to start, or remove to stop."
SHA="$(git rev-parse --verify "refs/remotes/origin/$BRANCH^{commit}")"
say "Preparing $BRANCH $SHA"
TRAEFIK="$("${DOCKER[@]}" ps --filter label=com.docker.compose.service=traefik --format '{{.Names}}')"
[ -n "$TRAEFIK" ] && [[ "$TRAEFIK" != *$'\n'* ]] || fail "Expected one running FreeFrame Traefik."
NET="$("${DOCKER[@]}" inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' "$TRAEFIK")"
[ -n "$NET" ] && [[ "$NET" != *$'\n'* ]] || fail "Ambiguous network. No changes made."
# Inspect the exact network instead of combining docker ps filters. A NAS
# can also have a second project, one-off jobs or multiple API replicas.
PROJECT="$("${DOCKER[@]}" inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$TRAEFIK")"
[[ -n "$PROJECT" && "$PROJECT" != '<no value>' ]] || fail "Cannot identify Traefik's Compose project on $NET."
MEMBERS="$("${DOCKER[@]}" network inspect -f '{{range $id, $c := .Containers}}{{println $id}}{{end}}' "$NET")"
[ -n "$MEMBERS" ] || fail "Docker returned no containers for network $NET."
# Inspect only metadata until the production service has been identified.
ids=()
while read -r member; do
  if [[ -n "$member" ]]; then ids+=("$member"); fi
done <<< "$MEMBERS"
META="$("${DOCKER[@]}" inspect -f '{{.Id}}|{{.Name}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.oneoff"}}|{{.State.Status}}|{{.Image}}|{{range $key, $net := .NetworkSettings.Networks}}{{range $net.Aliases}}{{$key}}={{.}} {{end}}{{end}}' "${ids[@]}")"
API=
API_IMAGE=
API_NAME=
ALIAS_ID=
ALIAS_NAME=
ALIAS_IMAGE=
SERVICES=
while IFS='|' read -r id name project service oneoff state image aliases; do
  [[ "$project" == "$PROJECT" && "$state" == running && "$oneoff" != [Tt][Rr][Uu][Ee] ]] || continue
  SERVICES+=" ${name#/}($service)"
  if [[ "$service" != api ]]; then
    if [[ " $aliases " == *" $NET=api "* ]]; then
      [[ -z "$ALIAS_ID" ]] || fail "Multiple services use the api alias on $NET for $PROJECT:$SERVICES"
      ALIAS_ID="$id"
      ALIAS_NAME="${name#/}"
      ALIAS_IMAGE="$image"
    fi
    continue
  fi
  if [[ -n "$API" && "$image" != "$API_IMAGE" ]]; then
    fail "Different API images on $NET for $PROJECT ($API_NAME and ${name#/}). Wait for the production update to finish."
  fi
  API="$id"
  API_NAME="${name#/}"
  API_IMAGE="$image"
done <<< "$META"
if [[ -n "$ALIAS_ID" ]]; then
  [[ -z "$API" ]] || fail "Both $API_NAME and $ALIAS_NAME claim the API on $NET. No changes made."
  API="$ALIAS_ID"
  API_NAME="$ALIAS_NAME"
  API_IMAGE="$ALIAS_IMAGE"
fi
[[ -n "$API" && -n "$API_IMAGE" ]] || fail "No running API for project $PROJECT on $NET. Found:${SERVICES:- none}. No changes made."
say "Using API ${API_NAME#/} on $NET (project $PROJECT)."
if [[ "${1:-}" == check ]]; then exit 0; fi
say "Building the workspace frontend."
git archive "$SHA:apps/web" | "${DOCKER[@]}" build -f Dockerfile.prod \
  --build-arg NEXT_PUBLIC_API_URL=/api \
  --build-arg NEXT_PUBLIC_BASE_PATH=/workspace-preview \
  --build-arg NEXT_PUBLIC_SECURE_PLAYBACK=1 \
  --label "freeframe.workspace.revision=$SHA" -t "$IMAGE" -
# Catch a stale or incomplete build before replacing either preview container.
route_check=$("${DOCKER[@]}" run --rm --network none --entrypoint node "$IMAGE" \
  -e 'console.log(require("fs").existsSync("/app/.next/server/app/api/workspace-transcription/route.js") ? "present" : "missing")') ||
  fail "Docker could not check the new image. Check sudo and Docker access. Existing preview left running."
case "$route_check" in
  present) ;;
  missing) fail "New image lacks the transcription route. Existing preview left running." ;;
  *) fail "Unexpected image check result. Existing preview left running." ;;
esac
# Reuse the live API image for its auth, authorization and transcript memory.
# No migration, public port, Traefik route or change to the production API.
say "Checking the persistent project character library."
# Initialize only the dedicated volume root with the installed API user's UID.
"${DOCKER[@]}" run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN \
  -v freeframe-workspace-library:/library --entrypoint python "$API_IMAGE" -c '
import os,pwd
user=pwd.getpwnam("appuser")
os.chown("/library",user.pw_uid,user.pw_gid)'
"${DOCKER[@]}" run --rm --network none --cap-drop ALL -v freeframe-workspace-library:/library \
  --entrypoint python "$API_IMAGE" -c 'import sqlite3,cryptography; sqlite3.connect("/library/characters.sqlite").close()'
# Independent from either web container. A preview removal must not disable
# backups. The library is read-only and this worker has no network.
backup_name=freeframe-character-backup
backup_dir="$PWD/backups/character-nightly"
[[ ! -L "$PWD/backups" && ! -L "$backup_dir" ]] || fail "Expected local backup folders."
(umask 077; mkdir -p "$backup_dir")
backup_script=$(git show "$SHA:tools/workspace_snapshot.py")
# Initialize only the new backup folder. Do not change parent permissions.
"${DOCKER[@]}" run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add FOWNER \
  -v "$backup_dir:/backups" --entrypoint python "$API_IMAGE" -c '
import os,pwd
u=pwd.getpwnam("appuser")
os.chmod("/backups",0o700)
os.chown("/backups",u.pw_uid,u.pw_gid)'
if owned "$backup_name"; then "${DOCKER[@]}" rm -f "$backup_name" >/dev/null; fi
"${DOCKER[@]}" inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API" |
  grep -E '^(JWT_SECRET|TZ|BACKUP_HOUR|BACKUP_KEEP)=' |
  "${DOCKER[@]}" run -d --network none --cap-drop ALL --security-opt no-new-privileges:true \
    --restart unless-stopped --name "$backup_name" --label freeframe.workspace-preview=yes \
    -v freeframe-workspace-library:/library:ro -v "$backup_dir:/backups" \
    -e FF_CAST_DB=/library/characters.sqlite --env-file /dev/stdin \
    -e DATABASE_URL=postgresql://localhost/unused -e REDIS_URL=redis://localhost/0 \
    --entrypoint python "$API_IMAGE" -B -c "$backup_script" nightly >/dev/null
say "Nightly character backup worker started. Check its log for verification."

say "Starting private speaker approval service."
if owned "$SPEAKERS"; then "${DOCKER[@]}" rm -f "$SPEAKERS"; fi
# Pass only the required settings through a pipe. Never log or persist an env file.
"${DOCKER[@]}" inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API" |
  grep -E '^(DATABASE_URL|REDIS_URL|JWT_SECRET|JWT_ALGORITHM|TRANSCRIPTION_ENABLED|WHISPER_LANGUAGE|S3_STORAGE|S3_BUCKET|S3_ENDPOINT|S3_ACCESS_KEY|S3_SECRET_KEY|S3_REGION)=' |
  "${DOCKER[@]}" create --name "$SPEAKERS" --network "$NET" --env-file /dev/stdin \
    -v freeframe-workspace-library:/library -e FF_CAST_DB=/library/characters.sqlite \
    --label freeframe.workspace-preview=yes --label traefik.enable=false \
    --cap-drop ALL --security-opt no-new-privileges:true --restart unless-stopped \
    "$API_IMAGE" python -m uvicorn workspace_speakers:app --host 0.0.0.0 --port 8000 --no-access-log >/dev/null
git archive "$SHA:apps/api" workspace_speakers.py workspace_cast.py workspace_music.py workspace_playback.py | "${DOCKER[@]}" cp - "$SPEAKERS:/workspace/"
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
say "Speaker approvals, character storage and music library ready."
if owned; then "${DOCKER[@]}" rm -f "$NAME"; fi
"${DOCKER[@]}" run -d --name "$NAME" \
  --network "$NET" \
  --label freeframe.workspace-preview=yes \
  -e NEXT_PUBLIC_BASE_PATH=/workspace-preview \
  -e NEXT_PUBLIC_SECURE_PLAYBACK=1 \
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
    # No token or request body: the worker route must reject this before
    # contacting the API. A login page alone also passes on older builds.
    "${DOCKER[@]}" exec "$NAME" node -e '
      fetch("http://127.0.0.1:3000/workspace-preview/api/workspace-transcription",
        {method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)})
        .then(r=>{ if(r.status!==401){ console.error("Unexpected transcription status",r.status); process.exitCode=1 } })
        .catch(()=>{ process.exitCode=1 })
    ' || fail "The preview started but its transcription route is unavailable. Do not retry yet."
    say "Transcription route verified."
    "${DOCKER[@]}" exec "$NAME" node -e '
      fetch("http://127.0.0.1:3000/workspace-preview/api/workspace-characters",
        {method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)})
        .then(r=>{if(r.status!==401)process.exitCode=1}).catch(()=>{process.exitCode=1})' ||
      fail "The project character storage route is unavailable."
    say "Character library route verified."
    "${DOCKER[@]}" exec "$NAME" node -e '
      fetch("http://127.0.0.1:3000/workspace-preview/api/workspace-music",
        {method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)})
        .then(r=>{if(r.status!==401)process.exitCode=1}).catch(()=>{process.exitCode=1})' ||
      fail "The project music route is unavailable."
    say "Music library route verified."
    "${DOCKER[@]}" exec "$NAME" node -e '
      fetch("http://127.0.0.1:3000/workspace-preview/api/workspace-playback",
        {method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)})
        .then(r=>{if(r.status!==401)process.exitCode=1}).catch(()=>{process.exitCode=1})' ||
      fail "The protected playback route is unavailable."
    say "Playback route verified."
    say "Ready: open  https://<your server>/workspace-preview  (preview $SHA)."
    say "Use a separate browser window. Edits and comments affect the real project."
    exit 0
  fi
  sleep 2
done
"${DOCKER[@]}" logs --tail 40 "$NAME" >&2 || true
fail "the preview didn't come up; production is unaffected. 'bash /tmp/ff-workspace.sh remove' cleans it away."
