#!/bin/sh
# Makes the Live Room's lighter copies of a program feed (fork): Data saver
# (720p) and Cellular (480p). MediaMTX starts it when someone picks one, and
# stops it when nobody is watching (live/mediamtx.yml, runOnDemand):
#
#   sh /live/encode.sh lite|cell
#
# The feed itself (HD) is never touched: it's OBS's own stream.
#
# Ways to encode, best first. The next one is tried when one can't start:
#   full      decoded, scaled and encoded on the Intel iGPU (VA-API)
#   encode    decoded in software, scaled and encoded on the iGPU
#   software  libx264, exactly as before hardware encoding was added
# Software always comes last, whatever is chosen, so a copy is never lost to
# a graphics driver. POSIX sh: MediaMTX's image has BusyBox's.
#
# What's chosen in Settings (Automatic, Hardware, Software) is asked of the
# API on the host's loopback. No answer: LIVE_ENCODER, or Automatic.
#
# Which one is running is told by the publish itself (?encoder=...), which
# MediaMTX hands to the API's auth hook: it's never a guess.
set -u

KIND="${1:-}"
PROJECT="${G1:-}"
RTSP="rtsp://127.0.0.1:${RTSP_PORT:-8554}"
DEV="${LIVE_ENCODER_DEVICE:-/dev/dri/renderD128}"
API="${LIVE_ENCODER_API:-http://127.0.0.1:18000}"
# What didn't work lately, kept for as long as the container lives.
STATE="${LIVE_ENCODER_STATE:-/tmp/live-encoder}"
# A way that ran this long worked; one that failed sooner didn't.
SETTLED="${LIVE_ENCODER_SETTLED:-10}"
# No picture out for this long after starting, seconds: it's stuck.
STUCK="${LIVE_ENCODER_STUCK:-7}"
# Automatic leaves a way alone for this long after it failed, seconds.
REST="${LIVE_ENCODER_REST:-600}"
# MediaMTX gives a copy 15 s to appear: past this many, straight to software.
PATIENCE="${LIVE_ENCODER_PATIENCE:-6}"

# One frame at a time through the iGPU encoder, not two: 33 to 40 ms less
# behind HD on the NAS, at no cost. The better scaler, High profile and finest
# setting were the best picture of eleven ways on real footage there, and
# leave it far ahead of real time. (Set to measure something else.)
HW_OPTS="${LIVE_ENCODER_HW_OPTS--async_depth 1 -compression_level 1}"

case "$KIND" in
lite) HEIGHT=720 RATE=1500k AUDIO="-c:a copy" ;;
cell) HEIGHT=480 RATE=600k AUDIO="-c:a libopus -b:a 64k -application lowdelay" ;;
*)
  echo "encode.sh: which copy? lite or cell" >&2
  exit 2
  ;;
esac
SRC="$RTSP/live-media/p/$PROJECT/program"
OUT="$RTSP/${MTX_PATH:-live-media/p/$PROJECT/program-$KIND}"
mkdir -p "$STATE" 2>/dev/null || STATE=/tmp

say() { echo "live encoder ($KIND): $*"; }
now() { cut -d. -f1 /proc/uptime; }

mode() {
  m="$(wget -q -T 2 -O - "$API/live/encoder" 2>/dev/null)" || m=""
  case "$m" in automatic | hardware | software) echo "$m"; return ;; esac
  case "${LIVE_ENCODER:-}" in hardware | software) echo "$LIVE_ENCODER" ;; *) echo automatic ;; esac
}

# The container may use the graphics device but isn't given it (docker-compose.
# live-gpu.yml), so that it starts without one. The kernel says whether there's
# one now; then its node is made here. It can go and come back meanwhile.
SYS="${LIVE_ENCODER_SYS:-/sys/dev/char/226:128}"
find_igpu() {
  [ "$DEV" = /dev/dri/renderD128 ] || [ -n "${LIVE_ENCODER_SYS:-}" ] || return 0
  if [ ! -e "$SYS" ]; then
    return 1
  elif [ ! -e "$DEV" ]; then
    mkdir -p "${DEV%/*}" 2>/dev/null
    # (Two copies can start at once: whoever makes it, it's there.)
    mknod "$DEV" c 226 128 2>/dev/null || [ -e "$DEV" ]
  fi
}

