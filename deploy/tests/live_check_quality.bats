#!/usr/bin/env bats
# deploy/live-check-quality.sh (fork): the ways it compares, and the bitrates.

setup() {
  T="$(mktemp -d)"
  export HWENC_DIR="$T/w" HWENC_SCRIPT="$BATS_TEST_DIRNAME/../live-check-hwenc.sh" QUALITY_LIB=1
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../live-check-quality.sh"
  set +u
}
teardown() { rm -rf "$T"; }

@test "every way has arguments, and none changes the bitrate or the keyframes" {
  for w in $WAYS; do
    a="$(way "$w" feed.mp4 480 600k)"
    [[ "$a" == *"-b:v 600k -maxrate 600k -bufsize 600k -g 24 -bf 0"* ]]
  done
}

@test "x264 on the iGPU's pictures: decoded and scaled there, today's preset or finer" {
  a="$(way x264-medium-high feed.mp4 480 600k)"
  [[ "$a" == *"-hwaccel vaapi"*"mode=hq,hwdownload"*"-preset medium -tune zerolatency -profile:v high"* ]]
  [[ "$(way x264-veryfast feed.mp4 480 600k)" == *"-preset veryfast -tune zerolatency -profile:v main"* ]]
}
