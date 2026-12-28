#!/bin/sh
# Which way of making Data saver and Cellular looks best at the bitrates they
# have, on real footage (fork). Run by `live-check.sh quality CLIP` inside a
# throwaway copy of MediaMTX's image; POSIX sh.
#
# The clip is first made into what OBS sends (1080p, H.264, 12 Mbps), and each
# way then makes its copy from that. For each: the picture against the feed
# (SSIM: the whole, and its worst twentieth of frames), how fast it went, and
# the processor it would take live. With /out there, the copies are kept in it,
# to be looked at.
set -u
SECS="${HWENC_SECONDS:-20}"
HWENC_SECONDS="$SECS"
HWENC_LIB=1
# shellcheck source=/dev/null
. "${HWENC_SCRIPT:-/check.sh}"

HWIN="-init_hw_device vaapi=va:$DEV -filter_hw_device va -hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi"
GOP="-g 24 -bf 0 -an"
rate() { echo "-b:v $1 -maxrate $1 -bufsize $1"; }

# way NAME SRC HEIGHT BITRATE: its ffmpeg arguments.
#   software       as before hardware encoding
#   igpu           as #438 has it now
#   igpu-hq        the iGPU's better scaler
#   igpu-hq-slow   ...and its slowest, finest encode
#   igpu-hq-high   ...and High profile
#   x264-PRESET    decoded and scaled (better scaler) on the iGPU, encoded by
#                  x264: veryfast is today's, the rest are finer. -high: High
#                  profile.
way() {
  w="$1" src="$2" h="$3" r="$(rate "$4")"
  hq="scale_vaapi=w=-2:h=$h:format=nv12:mode=hq"
  case "$w" in
  software) sw_args "$src" "$h" "$4" ;;
  igpu) echo "$HWIN -t $SECS -i $src -map 0:v:0 -vf scale_vaapi=w=-2:h=$h:format=nv12 -c:v h264_vaapi -profile:v main $r $GOP -async_depth 1" ;;
  igpu-hq) echo "$HWIN -t $SECS -i $src -map 0:v:0 -vf $hq -c:v h264_vaapi -profile:v main $r $GOP -async_depth 1" ;;
  igpu-hq-slow) echo "$HWIN -t $SECS -i $src -map 0:v:0 -vf $hq -c:v h264_vaapi -profile:v main -compression_level 1 $r $GOP -async_depth 1" ;;
  igpu-hq-high) echo "$HWIN -t $SECS -i $src -map 0:v:0 -vf $hq -c:v h264_vaapi -profile:v high -compression_level 1 $r $GOP -async_depth 1" ;;
  x264-*)
    p="${w#x264-}" prof=main
    case "$p" in *-high) p="${p%-high}" prof=high ;; esac
    echo "$HWIN -t $SECS -i $src -map 0:v:0 -vf $hq,hwdownload,format=nv12,format=yuv420p -c:v libx264 -preset $p -tune zerolatency -profile:v $prof $r $GOP"
    ;;
  esac
}
WAYS="software igpu igpu-hq igpu-hq-slow igpu-hq-high x264-veryfast x264-faster x264-fast x264-medium x264-medium-high x264-slow-high"

# score OUT FEED HEIGHT: "WHOLE WORST": SSIM over all of it, and the mean of
# its worst twentieth of frames.
score() {
  ffmpeg -nostdin -hide_banner -loglevel error -i "$1" -t "$SECS" -i "$2" \
    -lavfi "[1:v]scale=-2:$3:flags=bicubic[r];[0:v][r]ssim=stats_file=-" -f null - 2>/dev/null |
    sed -n 's/.*All:\([0-9.]*\).*/\1/p' | sort -n |
    awk '{ v[NR] = $1; s += $1 } END { if (!NR) exit 1; k = int((NR + 19) / 20); for (i = 1; i <= k; i++) t += v[i]; printf "%.4f %.4f", s / NR, t / k }'
}

if [ "${QUALITY_LIB:-}" = 1 ]; then return 0 2>/dev/null || exit 0; fi

CLIP="${HWENC_CLIP:-}"
if [ -z "$CLIP" ] || [ ! -r "$CLIP" ]; then echo "No clip to read."; exit 1; fi
export LIBVA_DRIVER_NAME="${LIBVA_DRIVER_NAME:-iHD}"
# As the Live Room's container has it: allowed to use the device, and its node made here.
[ -e "$DEV" ] || { mkdir -p "${DEV%/*}" && mknod "$DEV" c 226 128; } 2>/dev/null
FEED="$W/feed.mp4"
echo "Making the feed OBS would send from $SECS s of the clip (from ${HWENC_START:-0} s in)..."
if ! ffmpeg -nostdin -hide_banner -loglevel error -y -ss "${HWENC_START:-0}" -t "$SECS" -i "$CLIP" -map 0:v:0 \
  -vf "scale=1920:1080:force_original_aspect_ratio=decrease:flags=bicubic,pad=1920:1080:-1:-1,format=yuv420p" \
  -c:v libx264 -preset veryfast -profile:v high -b:v 12M -maxrate 12M -bufsize 12M -g 48 -bf 0 -an "$FEED"; then
  echo "Couldn't read the clip."
  exit 1
fi
info="$(segment "$FEED" "$SECS")"
want="${info%% *}" seg="${info#* }"
echo "$want frames, $seg s"
bad=0
for t in "Cellular:480:600k" "Data saver:720:1500k"; do
  label="${t%%:*}" rest="${t#*:}"
  h="${rest%%:*}" br="${rest#*:}"
  echo
  echo "== $label: ${h}p at $br"
  printf '%-18s %8s %14s %8s %16s\n' way SSIM "worst frames" speed "CPU if live"
  for w in $WAYS; do
    out="$W/$h-$w.mp4"
    # shellcheck disable=SC2046
    enc "$h-$w" "$out" "$want" "$seg" -- $(way "$w" "$FEED" "$h" "$br") > "$W/$h-$w.txt" 2>&1
    if ! ok "$h-$w"; then
      printf '%-18s FAILED: %s\n' "$w" "$(tail -n 2 "$W/$h-$w.txt" | tr '\n' ' ' | cut -c1-200)"
      case "$w" in software | igpu) bad=1 ;; esac
      continue
    fi
    wall="$(sed -n "s/^$h-$w OK //p" "$RESULTS")"
    cpu="$(sed -n 's/.*, \([0-9.]*\) s CPU,.*/\1/p' "$W/$h-$w.txt")"
    s="$(score "$out" "$FEED" "$h")" || s="? ?"
    printf '%-18s %8s %14s %7sx %14s%%\n' "$w" "${s% *}" "${s#* }" "$(speed "$seg" "$wall")" \
      "$(awk -v c="${cpu:-0}" -v s="$seg" 'BEGIN { printf "%.0f of a core", 100 * c / s }' | sed 's/ of a core//')"
    [ -d /out ] && cp "$out" "/out/$h-$w.mp4"
  done
done
[ -d /out ] && cp "$FEED" /out/feed.mp4
echo
echo "SSIM: 1 is identical, higher is better; it's the picture at the copy's own size."
echo "CPU if live: of one core of four, for that one copy."
[ "$bad" -eq 0 ]
