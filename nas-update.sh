#!/usr/bin/env bash
# ============================================================
# nas-update.sh - deploy a branch of this fork on the Synology NAS
# ============================================================
# Usage, from the repo folder on the NAS:
#   ./nas-update.sh                 # follow the configured update branch
#   ./nas-update.sh feat/something  # test a branch Claude pushed
#
#   ./nas-update.sh --check-workspace-off   # inspect local Compose only
#
# What it does:
#   1. fetches from origin (smithandahalf/freeframe)
#   2. checks out the branch at exactly what is on GitHub
#   3. rebuilds and restarts every service with ONE consistent command
#      (same compose files and the same env file for all containers)
#
# It never commits, pushes, or touches docker-compose.yml,
# docker-compose.override.yml or .env.prod (those are local to the NAS).
# It stops instead of overwriting anything you changed by hand.
# ============================================================
set -euo pipefail

cd "$(dirname "$0")"

# Files git writes must be readable by everyone: the images COPY them with
# their modes, and the Celery containers run as an unprivileged user. DSM's
# default umask leaves new files owner-only, which crash-loops those workers
# with "Permission denied" on the first update that touches a file.
umask 022

BRANCH="${1:-main}"
REMOTE="origin"

say()  { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

if [[ "$BRANCH" == codex/preview-workspace ]]; then
  fail "Use nas-workspace.sh for the preview. Production needs a validated release."
fi

# --- docker: use sudo only when the current user can't reach the daemon ---
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  DOCKER=(sudo docker)
  # Ask for the password once, now, and keep sudo's ticket fresh while a long
  # build runs, so no prompt turns up (and times out) halfway through.
  sudo -v
  while true; do sleep 60; sudo -n true 2>/dev/null || exit; done &
  SUDO_KEEPALIVE=$!
  trap 'kill "$SUDO_KEEPALIVE" 2>/dev/null' EXIT
fi

# --- compose: Synology may ship the v2 plugin or the docker-compose binary ---
if "${DOCKER[@]}" compose version >/dev/null 2>&1; then
  COMPOSE=("${DOCKER[@]}" compose)
elif command -v docker-compose >/dev/null 2>&1; then
  if [ "${DOCKER[0]}" = "sudo" ]; then COMPOSE=(sudo docker-compose); else COMPOSE=(docker-compose); fi
else
  fail "neither 'docker compose' nor 'docker-compose' is available"
fi

# --- the same files for every service, every time ---
[ -f .env.prod ] || fail ".env.prod not found in $(pwd)"
COMPOSE+=(--env-file .env.prod)
# Both Update now and SSH use the NAS file. Never let a shell export turn
# on just the web build while leaving the routes and private service behind.
WORKSPACE_FILE=""
workspace_setting=$(grep -E '^[[:space:]]*(export[[:space:]]+)?NEXT_PUBLIC_WORKSPACE([[:space:]]|=|$)' .env.prod || true)
case "$workspace_setting" in
  ""|NEXT_PUBLIC_WORKSPACE=0) workspace=0 ;;
  NEXT_PUBLIC_WORKSPACE=1) workspace=1; WORKSPACE_FILE=docker-compose.workspace.yml ;;
  *) fail "Use a single NEXT_PUBLIC_WORKSPACE=0 or NEXT_PUBLIC_WORKSPACE=1 line in .env.prod." ;;
