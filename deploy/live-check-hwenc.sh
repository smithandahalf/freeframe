#!/bin/sh
# The encoder test that `live-check.sh hwenc` runs inside a throwaway copy
# of the running MediaMTX image (fork). POSIX sh: that image's shell is
# BusyBox. Nothing here touches a running service.
#
# Every encode is checked: ffmpeg's exit status, then the output decoded
# and its frames counted against the input's. A failed or short encode is
# reported as FAILED with ffmpeg's last lines, never as a timing, and is
# left out of the quality scores. "Faster than real time" is claimed for a
# group run at once only when every encode in it succeeded.
#
# Settings (environment):
#   HWENC_SECONDS  how much of each input to encode (default 20)
#   HWENC_DIR      scratch folder (default /tmp/hwenc)
#   HWENC_DEVICE   the iGPU's render node (default /dev/dri/renderD128)
#   HWENC_CLIP     a real clip to test too (1080p23.976 H.264 from OBS or
#                  the cut is the representative case)
#   HWENC_NO_HW=1  skip the iGPU (for testing this script without one)
set -u

SECS="${HWENC_SECONDS:-20}"
W="${HWENC_DIR:-/tmp/hwenc}"
DEV="${HWENC_DEVICE:-/dev/dri/renderD128}"
mkdir -p "$W"
RESULTS="$W/results"
: > "$RESULTS"

up() { cut -d' ' -f1 /proc/uptime; }
since() { awk -v a="$1" -v b="$(up)" 'BEGIN { printf "%.1f", b - a }'; }

# Decodes a file's first video stream and prints "FRAMES SECONDS": how
# many frames it has and how long they last (empty if it can't be decoded).
# Optional second argument: only the first that many seconds. The length is
# taken from the frames' own timestamps (framecrc lists each decoded
# frame's time and duration in the stream's time base): from the first
# frame's start to the last frame's end. ffmpeg's progress clock isn't
# used, because builds differ on whether it includes the last frame.
segment() {
  if [ -n "${2:-}" ]; then
    ffmpeg -nostdin -v error -t "$2" -i "$1" -map 0:v:0 -f framecrc - 2>/dev/null
  else
    ffmpeg -nostdin -v error -i "$1" -map 0:v:0 -f framecrc - 2>/dev/null
  fi | awk -F', *' '
    /^#tb 0:/ { split($0, t, ": *"); split(t[2], q, "/"); num = q[1]; den = q[2] }
    /^#/ { next }
    $1 + 0 == 0 && NF >= 4 {
      n++
      if (n == 1) first = $3
      end = $3 + $4
    }
    END {
      if (n == 0) exit
      if (num > 0 && den > 0) printf "%d %.3f\n", n, (end - first) * num / den
      else print n, ""
    }'
}
count_frames() { segment "$@" | cut -d' ' -f1; }

# Speed against real time: SECONDS of video encoded in WALL seconds.
speed() { awk -v w="$2" -v s="$1" 'BEGIN { if (s > 0 && w > 0) printf "%.2f", s / w; else printf "?" }'; }

# enc_run NAME OUT -- ffmpeg arguments (input and options; the output file
# goes last): only the encode, timed on its own. Writes "EXIT WALL END" to
# NAME.enc for enc_check.
enc_run() {
  name="$1" out="$2"
  shift 3
  rm -f "$out"
  s="$(up)"
  rc=0
  ffmpeg -hide_banner -nostdin -y -benchmark "$@" "$out" > "$W/$name.log" 2>&1 || rc=$?
  e="$(up)"
  echo "$rc $(awk -v a="$s" -v b="$e" 'BEGIN { printf "%.2f", b - a }') $e" > "$W/$name.enc"
  return "$rc"
}

# enc_check NAME OUT EXPECTED_FRAMES SEGMENT_SECONDS: after the encode,
# checks it and prints its result line; returns 0 only when it succeeded
# and its output is whole.
enc_check() {
  name="$1" out="$2" ewant="$3" eseg="$4"
  read -r rc wall _ < "$W/$name.enc" || rc=1
  if [ "$rc" -ne 0 ]; then
    echo "$name: FAILED (ffmpeg exit $rc)"
    tail -n 4 "$W/$name.log" | sed "s/^/$name:   /"
    echo "$name FAILED" >> "$RESULTS"
    return 1
  fi
  got="$(count_frames "$out")"
  if [ -z "$got" ] || [ "$((got - ewant))" -gt 1 ] || [ "$((ewant - got))" -gt 1 ]; then
    echo "$name: FAILED (the output has ${got:-no readable} frames; the input has $ewant)"
    echo "$name FAILED" >> "$RESULTS"
    return 1
  fi
  cpu="$(sed -n 's/.*bench: utime=\([0-9.]*\)s stime=\([0-9.]*\)s.*/\1 \2/p' "$W/$name.log" | awk '{ printf "%.1f", $1 + $2 }')"
  echo "$name: ok, encoded ${eseg:-?} s of video in ${wall} s (speed $(speed "$eseg" "$wall")x), ${cpu:-?} s CPU, $got frames"
  echo "$name OK $wall" >> "$RESULTS"
  return 0
}

