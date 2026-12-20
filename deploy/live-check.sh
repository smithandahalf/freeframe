#!/usr/bin/env bash
# Live Room checks on the NAS (fork). Read-only for the running services:
# nothing running is changed, restarted or pulled. Run it on the NAS from
# the FreeFrame folder:
#
#   sudo bash deploy/live-check.sh version      # which MediaMTX is running (to pin it)
#   sudo bash deploy/live-check.sh baseline 30  # sample the room for 30 minutes
#   sudo bash deploy/live-check.sh hwenc        # can the iGPU encode? (test only)
#
# Each writes its findings to live-check-<what>-<date>.txt (or .csv) here.
set -euo pipefail

what="${1:-}"
stamp="$(date +%Y%m%d-%H%M%S)"

mtx_container() {
  docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /mediamtx/ {print $1; exit}'
}
api_container() {
  docker ps --format '{{.Names}} {{.Image}}' | awk '$1 ~ /api/ && $1 !~ /live/ {print $1; exit}'
}

case "$what" in
version)
  out="live-check-version-$stamp.txt"
  c="$(mtx_container)"
  [ -n "$c" ] || { echo "MediaMTX isn't running." >&2; exit 1; }
  {
    echo "container: $c"
    echo "image tag: $(docker inspect -f '{{.Config.Image}}' "$c")"
    img="$(docker inspect -f '{{.Image}}' "$c")"
    echo "image id:  $img"
    echo "digest:    $(docker image inspect -f '{{join .RepoDigests ", "}}' "$img")"
    echo "created:   $(docker image inspect -f '{{.Created}}' "$img")"
    echo -n "mediamtx:  "; docker exec "$c" /mediamtx --version 2>/dev/null || echo "(couldn't ask)"
    echo -n "ffmpeg:    "; docker exec "$c" ffmpeg -hide_banner -version 2>/dev/null | head -1 || echo "(none)"
  } | tee "$out"
  echo "Saved to $out"
  ;;

baseline)
  minutes="${2:-15}"
  out="live-check-baseline-$stamp.csv"
  c="$(mtx_container)"; a="$(api_container)"
  [ -n "$c" ] && [ -n "$a" ] || { echo "MediaMTX or the API isn't running." >&2; exit 1; }
  echo "time,mtx_cpu,mtx_mem,mtx_net,api_cpu,host_load,sessions,bytes_sent,bytes_received,encoders" > "$out"
  end=$(( $(date +%s) + minutes * 60 ))
  echo "Sampling every 10 s for $minutes minutes into $out (Ctrl-C to stop early)…"
  while [ "$(date +%s)" -lt "$end" ]; do
    s="$(docker stats --no-stream --format '{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.NetIO}}' "$c" "$a")"
    mtx="$(echo "$s" | grep "^$c," | cut -d, -f2-4 | tr ',' ';')"
    api="$(echo "$s" | grep "^$a," | cut -d, -f2)"
    load="$(cut -d' ' -f1 /proc/loadavg)"
    # MediaMTX's own counts, asked from inside the API with its credentials.
    counts="$(docker exec "$a" python -c '
import httpx
from apps.api.config import settings
from apps.api.routers.live import _mtx_auth
r = httpx.get(f"{settings.live_api_url}/v3/webrtcsessions/list", params={"itemsPerPage": 1000}, auth=_mtx_auth(), timeout=3).json().get("items", [])
print(len(r), sum(int(x.get("bytesSent") or 0) for x in r), sum(int(x.get("bytesReceived") or 0) for x in r), sep=",")
' 2>/dev/null || echo ",,")"
    enc="$(docker exec "$c" sh -c 'ps -o args 2>/dev/null | grep -c "[f]fmpeg"' 2>/dev/null || echo "")"
    echo "$(date +%H:%M:%S),${mtx//;/,},$api,$load,$counts,$enc" >> "$out"
    sleep 10
  done
  echo "Saved to $out"
  ;;

