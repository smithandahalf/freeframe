#!/usr/bin/env bash
# Makes the MediaMTX image docker-compose.live-gpu.yml runs (fork): the one
# already on this machine, plus Intel's VA-API driver (live/Dockerfile).
# nas-update.sh runs it from the FreeFrame folder:
#
#   bash deploy/live-gpu-image.sh docker          (or: sudo docker)
#
# It never brings another version of MediaMTX: the image is built from the
# one here, or the one MEDIAMTX_IMAGE pins, and is thrown out if its version
# isn't the same. It touches no container. Anything but 0: leave the Live Room
# as it is, in software.
set -euo pipefail

DOCKER=("$@")
[ "${#DOCKER[@]}" -gt 0 ] || DOCKER=(docker)
BASE=freeframe-mediamtx-base:local
IMAGE=freeframe-mediamtx-gpu:local

no() { echo "    $*; the Live Room keeps its software encoder." >&2; exit 1; }
# A build with no network can sit there for a long time.
limit() { if command -v timeout >/dev/null 2>&1; then timeout "$@"; else shift; "$@"; fi; }

from="$(sed -n 's/^MEDIAMTX_IMAGE=//p' .env.prod 2>/dev/null | tail -n 1 | tr -d "\"'" | sed 's/[[:space:]].*//')"
from="${from:-bluenviron/mediamtx:latest-ffmpeg}"
if ! "${DOCKER[@]}" image inspect "$from" >/dev/null 2>&1; then
  # Not here yet: Compose would fetch it now anyway.
  "${DOCKER[@]}" pull "$from" || no "couldn't fetch $from"
fi
"${DOCKER[@]}" tag "$from" "$BASE" || no "couldn't name the MediaMTX image"
limit 900 "${DOCKER[@]}" build --build-arg "BASE=$BASE" -t "$IMAGE" -f live/Dockerfile live ||
  no "couldn't add the Intel driver (no network to Alpine?)"

version() { "${DOCKER[@]}" run --rm --network none --entrypoint /mediamtx "$1" --version 2>/dev/null; }
was="$(version "$BASE")" || no "MediaMTX didn't say its version"
is="$(version "$IMAGE")" || no "MediaMTX with the driver didn't start"
if [ -z "$was" ] || [ "$was" != "$is" ]; then no "MediaMTX would have gone from $was to $is"; fi
echo "    MediaMTX $is, unchanged, with the Intel driver"

# Only told: live/encode.sh finds out for itself, each time.
# (Given as the Live Room is: leave to use it, and its node made inside.)
if limit 60 "${DOCKER[@]}" run --rm --network none --device-cgroup-rule 'c 226:128 rwm' -e LIBVA_DRIVER_NAME=iHD --entrypoint sh "$IMAGE" -c '
mkdir -p /dev/dri && mknod /dev/dri/renderD128 c 226 128 &&
ffmpeg -nostdin -v error -init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va -f lavfi -i testsrc2=size=640x360:rate=24 \
  -frames:v 12 -vf format=nv12,hwupload -c:v h264_vaapi -f null -' >/dev/null 2>&1; then
  echo "    Intel hardware encoding works on this machine"
else
  echo "    Intel hardware encoding didn't start on this machine: the copies will be made in software"
fi
