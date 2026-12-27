#!/usr/bin/env bash
# Live Room checks on the NAS (fork). Read-only for the running services:
# nothing running is changed, restarted or pulled. Run it on the NAS from
# the FreeFrame folder:
#
#   sudo bash deploy/live-check.sh version        # which MediaMTX is running (to pin it)
#   sudo bash deploy/live-check.sh baseline 30    # sample the room for 30 minutes
#   sudo bash deploy/live-check.sh hwenc [CLIP]   # can the iGPU encode? (outside sessions)
#   sudo bash deploy/live-check.sh live [CLIP]    # software against hardware, as viewers get them (outside sessions)
#   sudo bash deploy/live-check.sh quality CLIP [SECONDS_IN]   # which way looks best on real footage (outside sessions)
#
# Each writes its findings to live-check-<what>-<date>.* here. The
# containers are found by their Docker Compose labels: this folder's
# project (its name, or LIVE_CHECK_PROJECT) and the mediamtx and api
# services. Anything else, or more than one match, stops the check.
set -euo pipefail

what="${1:-}"
stamp="$(date +%Y%m%d-%H%M%S)"
here="$(cd "$(dirname "$0")" && pwd)"

# Docker Compose's default project name: the folder's name, lower case,
# keeping letters, digits, - and _.
project="${LIVE_CHECK_PROJECT:-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')}"

container_of() { # SERVICE: the one running container of this project's service
  local svc="$1" names n
  names="$(docker ps --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$svc" --format '{{.Names}}')"
  n="$(printf '%s' "$names" | grep -c . || true)"
  if [ "$n" -eq 1 ]; then
    printf '%s\n' "$names"
    return 0
  fi
  if [ "$n" -eq 0 ]; then
    echo "No running '$svc' container in the Compose project '$project'." >&2
  else
    echo "More than one running '$svc' container in the Compose project '$project':" >&2
    # shellcheck disable=SC2086 # one name per line
    printf '  %s\n' $names >&2
  fi
  echo "Run this from the FreeFrame folder, or set LIVE_CHECK_PROJECT. Running $svc containers:" >&2
  docker ps --filter "label=com.docker.compose.service=$svc" \
    --format '  {{.Names}} (project {{.Label "com.docker.compose.project"}})' >&2
  return 1
}

mtx_container() {
  local c img
  c="$(container_of mediamtx)" || return 1
  img="$(docker inspect -f '{{.Config.Image}}' "$c")"
  case "$img" in
  *mediamtx*) ;;
  *)
    echo "The '$c' container runs $img, which isn't MediaMTX; stopping." >&2
    return 1
    ;;
  esac
  printf '%s\n' "$c"
}

case "$what" in
version)
  out="live-check-version-$stamp.txt"
  c="$(mtx_container)"
  {
    echo "project:   $project"
    echo "container: $c"
    echo "image tag: $(docker inspect -f '{{.Config.Image}}' "$c")"
    img="$(docker inspect -f '{{.Image}}' "$c")"
    echo "image id:  $img"
    echo "digest:    $(docker image inspect -f '{{join .RepoDigests ", "}}' "$img")"
    echo "created:   $(docker image inspect -f '{{.Created}}' "$img")"
    echo -n "mediamtx:  "; docker exec "$c" /mediamtx --version 2>/dev/null || echo "(couldn't ask)"
    echo -n "ffmpeg:    "; { docker exec "$c" ffmpeg -hide_banner -version 2>/dev/null || echo "(none)"; } | head -1
  } | tee "$out"
  echo "Saved to $out"
  ;;