# enc NAME OUT EXPECTED_FRAMES SEGMENT_SECONDS -- ffmpeg arguments
enc() {
  n="$1" o="$2" f="$3" d="$4"
  shift 4
  enc_run "$n" "$o" "$@"
  enc_check "$n" "$o" "$f" "$d"
}

ok() { grep -q "^$1 OK " "$RESULTS"; }

# Encodes run at the same time: group_start, then group_add for each (enc's
# arguments), then group_end TITLE SEGMENT_SECONDS. The encodes are timed
# from the start until the last one finishes; checking their outputs
# happens afterwards and isn't part of that time.
group_start() { GROUP_PIDS="" GROUP_ITEMS="" GROUP_T="$(up)"; }
group_add() { # NAME OUT EXPECTED_FRAMES SEGMENT_SECONDS -- args
  n="$1" o="$2" f="$3" d="$4"
  shift 4
  GROUP_ITEMS="$GROUP_ITEMS $n|$o|$f|$d"
  enc_run "$n" "$o" "$@" &
  GROUP_PIDS="$GROUP_PIDS $!"
}
group_end() {
  title="$1" seg="$2" all=1 last="$GROUP_T"
  for p in $GROUP_PIDS; do wait "$p" || all=0; done
  for it in $GROUP_ITEMS; do
    n="${it%%|*}"
    e="$(cut -d' ' -f3 "$W/$n.enc" 2>/dev/null)"
    [ -n "$e" ] && last="$(awk -v a="$last" -v b="$e" 'BEGIN { print (b > a ? b : a) }')"
  done
  span="$(awk -v a="$GROUP_T" -v b="$last" 'BEGIN { printf "%.2f", b - a }')"
  for it in $GROUP_ITEMS; do
    IFS='|' read -r n o f d <<EOF
$it
EOF
    enc_check "$n" "$o" "$f" "$d" || all=0
  done
  if [ "$all" -ne 1 ]; then
    echo "$title: FAILED (not every encode completed; no timing claimed)"
    echo "$title FAILED" >> "$RESULTS"
  elif [ -z "$seg" ]; then
    echo "$title: all ok, encoding took ${span} s; the input's length couldn't be measured, so no real-time claim"
    echo "$title SLOW $span" >> "$RESULTS"
  elif awk -v w="$span" -v s="$seg" 'BEGIN { exit !(w < s) }'; then
    echo "$title: all ok, encoding took ${span} s for ${seg} s of video (speed $(speed "$seg" "$span")x): faster than real time"
    echo "$title OK $span" >> "$RESULTS"
  else
    echo "$title: all ok, but encoding took ${span} s for ${seg} s of video (speed $(speed "$seg" "$span")x): slower than real time"
    echo "$title SLOW $span" >> "$RESULTS"
  fi
}

ssim() { # NAME OUT SRC HEIGHT
  ok "$1" || { echo "$1: skipped (encode failed)"; return; }
  v="$(ffmpeg -nostdin -hide_banner -t "$SECS" -i "$2" -t "$SECS" -i "$3" \
    -lavfi "[1:v]scale=-2:$4:flags=bicubic[r];[0:v][r]ssim" -f null - 2>&1 | grep -o 'All:[0-9.]*' | tail -1)"
  echo "$1: ${v:-could not measure}"
}

