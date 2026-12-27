#!/usr/bin/env bats
# deploy/live-gpu-image.sh (fork): the Intel driver is added to the MediaMTX
# that's here, and anything odd leaves the Live Room as it is.

SCRIPT="$BATS_TEST_DIRNAME/../live-gpu-image.sh"

setup() {
  T="$(mktemp -d)"
  cd "$T"
  mkdir bin live
  # HERE: images on this machine. VERSION_NEW: what the built one says it is.
  cat > bin/docker <<'EOF'
#!/bin/sh
echo "$*" >> "$T/calls"
case "$1" in
image) case " ${HERE:-} " in *" $3 "*) exit 0 ;; esac; exit 1 ;;
pull) [ -z "${NO_PULL:-}" ] ;;
build) [ -z "${NO_BUILD:-}" ] ;;
run) case "$*" in
  *--version*) case "$*" in *-gpu:*) echo "${VERSION_NEW:-v1}" ;; *) echo v1 ;; esac ;;
  *) [ -z "${NO_HW:-}" ] ;;
  esac ;;
esac
EOF
  chmod +x bin/docker
  export T PATH="$T/bin:$PATH" HERE="bluenviron/mediamtx:latest-ffmpeg"
  : > .env.prod
}
teardown() { cd /; rm -rf "$T"; }

@test "made from the image that's here, without asking for another" {
  run bash "$SCRIPT" docker
  [ "$status" -eq 0 ]
  ! grep -q '^pull' "$T/calls"
  grep -q '^tag bluenviron/mediamtx:latest-ffmpeg freeframe-mediamtx-base:local$' "$T/calls"
  grep -q '^build --build-arg BASE=freeframe-mediamtx-base:local ' "$T/calls"
  [[ "$output" == *"MediaMTX v1, unchanged"* ]]
  [[ "$output" == *"hardware encoding works"* ]]
}

@test "a pinned image is the one used" {
  echo 'MEDIAMTX_IMAGE="bluenviron/mediamtx@sha256:abc"  # pinned' > .env.prod
  HERE="bluenviron/mediamtx@sha256:abc" run bash "$SCRIPT" docker
  [ "$status" -eq 0 ]
  grep -q '^tag bluenviron/mediamtx@sha256:abc freeframe-mediamtx-base:local$' "$T/calls"
}

@test "another version of MediaMTX is refused" {
  VERSION_NEW=v2 run bash "$SCRIPT" docker
  [ "$status" -ne 0 ]
  [[ "$output" == *"would have gone from v1 to v2"*"keeps its software encoder"* ]]
}

@test "no network: refused, and nothing is stopped or started" {
  NO_BUILD=1 run bash "$SCRIPT" docker
  [ "$status" -ne 0 ]
  [[ "$output" == *"keeps its software encoder"* ]]
  HERE="" NO_PULL=1 run bash "$SCRIPT" docker
  [ "$status" -ne 0 ]
  ! grep -qE '^(stop|rm|restart|up|compose)' "$T/calls"
}

@test "an iGPU that doesn't encode is only told: the script in there copes" {
  NO_HW=1 run bash "$SCRIPT" docker
  [ "$status" -eq 0 ]
  [[ "$output" == *"will be made in software"* ]]
}