baseline)
  minutes="${2:-15}"
  raw="live-check-baseline-$stamp.jsonl"
  c="$(mtx_container)"
  a="$(container_of api)"
  echo "MediaMTX: $c   API: $a   (project $project)"
  # The NAS's own network interface (the default route's): all its traffic,
  # recorded as context. MediaMTX shares the host's network, so Docker's
  # per-container NetIO can't see its traffic.
  iface="$(awk '$2 == "00000000" { print $1; exit }' /proc/net/route)"
  echo "NAS interface: ${iface:-unknown}"
  sampler="$(cat "$here/live_check_sessions.py")"
  num() { # a number, or null: missing is never zero
    case "$1" in '' | *[!0-9.]*) printf 'null' ;; *) printf '%s' "$1" ;; esac
  }
  stop=0
  trap 'stop=1' INT TERM
  # Ctrl-C reaches whatever is running too; a sample cut short is written
  # as missing and the loop ends, so no failure here may stop the script.
  set +e
  end=$(($(date +%s) + minutes * 60))
  echo "Sampling every 10 s for $minutes minutes into $raw (Ctrl-C to stop early and summarise)…"
  while [ "$stop" -eq 0 ] && [ "$(date +%s)" -lt "$end" ]; do
    up="$(cut -d' ' -f1 /proc/uptime)"
    s="$(docker stats --no-stream --format '{{.Name}},{{.CPUPerc}},{{.MemUsage}}' "$c" "$a" 2>/dev/null || true)"
    mtx_cpu="$(printf '%s\n' "$s" | awk -F, -v n="$c" '$1 == n { sub("%", "", $2); print $2 }')"
    mtx_mem="$(printf '%s\n' "$s" | awk -F, -v n="$c" '$1 == n { split($3, m, " "); print m[1] }')"
    api_cpu="$(printf '%s\n' "$s" | awk -F, -v n="$a" '$1 == n { sub("%", "", $2); print $2 }')"
    load="$(cut -d' ' -f1 /proc/loadavg)"
    enc="$(docker exec "$c" sh -c 'ps -o args | grep "[f]fmpeg" | wc -l' 2>/dev/null | tr -d ' ' || true)"
    if_rx="" if_tx=""
    if [ -n "$iface" ]; then
      read -r if_rx if_tx < <(awk -v i="$iface:" '$1 == i { print $2, $10 }' /proc/net/dev) || true
    fi
    printf '{"kind":"host","up":%s,"mtx_cpu":%s,"mtx_mem":"%s","api_cpu":%s,"load":%s,"encoders":%s,"if_rx":%s,"if_tx":%s}\n' \
      "$(num "$up")" "$(num "$mtx_cpu")" "${mtx_mem//\"/}" "$(num "$api_cpu")" "$(num "$load")" "$(num "$enc")" \
      "$(num "$if_rx")" "$(num "$if_tx")" >> "$raw"
    # MediaMTX's sessions, asked from inside the API with its credentials;
    # a failed ask is written as failed, not as an empty room.
    docker exec "$a" python -c "$sampler" sample >> "$raw" 2>/dev/null \
      || printf '{"kind":"sessions","t":%s,"ok":false,"error":"exec failed"}\n' "$(date +%s)" >> "$raw"
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ "$stop" -eq 0 ] || break
      sleep 1
    done
  done
  set -e
  trap - INT TERM
  csv="live-check-baseline-$stamp.csv"
  sum="live-check-baseline-$stamp.txt"
  if command -v python3 >/dev/null 2>&1; then
    run_py() { python3 "$here/live_check_sessions.py" "$1" < "$raw"; }
  else
    run_py() { docker exec -i "$a" python -c "$sampler" "$1" < "$raw"; }
  fi
  run_py csv > "$csv"
  run_py analyze | tee "$sum"
  echo
  echo "Saved: $sum (summary), $csv (every interval), $raw (raw samples, no addresses)"
  ;;