# Today's software settings (live/mediamtx.yml), video only.
sw_args() { # SRC HEIGHT BITRATE
  echo "-t $SECS -i $1 -map 0:v:0 -vf scale=-2:$2 -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -b:v $3 -maxrate $3 -bufsize $3 -g 24 -bf 0 -an"
}
# The iGPU encoding, with the picture decoded and scaled in software and
# then uploaded (works with any input).
up_args() {
  echo "-init_hw_device vaapi=va:$DEV -filter_hw_device va -t $SECS -i $1 -map 0:v:0 -vf format=nv12,hwupload,scale_vaapi=w=-2:h=$2 -c:v h264_vaapi -profile:v main -b:v $3 -maxrate $3 -bufsize $3 -g 24 -bf 0 -an"
}
# Everything on the iGPU: decode, scale and encode (H.264 input).
full_args() {
  echo "-hwaccel vaapi -hwaccel_device $DEV -hwaccel_output_format vaapi -t $SECS -i $1 -map 0:v:0 -vf scale_vaapi=w=-2:h=$2:format=nv12 -c:v h264_vaapi -profile:v main -b:v $3 -maxrate $3 -bufsize $3 -g 24 -bf 0 -an"
}

# The same with one thing changed at a time, to see what the iGPU's spare
# speed can buy in picture. NAME HEIGHT-independent encoder options.
TUNES="high:-profile:v_high slow:-compression_level_1 high-slow:-profile:v_high_-compression_level_1 high-slow-vbv:-profile:v_high_-compression_level_1_-bufsize_DOUBLE"
tune_args() { # SRC HEIGHT BITRATE OPTIONS (with _ between them)
  double="$((${3%k} * 2))k"
  o="$(echo "$4" | sed "s/_level/@level/g; s/_/ /g; s/@level/_level/g; s/DOUBLE/$double/")"
  # What's set again later on the line wins.
  echo "$(full_args "$1" "$2" "$3") $o"
}

# Sourced by the tests: just the functions above.
if [ "${HWENC_LIB:-}" = 1 ]; then return 0 2>/dev/null || exit 0; fi

echo "== Inputs"
SRC="$W/synthetic.mp4"
# Representative of OBS: 1080p at 23.976, H.264 High 4:2:0 at about 12 Mbps,
# with moving grain so the encoders have real work (a clean test pattern
# flatters them).
if ! ffmpeg -nostdin -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=24000/1001" -t "$SECS" \
  -vf "noise=alls=12:allf=t" -c:v libx264 -preset veryfast -profile:v high -pix_fmt yuv420p -b:v 12M -maxrate 12M -bufsize 24M -g 48 \
  "$SRC"; then
  echo "Couldn't make the synthetic input; stopping."
  exit 1
fi
INPUTS="synthetic:$SRC"
if [ -n "${HWENC_CLIP:-}" ]; then
  if [ -r "$HWENC_CLIP" ] && [ -n "$(count_frames "$HWENC_CLIP" 1)" ]; then
    INPUTS="$INPUTS clip:$HWENC_CLIP"
  else
    echo "clip: FAILED (couldn't read $HWENC_CLIP; it's left out)"
    echo "clip FAILED" >> "$RESULTS"
  fi
fi
for i in $INPUTS; do
  f="${i#*:}"
  echo "${i%%:*}: $(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,profile,width,height,r_frame_rate,pix_fmt -of csv=p=0 "$f" 2>/dev/null || echo '?')"
done

HW_UP="" HW_FULL="" HW_DRV=""
if [ "${HWENC_NO_HW:-}" != 1 ]; then
  echo "== Can the iGPU encode? (each driver)"
  if [ ! -e "$DEV" ]; then
    echo "no $DEV in this container: no iGPU test"
  elif ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q h264_vaapi; then
    echo "this ffmpeg has no h264_vaapi: no iGPU test"
  else
    for d in iHD i965; do
      export LIBVA_DRIVER_NAME="$d"
      u=no f=no
      # shellcheck disable=SC2046
      ffmpeg -nostdin -v error -y $(up_args "$SRC" 480 600k | sed "s/-t $SECS/-t 1/") -f mp4 "$W/probe-up.mp4" > "$W/probe-up-$d.log" 2>&1 \
        && [ -n "$(count_frames "$W/probe-up.mp4")" ] && u=yes
      # shellcheck disable=SC2046
      ffmpeg -nostdin -v error -y $(full_args "$SRC" 480 600k | sed "s/-t $SECS/-t 1/") -f mp4 "$W/probe-full.mp4" > "$W/probe-full-$d.log" 2>&1 \
        && [ -n "$(count_frames "$W/probe-full.mp4")" ] && f=yes
      echo "$d: encode after software decode: $u; decode, scale and encode on the iGPU: $f"
      [ "$u" = no ] && tail -n 2 "$W/probe-up-$d.log" | sed "s/^/$d:   /"
      [ "$f" = no ] && tail -n 2 "$W/probe-full-$d.log" | sed "s/^/$d:   /"
      if [ "$u" = yes ] || [ "$f" = yes ]; then
        HW_UP="$u" HW_FULL="$f" HW_DRV="$d"
        echo "using $d"
        break
      fi
    done
  fi