hwenc)
  out="live-check-hwenc-$stamp.txt"
  c="$(mtx_container)"
  img="$( [ -n "$c" ] && docker inspect -f '{{.Image}}' "$c" || true)"
  [ -n "$img" ] || { echo "MediaMTX isn't running, so its image isn't known." >&2; exit 1; }
  {
    echo "== /dev/dri on the NAS"; ls -l /dev/dri 2>&1 || true
    echo "== groups owning it"; stat -c '%n %G(%g) %a' /dev/dri/* 2>/dev/null || true
    echo "== CPU"; grep -m1 'model name' /proc/cpuinfo || true
    echo
    echo "== The running MediaMTX image, in a throwaway container with the iGPU"
    echo "   (the live one isn't touched; Intel's VA driver is added inside it only)"
  } | tee "$out"
  docker run --rm --entrypoint sh --device /dev/dri:/dev/dri "$img" -c '
set -e
apk add --no-cache intel-media-driver libva-intel-driver libva-utils >/dev/null 2>&1 || echo "(could not add the VA drivers: no network to Alpine?)"
echo "== VA-API (iHD, then i965)"
for d in iHD i965; do echo "-- $d"; LIBVA_DRIVER_NAME=$d vainfo 2>&1 | grep -E "Driver version|VAProfileH264.*EncSlice|VAProfileH264.*VLD" | head -6 || true; done
echo "== encoders in this ffmpeg"; ffmpeg -hide_banner -encoders 2>/dev/null | grep -E "h264_(vaapi|qsv)|libx264" || true
echo "== 20 s of 1080p24 test picture to work on"
ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=1920x1080:rate=24 -t 20 -c:v libx264 -preset ultrafast -qp 0 -y /tmp/src.mkv
bench() { # name, then ffmpeg args after the input
  n="$1"; shift
  s=$(cut -d" " -f1 /proc/uptime)
  ffmpeg -hide_banner -benchmark "$@" 2>&1 | grep -E "bench: utime|Error|error" | sed "s/^/$n: /"
  e=$(cut -d" " -f1 /proc/uptime); echo "$n: wall $(awk "BEGIN{print $e - $s}") s for 20 s of video (CPU time is utime above)"
}
for d in iHD i965; do
  export LIBVA_DRIVER_NAME=$d
  if ffmpeg -hide_banner -loglevel error -init_hw_device vaapi=va:/dev/dri/renderD128 -f lavfi -i testsrc2=size=640x360:rate=24 -t 1 -filter_hw_device va -vf format=nv12,hwupload -c:v h264_vaapi -f null - 2>/dev/null; then
    echo "== VA-API encodes with $d"; DRV=$d; break
  fi
done
echo "== software (as now): 720p and 480p"
bench sw-720 -i /tmp/src.mkv -vf scale=-2:720 -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -b:v 1500k -maxrate 1500k -bufsize 1500k -g 24 -bf 0 -y /tmp/sw720.mp4
bench sw-480 -i /tmp/src.mkv -vf scale=-2:480 -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -b:v 600k -maxrate 600k -bufsize 600k -g 24 -bf 0 -y /tmp/sw480.mp4
bench sw-1080 -i /tmp/src.mkv -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -b:v 3000k -maxrate 3000k -bufsize 3000k -g 24 -bf 0 -y /tmp/sw1080.mp4
if [ -n "${DRV:-}" ]; then
  export LIBVA_DRIVER_NAME=$DRV
  hw() { n="$1"; h="$2"; b="$3"; out="$4"
    bench "$n" -init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va -i /tmp/src.mkv \
      -vf "format=nv12,hwupload,scale_vaapi=w=-2:h=$h" -c:v h264_vaapi -profile:v main -b:v "$b" -maxrate "$b" -bufsize "$b" -g 24 -bf 0 -y "$out"; }
  echo "== VA-API: 720p, 480p, 1080p"
  hw hw-720 720 1500k /tmp/hw720.mp4
  hw hw-480 480 600k /tmp/hw480.mp4
  hw hw-1080 1080 3000k /tmp/hw1080.mp4
  echo "== VA-API: all three at once"
  s=$(date +%s); hw hw-720x 720 1500k /tmp/a.mp4 & hw hw-480x 480 600k /tmp/b.mp4 & hw hw-1080x 1080 3000k /tmp/c.mp4 & wait; e=$(date +%s)
  echo "all three: $((e - s)) s wall for 20 s of video (under 20 = faster than real time)"
fi
echo "== picture quality against the source (SSIM, 1 = identical; higher is better)"
for f in sw720:720 hw720:720 sw480:480 hw480:480 sw1080:1080 hw1080:1080; do
  n="${f%%:*}"; h="${f##*:}"
  [ -f "/tmp/$n.mp4" ] || continue
  printf "%s: " "$n"; ffmpeg -hide_banner -i "/tmp/$n.mp4" -i /tmp/src.mkv -lavfi "[1:v]scale=-2:$h[r];[0:v][r]ssim" -f null - 2>&1 | grep -o "All:[0-9.]*" || echo "?"
done
' 2>&1 | tee -a "$out"
  echo "Saved to $out"
  ;;

*)
  sed -n '2,12p' "$0"
  exit 1
  ;;
esac