hwenc)
  clip="${2:-}"
  out="live-check-hwenc-$stamp.txt"
  c="$(mtx_container)"
  img="$(docker inspect -f '{{.Image}}' "$c")"
  if [ -n "$clip" ] && [ ! -r "$clip" ]; then
    echo "Can't read $clip." >&2
    exit 1
  fi
  echo "This test encodes on the NAS's CPU and iGPU for several minutes. Run it when"
  echo "nobody is in the Live Room: the throwaway container shares the NAS's processor,"
  echo "graphics and memory with everything else, so a live session would slow it and"
  echo "be slowed by it."
  if [ -t 0 ] && [ -z "${LIVE_CHECK_YES:-}" ]; then
    read -r -p "Nobody is in the room? Type yes to go on: " ok
    [ "$ok" = yes ] || exit 1
  fi
  {
    echo "== project $project, MediaMTX container $c"
    echo "== image $(docker inspect -f '{{.Config.Image}}' "$c") ($img)"
    echo "== /dev/dri on the NAS"; ls -l /dev/dri 2>&1 || true
    echo "== groups owning it"; stat -c '%n %G(%g) %a' /dev/dri/* 2>/dev/null || true
    echo "== CPU"; grep -m1 'model name' /proc/cpuinfo || true
    echo
    echo "== The running MediaMTX image, in a throwaway container with the iGPU"
    echo "   (the live one isn't touched; Intel's VA drivers are added inside the copy only)"
  } | tee "$out"
  args=(--rm --entrypoint sh -v "$here/live-check-hwenc.sh:/check.sh:ro" -e HWENC_SECONDS="${HWENC_SECONDS:-20}")
  [ -e /dev/dri ] && args+=(--device /dev/dri:/dev/dri)
  [ -n "$clip" ] && args+=(-v "$(cd "$(dirname "$clip")" && pwd)/$(basename "$clip"):/clip:ro" -e HWENC_CLIP=/clip)
  set +e
  docker run "${args[@]}" "$img" -c '
apk add --no-cache intel-media-driver libva-intel-driver libva-utils >/dev/null 2>&1 \
  || echo "(could not add the VA drivers: no network to Alpine?)"
echo "== VA-API (iHD, then i965)"
for d in iHD i965; do
  echo "-- $d"
  LIBVA_DRIVER_NAME=$d vainfo 2>&1 | grep -E "Driver version|VAProfileH264.*(EncSlice|VLD)" | head -8 || true
done
echo "== encoders in this ffmpeg"; ffmpeg -hide_banner -encoders 2>/dev/null | grep -E "h264_(vaapi|qsv)|libx264" || true
sh /check.sh
' 2>&1 | tee -a "$out"
  rc=${PIPESTATUS[0]}
  set -e
  echo "Saved to $out"
  [ "$rc" -eq 0 ] || { echo "Some checks FAILED (see above)." >&2; exit "$rc"; }
  ;;

quality)
  clip="${2:-}" from="${3:-0}"
  if [ -z "$clip" ] || [ ! -r "$clip" ]; then
    echo "Give it a clip on the NAS that it can read: live-check.sh quality CLIP [SECONDS_IN]" >&2
    exit 1
  fi
  case "$from" in *[!0-9]*) echo "SECONDS_IN is a whole number of seconds." >&2; exit 1 ;; esac
  out="live-check-quality-$stamp.txt" keep="$PWD/live-check-quality-$stamp"
  c="$(mtx_container)"
  img="$(docker inspect -f '{{.Image}}' "$c")"
  echo "This makes Data saver and Cellular eleven ways each from ${HWENC_SECONDS:-20} s of your clip, on"
  echo "the NAS's processor and graphics, for about fifteen minutes. The clip is only read. The"
  echo "copies stay on the NAS, in $keep, to be looked at; delete them when you're done."
  if [ -t 0 ] && [ -z "${LIVE_CHECK_YES:-}" ]; then
    read -r -p "Nobody is in the room? Type yes to go on: " ok
    [ "$ok" = yes ] || exit 1
  fi
  mkdir -p "$keep"
  echo "== project $project" | tee "$out"
  set +e
  # shellcheck disable=SC2016 # for the container's shell
  docker run --rm --entrypoint sh --device-cgroup-rule 'c 226:128 rwm' \
    -v "$here/live-check-hwenc.sh:/check.sh:ro" -v "$here/live-check-quality.sh:/quality.sh:ro" -v "$keep:/out" \
    -v "$(cd "$(dirname "$clip")" && pwd)/$(basename "$clip"):/clip:ro" \
    -e HWENC_CLIP=/clip -e HWENC_START="$from" -e HWENC_SECONDS="${HWENC_SECONDS:-20}" "$img" -c '
apk add --no-cache intel-media-driver >/dev/null 2>&1 || { echo "Could not add the VA driver: no network to Alpine?"; exit 1; }
sh /quality.sh' 2>&1 | tee -a "$out"
  rc=${PIPESTATUS[0]}
  set -e
  # (Made by root in there: whoever ran this can open and delete them.)
  [ -z "${SUDO_UID:-}" ] || chown -R "$SUDO_UID:${SUDO_GID:-$SUDO_UID}" "$keep" "$out"
  echo "Saved to $out; the copies are in $keep"
  [ "$rc" -eq 0 ] || { echo "Something FAILED (see above)." >&2; exit "$rc"; }
  ;;

live)
  clip="${2:-}"
  out="live-check-live-$stamp.txt"
  c="$(mtx_container)"
  # The image it runs, or the one it was made from: either has the same MediaMTX.
  img="$(docker inspect -f '{{.Image}}' "$c")"
  if [ -n "$clip" ] && [ ! -r "$clip" ]; then
    echo "Can't read $clip." >&2
    exit 1
  fi
  echo "This test runs a Live Room of its own on the NAS for about ten minutes: its own"
  echo "MediaMTX, feed and viewers, in a throwaway container with its own network. The"
  echo "live one isn't touched, but shares the processor: run it when nobody is in the room."
  if [ -t 0 ] && [ -z "${LIVE_CHECK_YES:-}" ]; then
    read -r -p "Nobody is in the room? Type yes to go on: " ok
    [ "$ok" = yes ] || exit 1
  fi
  args=(--rm --entrypoint sh -v "$here/../live:/live:ro" -v "$here/live_hw_test.py:/live_hw_test.py:ro")
  hw=skip
  # Given as docker-compose.live-gpu.yml gives it: leave to use it, no more.
  args+=(--device-cgroup-rule 'c 226:128 rwm')
  if [ -e /dev/dri/renderD128 ]; then
    hw=expect
  fi
  test=(python3 /live_hw_test.py --seconds "${LIVE_CHECK_SECONDS:-60}" --hardware "$hw")
  if [ -n "$clip" ]; then
    args+=(-v "$(cd "$(dirname "$clip")" && pwd)/$(basename "$clip"):/clip:ro")
    test+=(--clip /clip)
  fi
  echo "== project $project, image $(docker inspect -f '{{.Config.Image}}' "$c") ($img)" | tee "$out"
  set +e
  # shellcheck disable=SC2016 # for the container's shell
  docker run "${args[@]}" "$img" -c '
apk add --no-cache python3 intel-media-driver >/dev/null 2>&1 || { echo "Could not add Python and the VA driver: no network to Alpine?"; exit 1; }
exec "$@"' sh "${test[@]}" 2>&1 | tee -a "$out"
  rc=${PIPESTATUS[0]}
  set -e
  echo "Saved to $out"
  [ "$rc" -eq 0 ] || { echo "Something FAILED (see above)." >&2; exit "$rc"; }
  ;;

*)
  sed -n '2,15p' "$0"
  exit 1
  ;;
esac