fi

for i in $INPUTS; do
  tag="${i%%:*}" src="${i#*:}"
  seginfo="$(segment "$src" "$SECS")"
  want="${seginfo%% *}" seg="${seginfo#* }"
  echo
  echo "== $tag: ${want:-?} frames, ${seg:-?} s, to encode (speeds are against this length)"
  [ -n "$want" ] || { echo "$tag: FAILED (couldn't decode the input)"; echo "$tag FAILED" >> "$RESULTS"; continue; }
  echo "-- software, one at a time (as now)"
  for t in 1080:3000k 720:1500k 480:600k; do
    # shellcheck disable=SC2046
    enc "$tag-sw-${t%%:*}" "$W/$tag-sw-${t%%:*}.mp4" "$want" "$seg" -- $(sw_args "$src" "${t%%:*}" "${t#*:}")
  done
  echo "-- software, Data saver and Cellular at once (both lighter copies watched)"
  group_start
  # shellcheck disable=SC2046
  group_add "$tag-swx-720" "$W/$tag-swx-720.mp4" "$want" "$seg" -- $(sw_args "$src" 720 1500k)
  # shellcheck disable=SC2046
  group_add "$tag-swx-480" "$W/$tag-swx-480.mp4" "$want" "$seg" -- $(sw_args "$src" 480 600k)
  group_end "$tag-sw-both" "$seg"
  for mode in up full; do
    if [ "$mode" = up ]; then [ "$HW_UP" = yes ] || continue; label="iGPU encode (software decode, upload)"; fi
    if [ "$mode" = full ]; then [ "$HW_FULL" = yes ] || continue; label="iGPU decode, scale and encode"; fi
    echo "-- $label, one at a time"
    for t in 1080:3000k 720:1500k 480:600k; do
      # shellcheck disable=SC2046
      enc "$tag-$mode-${t%%:*}" "$W/$tag-$mode-${t%%:*}.mp4" "$want" "$seg" -- $("${mode}_args" "$src" "${t%%:*}" "${t#*:}")
    done
    echo "-- $label, 1080p, 720p and 480p at once"
    group_start
    for t in 1080:3000k 720:1500k 480:600k; do
      # shellcheck disable=SC2046
      group_add "$tag-${mode}x-${t%%:*}" "$W/$tag-${mode}x-${t%%:*}.mp4" "$want" "$seg" -- $("${mode}_args" "$src" "${t%%:*}" "${t#*:}")
    done
    group_end "$tag-$mode-all-three" "$seg"
  done
  TUNED=""
  if [ "$HW_FULL" = yes ]; then
    echo "-- iGPU throughout, trying for a better picture at the same bitrate"
    for tune in $TUNES; do
      # (Not n: enc has one of its own, and there are no locals here.)
      tuned="${tune%%:*}"
      TUNED="$TUNED $tuned"
      for t in 720:1500k 480:600k; do
        # shellcheck disable=SC2046
        enc "$tag-$tuned-${t%%:*}" "$W/$tag-$tuned-${t%%:*}.mp4" "$want" "$seg" -- $(tune_args "$src" "${t%%:*}" "${t#*:}" "${tune#*:}")
      done
    done
  fi
  echo "-- picture quality against the input (SSIM, 1 = identical; higher is better)"
  for mode in sw up full $TUNED; do
    for h in 1080 720 480; do
      [ -e "$W/$tag-$mode-$h.log" ] && ssim "$tag-$mode-$h" "$W/$tag-$mode-$h.mp4" "$src" "$h"
    done
  done
done

echo
echo "== Summary"
if [ "${HWENC_NO_HW:-}" = 1 ]; then
  echo "iGPU: not tested (HWENC_NO_HW=1)"
elif [ -n "$HW_DRV" ]; then
  echo "iGPU: encodes with the $HW_DRV driver; full iGPU pipeline (decode, scale, encode): $HW_FULL"
else
  echo "iGPU: FAILED (no driver could encode; see above)"
  echo "igpu FAILED" >> "$RESULTS"
fi
f="$(grep -c ' FAILED$' "$RESULTS" || true)"
echo "$(grep -c ' OK ' "$RESULTS" || true) ok, ${f:-0} failed, $(grep -c ' SLOW ' "$RESULTS" || true) slower than real time"
[ "${f:-0}" -eq 0 ]