# Why the iGPU can't be used at all, or nothing.
no_igpu() {
  if ! find_igpu || [ ! -e "$DEV" ]; then
    echo no-device
  elif ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q h264_vaapi; then
    echo no-encoder
  fi
}

# resting WAY: it failed less than REST seconds ago.
resting() {
  at="$(cat "$STATE/failed-$KIND-$1" 2>/dev/null)" || return 1
  [ -n "$at" ] && [ $(($(now) - at)) -ge 0 ] && [ $(($(now) - at)) -lt "$REST" ]
}

# ffmpeg gives up on a copy when one packet of sound is too big for the
# network (OBS at 320 kbps can send such). Then, and only then, the sound is
# made again, at a size that can't be: kept up until the container restarts.
safe_sound() { AUDIO="-c:a libopus -b:a 256k -vbr off"; }
sound_too_big() {
  grep -q "too large for max RTP payload" "$ERR" 2>/dev/null || return 1
  : > "$STATE/sound-$KIND"
}
if [ -e "$STATE/sound-$KIND" ]; then safe_sound; fi

# The graphics driver died under a copy that was going. Twice within REST
# seconds, and that way is left alone. (OBS stopping says nothing like this.)
driver_died() {
  [ "$way" != software ] && grep -qiE "vaapi|hwaccel|hardware|external library|va[A-Z][a-z]+\(" "$ERR" 2>/dev/null || return 0
  if [ -e "$STATE/fell-$KIND-$way" ] && [ $(($(now) - $(cat "$STATE/fell-$KIND-$way"))) -lt "$REST" ]; then
    now > "$STATE/failed-$KIND-$way"
  fi
  now > "$STATE/fell-$KIND-$way"
}

PID=""
way=""
stop() {
  trap - INT TERM HUP
  # MediaMTX stops this at once when a copy breaks off: what broke it is noted
  # here, for the next time.
  if [ -s "$ERR" ]; then
    head -c 2000 "$ERR" >&2
    sound_too_big || { grep -q '^frame=[1-9]' "$PROGRESS" 2>/dev/null && driver_died; }
  fi
  if [ -n "$PID" ]; then
    # (Not INT: a shell's background jobs are started ignoring it.) One that a
    # stuck driver keeps from ending is ended.
    kill -TERM "$PID" 2>/dev/null
    n=0
    while kill -0 "$PID" 2>/dev/null && [ "$n" -lt 3 ]; do
      sleep 1
      n=$((n + 1))
    done
    kill -KILL "$PID" 2>/dev/null
  fi
  rm -f "$PROGRESS" "$ERR"
  exit 0
}
PROGRESS="$STATE/progress-$$"
ERR="$STATE/err-$$"
trap stop INT TERM HUP

