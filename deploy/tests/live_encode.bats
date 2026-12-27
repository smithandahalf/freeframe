#!/usr/bin/env bats
# live/encode.sh (fork): which encoder makes a lighter copy, and that there's
# always one. A stand-in ffmpeg plays each way of failing; no iGPU needed.

SCRIPT="$BATS_TEST_DIRNAME/../../live/encode.sh"

setup() {
  T="$(mktemp -d)"
  mkdir -p "$T/bin" "$T/state"
  # FAKE_FAIL / FAKE_HANG: the ways (full, encode, software) that fail at once,
  # or never give a picture. The others encode for FAKE_FOR seconds.
  cat > "$T/bin/ffmpeg" <<'EOF'
#!/bin/sh
case "$*" in *-encoders*) [ -n "${FAKE_NO_ENCODER:-}" ] || echo " V..... h264_vaapi"; echo " V..... libx264"; exit 0 ;; esac
for last in "$@"; do :; done
way="${last#*encoder=}"; way="${way%%&*}"
echo "$*" >> "$T/calls"; echo "$way" >> "$T/ways"; echo "$last" >> "$T/out"
case "$*" in *"-c:a copy"*) if [ -n "${FAKE_BIG_SOUND:-}" ]; then sleep 0.5; echo "[rtp @ 0x1] Packet size 1276 too large for max RTP payload size 1188" >&2; exit 234; fi ;; esac
case " ${FAKE_FAIL:-} " in *" $way "*) echo "no $way here" >&2; exit 8 ;; esac
case " ${FAKE_HANG:-} " in *" $way "*) exec sleep 60 ;; esac
p=""; prev=""; for a in "$@"; do [ "$prev" = -progress ] && p="$a"; prev="$a"; done
[ -n "$p" ] && echo "frame=12" >> "$p"
trap 'echo stopped >> "$T/stopped"; exit 255' INT TERM
i=0; while [ "$i" -lt "$((${FAKE_FOR:-3} * 10))" ]; do sleep 0.1; i=$((i + 1)); done
[ -z "${FAKE_SAY:-}" ] || echo "$FAKE_SAY" >&2
exit "${FAKE_END:-0}"
EOF
  printf '#!/bin/sh\n[ -n "${FAKE_MODE:-}" ] || exit 1\necho "$FAKE_MODE"\n' > "$T/bin/wget"
  chmod +x "$T/bin/ffmpeg" "$T/bin/wget"
  : > "$T/dri"
  export T PATH="$T/bin:$PATH" G1=00000000-0000-0000-0000-000000000001 LIVE_ENCODER_STATE="$T/state" LIVE_ENCODER_DEVICE="$T/dri"
  export MTX_PATH="live-media/p/$G1/program-lite" LIVE_ENCODER_SETTLED=2 LIVE_ENCODER_STUCK=2 LIVE_ENCODER_PATIENCE=2
  unset FAKE_BIG_SOUND FAKE_SAY LIVE_ENCODER FAKE_MODE FAKE_FAIL FAKE_HANG FAKE_END FAKE_NO_ENCODER
}
teardown() { rm -rf "$T"; }
ways() { tr '\n' ' ' < "$T/ways"; }

@test "the iGPU does all of it where it can" {
  run sh "$SCRIPT" lite
  [ "$status" -eq 0 ]
  [ "$(ways)" = "full " ]
  grep -q "encoder=full&why=ok" "$T/out"
  grep -q -- "-hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi .*scale_vaapi=w=-2:h=720:format=nv12:mode=hq.*h264_vaapi -profile:v high.*-b:v 1500k .*-async_depth 1 -compression_level 1 " "$T/calls"
}