esac
[[ ${NEXT_PUBLIC_WORKSPACE:-$workspace} == "$workspace" ]] || fail "Conflicting NEXT_PUBLIC_WORKSPACE in shell and .env.prod."
QUEUE_FILE=""
if [[ $workspace == 1 ]]; then
  queue_setting=$(grep -E '^[[:space:]]*(export[[:space:]]+)?FF_KEEP_STUDIO_QUEUE([[:space:]]|=|$)' .env.prod || true)
  case "$queue_setting" in
    ""|FF_KEEP_STUDIO_QUEUE=0) ;;
    FF_KEEP_STUDIO_QUEUE=1) QUEUE_FILE=docker-compose.workspace-queue.yml ;;
    *) fail "Use one plain FF_KEEP_STUDIO_QUEUE=0 or FF_KEEP_STUDIO_QUEUE=1." ;;
  esac
  channel=$(grep -E '^[[:space:]]*(export[[:space:]]+)?UPDATE_BRANCH([[:space:]]|=|$)' .env.prod || true)
  if [[ -n "$channel" ]]; then
    [[ $channel =~ ^UPDATE_BRANCH=[a-zA-Z0-9][a-zA-Z0-9._/-]*$ ]] || fail "Expected one plain UPDATE_BRANCH setting."
    channel=${channel#UPDATE_BRANCH=}
    git check-ref-format "refs/heads/$channel" || fail "Invalid update branch."
    [[ $channel != codex/preview-workspace ]] || fail "Cannot deploy preview."
    [[ $# == 0 || $BRANCH == "$channel" ]] || fail "Requested branch differs from the Workspace update branch."
    BRANCH=$channel
  fi
fi
LIVE_FILE=""
# The Live Room's MediaMTX only when switched on (it opens UDP 8189).
if grep -qE '^LIVE_ENABLED=(true|1|yes)$' .env.prod; then LIVE_FILE=docker-compose.live.yml; fi
# The watch folder only when an inbox is named (see docker-compose.watch.yml).
WATCH_FILE=""
if grep -qE '^WATCH_FOLDER_HOST=.+' .env.prod; then WATCH_FILE=docker-compose.watch.yml; fi
# The sound effects library only when its folder is named (docker-compose.sfx.yml).
SFX_FILE=""
if grep -qE '^SFX_LIBRARY_HOST=.+' .env.prod; then SFX_FILE=docker-compose.sfx.yml; fi

compose_files() {
  for f in docker-compose.yml docker-compose.storage.yml docker-compose.backup.yml docker-compose.update.yml $LIVE_FILE $LIVE_GPU_FILE $WATCH_FILE $SFX_FILE docker-compose.override.yml $WORKSPACE_FILE $QUEUE_FILE; do
    if [ -f "$f" ]; then
      COMPOSE+=(-f "$f")
    elif [ "$f" = docker-compose.yml ]; then
      fail "docker-compose.yml not found in $(pwd)"
    fi
  done
}

# Check the local release configuration before any fetch, build, chmod or
# checkout. No driver setup here. Validate the optional GPU file separately.
if [[ "$BRANCH" == --check-workspace-off ]]; then
  [[ $# == 1 && $workspace == 0 ]] || fail "Expected Workspace off and no other arguments."
  [[ -f docker-compose.workspace.yml && -f tools/workspace_snapshot.py ]] ||
    fail "This checkout lacks Workspace deployment files."
  LIVE_GPU_FILE=""
  compose_files
  check_off() {
    local services
    services=$("${COMPOSE[@]}" "$@" config --services) || fail "Cannot render production Compose."
    grep -qx web <<< "$services" || fail "Missing production web service."
    if grep -qx workspace-private <<< "$services"; then fail "Workspace service unexpectedly enabled."; fi
  }
  check_off
  if [[ -n "$LIVE_FILE" && -f docker-compose.live-gpu.yml && -e /dev/dri/renderD128 ]] &&
      ! grep -qE '^LIVE_GPU=(off|false|0|no)$' .env.prod; then
    check_off -f docker-compose.live-gpu.yml
  fi
  say "Workspace flag off. Production service list checked without changing the checkout or services."
  exit 0
fi

# --- refuse to run over hand edits to tracked files ---
if ! git diff --quiet || ! git diff --cached --quiet; then
  git status --short --untracked-files=no
  fail "tracked files above are changed or missing on the NAS.
       Code changes belong on GitHub now, not here. To put the folder back
       to exactly what is committed, run:   git restore --staged --worktree .
       (that leaves docker-compose.yml, the override and .env.prod alone)"
fi

say "Fetching $REMOTE"
git fetch --prune "$REMOTE"

git rev-parse --verify --quiet "refs/remotes/$REMOTE/$BRANCH" >/dev/null \
  || fail "no branch '$BRANCH' on $REMOTE. Branches there:
$(git branch -r --list "$REMOTE/*" | sed 's/^/       /')"

# --- don't throw away commits that only exist on the NAS ---
if git rev-parse --verify --quiet "refs/heads/$BRANCH" >/dev/null; then
  LOCAL_ONLY="$(git rev-list "$REMOTE/$BRANCH..$BRANCH")"
  if [ -n "$LOCAL_ONLY" ]; then
    git log --oneline "$REMOTE/$BRANCH..$BRANCH"
    fail "the commits above are on the NAS's '$BRANCH' but not on GitHub.
       Push them or move them to another branch before updating."
  fi
fi

say "Checking out $BRANCH"
git checkout -q -B "$BRANCH" "$REMOTE/$BRANCH"
git log --oneline -1

if [[ -n "$WORKSPACE_FILE" ]]; then
  if [[ -n ${NEXT_PUBLIC_BASE_PATH:-} ]] || grep -Eq '^[[:space:]]*(export[[:space:]]+)?NEXT_PUBLIC_BASE_PATH[[:space:]]*=[[:space:]]*[^[:space:]#]' .env.prod; then
    fail "Root Workspace needs an empty NEXT_PUBLIC_BASE_PATH. Nothing restarted."
  fi
  [[ -z "$QUEUE_FILE" || -f "$QUEUE_FILE" ]] || fail "Missing Studio queue overlay. Nothing restarted."
  [[ -f "$WORKSPACE_FILE" && -f tools/workspace_snapshot.py ]] ||
    fail "Workspace is enabled but this revision lacks its deployment files. Nothing restarted."
fi

# The Live Room on the Intel iGPU, where this machine has one. Anything that
# goes wrong leaves it out, and the Live Room as it was (software).
LIVE_GPU_FILE=""
if [ -n "$LIVE_FILE" ] && [ -f docker-compose.live-gpu.yml ] && [ -e /dev/dri/renderD128 ] \
  && ! grep -qE '^LIVE_GPU=(off|false|0|no)$' .env.prod; then
  say "Live Room: the Intel graphics driver"
  if bash deploy/live-gpu-image.sh "${DOCKER[@]}"; then LIVE_GPU_FILE=docker-compose.live-gpu.yml; fi
fi

# The compose files, chosen after the checkout: an optional file that this
# update brings (e.g. docker-compose.sfx.yml) is then already here.
compose_files

# Fix up anything written earlier under the old umask, before it is copied
# into an image. Only adds read (and directory search) permission.
# Folders the containers write into. Synology's Docker refuses to start a
# container whose bind-mount source is missing rather than creating it.
mkdir -p backups/db 2>/dev/null || sudo mkdir -p backups/db
# Update from the app (fork): the folder the API leaves requests in.
mkdir -p update-requests 2>/dev/null || sudo mkdir -p update-requests
chmod 777 update-requests 2>/dev/null || sudo chmod 777 update-requests

say "Making the source readable to the containers"
if ! chmod -R a+rX apps packages live deploy 2>/dev/null; then
  sudo chmod -R a+rX apps packages live deploy
fi

say "Rebuilding"
# Seven images share one base, and building them all at once on the NAS's
# CPU and disks can run BuildKit past its deadline ("failed to solve:
# DeadlineExceeded"). COMPOSE_PARALLEL_LIMIT didn't help: sudo drops it, and
# newer Compose builds everything together anyway. So build one service at a
# time; after the first, the workers' images are mostly cached. Each gets
# one more try: the layers that finished are kept, so it's quick.
services=$("${COMPOSE[@]}" config --services) || fail "Invalid Compose configuration. Nothing restarted."
[[ -n "$services" ]] || fail "couldn't read the list of services from the compose files"
if [[ -n "$WORKSPACE_FILE" ]]; then
  if ! grep -qx workspace-private <<< "$services" || ! grep -qx web <<< "$services"; then
    fail "Missing Workspace services. Nothing restarted."
  fi
  say "Workspace enabled at the production address"
fi
SERVICES=()
while IFS= read -r s; do SERVICES+=("$s"); done <<< "$services"
for s in "${SERVICES[@]}"; do
  echo "    building $s"
  if ! "${COMPOSE[@]}" build "$s"; then
    echo "    $s stopped partway; trying once more (finished layers are cached)."
    "${COMPOSE[@]}" build "$s" || fail "building $s failed twice. Nothing was restarted: the running version is unchanged."
  fi
done

if [[ -n "$WORKSPACE_FILE" ]]; then
  say "Checking the existing library with the candidate image before restarting"
  [[ ! -L backups ]] || fail "Expected a local backup directory."
  snapshot_dir=$(mktemp -d backups/workspace-XXXXXXXX)
  snapshot="$snapshot_dir/characters.sqlite"
  script=$(cat tools/workspace_snapshot.py)
  check=("${COMPOSE[@]}" run --rm --no-deps -T --entrypoint python workspace-private -B -c "$script")
  (umask 077; "${check[@]}" backup </dev/null > "$snapshot.partial") ||
    fail "Cannot snapshot the existing library. Nothing restarted."
  "${check[@]}" verify-current < "$snapshot.partial" ||
    fail "Library verification failed. Check the volume, original key and concurrent edits. Nothing restarted."
  mv "$snapshot.partial" "$snapshot"
  say "Verified $snapshot"
fi

say "Restarting"
"${COMPOSE[@]}" up -d
if [[ -n "$WORKSPACE_FILE" ]]; then
  say "Verifying the running Workspace before recording the update"
  ready=no
  for _ in {1..45}; do
    if "${COMPOSE[@]}" exec -T web node -e '
      const fs=require("fs")
      const spool=process.env.FF_STUDIO_SPOOL
      if (spool!=="/app/studio-spool" || process.env.NEXT_PUBLIC_WORKSPACE!=="1") process.exit(1)
      fs.accessSync(spool,fs.constants.R_OK|fs.constants.W_OK)
      Promise.all(["http://127.0.0.1:3000/login","http://api:8000/health","http://workspace-private:8000/health"].map(async url=>{
        const r=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(4000)})
        if(r.status!==200)throw Error(url)
      })).catch(()=>process.exit(1))' 2>/dev/null; then ready=yes; break; fi
    sleep 2
  done
  [[ $ready == yes ]] || fail "Workspace health checks failed. Version not advanced."
fi
# The version the app shows, and compares with GitHub (fork).
bash deploy/write-version.sh "$BRANCH" || fail "Could not record the deployed version."

say "Status"
"${COMPOSE[@]}" ps

say "Done: running $BRANCH at $(git rev-parse --short HEAD)"
echo "    Logs if something looks wrong:  ${COMPOSE[*]} logs --tail=100 api"