# run WAY WHY: encodes until it ends. RAN is how long it ran, RC how it ended
# (124: it never produced a picture and was stopped).
run() {
  way="$1" why="$2"
  : > "$PROGRESS"
  : > "$ERR"
  # shellcheck disable=SC2086 # AUDIO, HW_OPTS and the ways' options are lists
  case "$way" in
  software)
    ffmpeg -hide_banner -loglevel error \
      -rtsp_transport tcp -i "$SRC" \
      -map 0:v:0 -map "0:a:0?" \
      -c:v libx264 -preset veryfast -tune zerolatency -profile:v main \
      -vf "scale=-2:$HEIGHT" -b:v "$RATE" -maxrate "$RATE" -bufsize "$RATE" -g 24 -bf 0 \
      $AUDIO -pkt_size 1200 \
      -f rtsp -rtsp_transport tcp "$OUT?encoder=$way&why=$why" 2> "$ERR" &
    ;;
  full)
    ffmpeg -hide_banner -loglevel error -nostdin -progress "$PROGRESS" \
      -init_hw_device "vaapi=va:$DEV" -filter_hw_device va \
      -hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi \
      -rtsp_transport tcp -i "$SRC" \
      -map 0:v:0 -map "0:a:0?" \
      -vf "scale_vaapi=w=-2:h=$HEIGHT:format=nv12:mode=hq" \
      -c:v h264_vaapi -profile:v high -b:v "$RATE" -maxrate "$RATE" -bufsize "$RATE" -g 24 -bf 0 $HW_OPTS \
      $AUDIO -pkt_size 1200 \
      -f rtsp -rtsp_transport tcp "$OUT?encoder=$way&why=$why" 2> "$ERR" &
    ;;
  encode)
    ffmpeg -hide_banner -loglevel error -nostdin -progress "$PROGRESS" \
      -init_hw_device "vaapi=va:$DEV" -filter_hw_device va \
      -rtsp_transport tcp -i "$SRC" \
      -map 0:v:0 -map "0:a:0?" \
      -vf "format=nv12,hwupload,scale_vaapi=w=-2:h=$HEIGHT:mode=hq" \
      -c:v h264_vaapi -profile:v high -b:v "$RATE" -maxrate "$RATE" -bufsize "$RATE" -g 24 -bf 0 $HW_OPTS \
      $AUDIO -pkt_size 1200 \
      -f rtsp -rtsp_transport tcp "$OUT?encoder=$way&why=$why" 2> "$ERR" &
    ;;
  esac
  PID=$!
  began="$(now)"
  RC=0
  # Software is left to run as it always was. A graphics driver can also hang
  # without an error, so the others have to show a picture.
  if [ "$way" != software ]; then
    while kill -0 "$PID" 2>/dev/null; do
      grep -q '^frame=[1-9]' "$PROGRESS" 2>/dev/null && break
      if [ $(($(now) - began)) -ge "$STUCK" ]; then
        kill -KILL "$PID" 2>/dev/null
        RC=124
        break
      fi
      # (In the background, so that being told to stop isn't kept waiting.)
      sleep 0.2 &
      wait $!
    done
  fi
  wait "$PID" 2>/dev/null
  ended=$?
  [ "$RC" -eq 124 ] || RC="$ended"
  PID=""
  RAN=$(($(now) - began))
  [ -s "$ERR" ] && head -c 2000 "$ERR" >&2
  return 0
}

CHOSEN="$(mode)"
WAYS="software" WHY="chosen"
if [ "$CHOSEN" != software ]; then
  WHY="$(no_igpu)"
  if [ -z "$WHY" ]; then
    WHY="failed"
    WAYS=""
    for w in full encode; do
      if [ "$CHOSEN" = automatic ] && resting "$w"; then
        say "$w failed a little while ago; not trying it yet"
      else
        WAYS="$WAYS $w"
      fi
    done
    WAYS="$WAYS software"
  fi
fi
# The driver that was tested on the NAS; a set one wins.
export LIBVA_DRIVER_NAME="${LIBVA_DRIVER_NAME:-iHD}"

START="$(now)"
FAILED=""
for w in $WAYS; do
  # Little time left before MediaMTX gives up on the copy: what's sure to work.
  if [ "$w" = encode ] && [ $(($(now) - START)) -ge "$PATIENCE" ]; then
    FAILED="$FAILED $w"
    continue
  fi
  why=ok
  [ "$w" = software ] && why="$WHY"
  say "starting: $w ($CHOSEN)"
  run "$w" "$why"
  if [ "$RC" -ne 0 ] && [ "$RAN" -lt "$SETTLED" ] && sound_too_big; then
    say "the sound has packets too big to send as they are; making it again at 256 kbps"
    safe_sound
    run "$w" "$why"
  fi
  if [ "$RAN" -ge "$SETTLED" ] && [ "$RC" -ne 124 ]; then
    # It worked. So whatever failed just before it on this same feed is to
    # blame itself: left alone for a while.
    for f in $FAILED; do now > "$STATE/failed-$KIND-$f"; done
    if [ "$RC" -ne 0 ]; then sound_too_big || driver_died; fi
    say "$w ended after $RAN s (exit $RC)"
    rm -f "$PROGRESS" "$ERR"
    # MediaMTX starts it again while anyone is watching.
    exit "$RC"
  fi
  say "$w didn't start (exit $RC after $RAN s)"
  FAILED="$FAILED $w"
done
# Nothing started, software included: the feed's gone, most likely. Nothing is
# held against the iGPU for that.
rm -f "$PROGRESS" "$ERR"
exit 1