@test "full fails: decoded in software; that fails too: software" {
  FAKE_FAIL=full run sh "$SCRIPT" lite
  [ "$(ways)" = "full encode " ]
  : > "$T/ways"
  rm -f "$T/state"/*
  FAKE_FAIL="full encode" run sh "$SCRIPT" lite
  [ "$status" -eq 0 ]
  [ "$(ways)" = "full encode software " ]
  grep -q "encoder=software&why=failed" "$T/out"
}

@test "a driver that hangs is stopped, and software takes over at once" {
  FAKE_HANG=full run sh "$SCRIPT" lite
  [ "$status" -eq 0 ]
  [ "$(ways)" = "full software " ]
}

@test "without an iGPU, or an ffmpeg that can use it, only software, and it says why" {
  LIVE_ENCODER_DEVICE="$T/none" run sh "$SCRIPT" cell
  [ "$(ways)" = "software " ]
  grep -q "why=no-device" "$T/out"
  : > "$T/ways"
  FAKE_NO_ENCODER=1 run sh "$SCRIPT" cell
  [ "$(ways)" = "software " ]
  grep -q "why=no-encoder" "$T/out"
}

@test "the graphics device goes and comes back: software meanwhile, by itself" {
  # As in the container: leave to use it, and no node until one is made.
  printf '#!/bin/sh\necho "$*" >> "$T/mknod"\n: > "$1"\n' > "$T/bin/mknod"
  chmod +x "$T/bin/mknod"
  export LIVE_ENCODER_SYS="$T/sys" LIVE_ENCODER_DEVICE="$T/dev/dri/renderD128"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "software " ]
  grep -q "why=no-device" "$T/out"
  [ ! -e "$T/mknod" ]
  : > "$T/sys"
  : > "$T/ways"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "full " ]
  [ "$(cat "$T/mknod")" = "$T/dev/dri/renderD128 c 226 128" ]
  # Gone again, its node left behind: that isn't taken for the device.
  rm "$T/sys"
  : > "$T/ways"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "software " ]
}

@test "software chosen: the iGPU isn't touched, and it's the command it always was" {
  FAKE_MODE=software run sh "$SCRIPT" lite
  [ "$(ways)" = "software " ]
  s="rtsp://127.0.0.1:8554/live-media/p/$G1"
  want="-hide_banner -loglevel error -rtsp_transport tcp -i $s/program -map 0:v:0 -map 0:a:0? -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -vf scale=-2:720 -b:v 1500k -maxrate 1500k -bufsize 1500k -g 24 -bf 0 -c:a copy -pkt_size 1200 -f rtsp -rtsp_transport tcp $s/program-lite?encoder=software&why=chosen"
  [ "$(cat "$T/calls")" = "$want" ]
}

@test "Cellular in software is the command it always was" {
  export MTX_PATH="live-media/p/$G1/program-cell"
  FAKE_MODE=software run sh "$SCRIPT" cell
  s="rtsp://127.0.0.1:8554/live-media/p/$G1"
  want="-hide_banner -loglevel error -rtsp_transport tcp -i $s/program -map 0:v:0 -map 0:a:0? -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -vf scale=-2:480 -b:v 600k -maxrate 600k -bufsize 600k -g 24 -bf 0 -c:a libopus -b:a 64k -application lowdelay -pkt_size 1200 -f rtsp -rtsp_transport tcp $s/program-cell?encoder=software&why=chosen"
  [ "$(cat "$T/calls")" = "$want" ]
}

@test "Automatic leaves what failed alone for a while; Hardware tries it again" {
  export FAKE_FAIL=full
  run sh "$SCRIPT" lite
  : > "$T/ways"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "encode " ]
  : > "$T/ways"
  FAKE_MODE=hardware run sh "$SCRIPT" lite
  [ "$(ways)" = "full encode " ]
  : > "$T/ways"
  LIVE_ENCODER_REST=0 run sh "$SCRIPT" lite
  [ "$(ways)" = "full encode " ]
}

@test "the feed gone: nothing is held against the iGPU" {
  FAKE_FAIL="full encode software" run sh "$SCRIPT" lite
  [ "$status" -ne 0 ]
  : > "$T/ways"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "full " ]
}

@test "a driver that dies twice in mid-stream is left alone" {
  export FAKE_SAY="[h264_vaapi @ 0x1] Failed to end picture encode issue: 24"
  FAKE_END=1 run sh "$SCRIPT" lite
  FAKE_END=1 run sh "$SCRIPT" lite
  [ "$(ways)" = "full full " ]
  : > "$T/ways"
  run sh "$SCRIPT" lite
  [ "$(ways)" = "encode " ]
}

@test "OBS stopping again and again isn't held against the iGPU" {
  export FAKE_END=1 FAKE_SAY="[rtsp @ 0x1] Connection reset by peer"
  for _ in 1 2 3; do run sh "$SCRIPT" lite; done
  [ "$(ways)" = "full full full " ]
}

@test "one packet of sound too big to send: made again, the same way, and from then on" {
  FAKE_BIG_SOUND=1 run sh "$SCRIPT" lite
  [ "$status" -eq 0 ]
  [ "$(ways)" = "full full " ]
  tail -1 "$T/calls" | grep -q -- "-c:a libopus -b:a 256k -vbr off"
  : > "$T/calls"
  run sh "$SCRIPT" lite
  grep -q -- "-c:a libopus -b:a 256k -vbr off" "$T/calls"
}

@test "MediaMTX stopping it as the copy breaks off: what broke it is still noted" {
  # (The script is stopped before it has seen that ffmpeg ended.)
  export MTX_PATH="live-media/p/$G1/program-lite" LIVE_ENCODER_STUCK=5
  printf '#!/bin/sh\nsleep 0.4\necho "Packet size 1276 too large for max RTP payload size 1188" >&2\nkill -TERM "$PPID"\nexit 234\n' > "$T/bin/ffmpeg2"
  sed -i 's/^case "\$\*" in \*"-c:a copy"/[ -n "${FAKE_PULL:-}" ] \&\& exec sh "$T\/bin\/ffmpeg2"\n&/' "$T/bin/ffmpeg"
  FAKE_MODE=software FAKE_PULL=1 run sh "$SCRIPT" lite
  FAKE_MODE=software run sh "$SCRIPT" lite
  tail -1 "$T/calls" | grep -q -- "-c:a libopus -b:a 256k -vbr off"
}

@test "the API doesn't answer: LIVE_ENCODER, else Automatic" {
  LIVE_ENCODER=software run sh "$SCRIPT" lite
  [ "$(ways)" = "software " ]
  : > "$T/ways"
  LIVE_ENCODER=rubbish run sh "$SCRIPT" lite
  [ "$(ways)" = "full " ]
}

@test "stopped by MediaMTX: ffmpeg is stopped with it, and nothing else starts" {
  for mode in automatic software; do
    : > "$T/ways"; rm -f "$T/stopped"
    FAKE_MODE=$mode FAKE_FOR=30 sh "$SCRIPT" lite >/dev/null 2>&1 &
    p=$!
    sleep 1.5
    kill -INT $p 2>/dev/null; kill -TERM $p
    s=$(date +%s); wait $p || true
    [ $(($(date +%s) - s)) -le 3 ]
    [ -e "$T/stopped" ]
    [ "$(wc -l < "$T/ways")" -eq 1 ]
  done
}
