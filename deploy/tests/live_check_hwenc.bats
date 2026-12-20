#!/usr/bin/env bats
# deploy/live-check-hwenc.sh (fork): a failed or short encode is reported as
# FAILED, never as a timing, and a group only claims faster than real time
# when every encode in it succeeded. A stand-in ffmpeg drives the logic, so
# these run without ffmpeg or an iGPU; the last test uses a real ffmpeg
# when there is one.

SCRIPT="$BATS_TEST_DIRNAME/../live-check-hwenc.sh"

setup() {
  T="$(mktemp -d)"
  mkdir -p "$T/bin"
  # Stand-in ffmpeg. FAKE_FAIL: a word whose presence in the arguments
  # makes it fail. FAKE_FRAMES: how many frames a decoded file has.
  cat > "$T/bin/ffmpeg" <<'EOF'
#!/bin/sh
for a in "$@"; do
  if [ -n "${FAKE_FAIL:-}" ] && [ "$a" = "$FAKE_FAIL" ]; then
    echo "Unknown encoder '$a'" >&2
    echo "Error selecting an encoder" >&2
    exit 8
  fi
done
prev=""
for a in "$@"; do
  if [ "$prev" = "-i" ] && [ "${a#/}" != "$a" ] && [ ! -e "$a" ]; then
    echo "$a: No such file or directory" >&2
    exit 254
  fi
  prev="$a"
done
case " $* " in
*" -progress "*) echo "frame=${FAKE_FRAMES:-48}"; echo "progress=end"; exit 0 ;;
esac
for last in "$@"; do :; done
[ "$last" = - ] || : > "$last"
echo "bench: utime=0.500s stime=0.100s rtime=0.400s" >&2
EOF
  chmod +x "$T/bin/ffmpeg"
  export PATH="$T/bin:$PATH" HWENC_DIR="$T/work" HWENC_SECONDS=2 HWENC_LIB=1
  : > "$T/in.mp4"
  # shellcheck source=/dev/null
  . "$SCRIPT"
  set +u # the script's own setting; bats doesn't expect it
}

teardown() {
  rm -rf "$T"
}

@test "a missing input is FAILED with ffmpeg's error, and no timing" {
  run enc t1 "$T/o.mp4" 48 -- -i "$T/nope.mp4"
  [ "$status" -eq 1 ]
  [[ "$output" == *"t1: FAILED (ffmpeg exit 254)"* ]]
  [[ "$output" == *"No such file or directory"* ]]
  [[ "$output" != *"wall"* ]]
  grep -q '^t1 FAILED$' "$RESULTS"
}

@test "an encoder that fails is FAILED, keeping ffmpeg's message" {
  FAKE_FAIL=h264_vaapi run enc t2 "$T/o.mp4" 48 -- -i "$T/in.mp4" -c:v h264_vaapi
  [ "$status" -eq 1 ]
  [[ "$output" == *"FAILED (ffmpeg exit 8)"* ]]
  [[ "$output" == *"Unknown encoder 'h264_vaapi'"* ]]
}

@test "a short output is FAILED even though ffmpeg succeeded" {
  FAKE_FRAMES=30 run enc t3 "$T/o.mp4" 48 -- -i "$T/in.mp4"
  [ "$status" -eq 1 ]
  [[ "$output" == *"FAILED (the output has 30 frames; the input has 48)"* ]]
  ! grep -q '^t3 OK' "$RESULTS"
}

@test "a whole output is ok, with wall and CPU time" {
  run enc t4 "$T/o.mp4" 48 -- -i "$T/in.mp4"
  [ "$status" -eq 0 ]
  [[ "$output" == *"t4: ok,"*"0.6 s CPU, 48 frames"* ]]
  grep -q '^t4 OK ' "$RESULTS"
}

@test "one failure in a group means no real-time claim" {
  export FAKE_FAIL=bad
  group_start
  group_add g-a "$T/a.mp4" 48 -- -i "$T/in.mp4"
  group_add g-b "$T/b.mp4" 48 -- -i "$T/in.mp4" -c:v bad
  # Not through `run`: its subshell can't wait for this shell's jobs.
  group_end grp > "$T/out" 2>&1
  output="$(cat "$T/out")"
  grep -q '^g-a OK ' "$RESULTS"
  grep -q '^g-b FAILED$' "$RESULTS"
  [[ "$output" == *"grp: FAILED (not every encode completed; no timing claimed)"* ]]
  [[ "$output" != *"faster than real time"* ]]
}

@test "a group whose encodes all succeed is reported" {
  group_start
  group_add g-c "$T/c.mp4" 48 -- -i "$T/in.mp4"
  group_add g-d "$T/d.mp4" 48 -- -i "$T/in.mp4"
  group_end grp2 > "$T/out" 2>&1
  [[ "$(cat "$T/out")" == *"grp2: all ok"*"faster than real time"* ]]
}

@test "quality isn't measured for a failed encode" {
  echo "t5 FAILED" >> "$RESULTS"
  run ssim t5 "$T/o.mp4" "$T/in.mp4" 720
  [[ "$output" == "t5: skipped (encode failed)" ]]
}

@test "the whole run fails when the software encoder can't run" {
  FAKE_FAIL=zerolatency HWENC_LIB= HWENC_NO_HW=1 run sh "$SCRIPT"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAILED (ffmpeg exit 8)"* ]]
  [[ "$output" != *"faster than real time"* ]]
  [[ "$output" == *"0 ok,"* ]]
}

@test "with a real ffmpeg: a nonexistent input fails, a real encode passes" {
  PATH="${PATH#"$T/bin:"}"
  command -v ffmpeg >/dev/null || skip "no ffmpeg here"
  run enc real-bad "$T/o.mp4" 48 -- -i "$T/missing.mkv" -c:v libx264
  [ "$status" -eq 1 ]
  [[ "$output" == *"FAILED"* ]]
  ffmpeg -nostdin -v error -f lavfi -i testsrc2=size=320x240:rate=24 -t 2 -pix_fmt yuv420p "$T/src.mp4"
  run enc real-ok "$T/o2.mp4" 48 -- -i "$T/src.mp4" -c:v libx264 -preset ultrafast
  [ "$status" -eq 0 ]
  [[ "$output" == *"real-ok: ok,"*"48 frames"* ]]
}
