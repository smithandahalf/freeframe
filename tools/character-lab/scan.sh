#!/bin/bash
# Usage: bash scan.sh job.json movie.mov new.ffcast [local-Community-1-directory]
set -euo pipefail
umask 077
if [[ $# -lt 3 || $# -gt 4 || ! -f "$1" || ! -f "$2" || -e "$3" || -L "$3" ]]; then
  echo "Use a job, a local flattened movie and a NEW output path. Optionally add a local Community-1 model directory." >&2
  exit 1
fi
base="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
swiftc -O -target "$(uname -m)-apple-macosx14.0" "$base/main.swift" -o "$work/character-scan"
# Refuse to run without the network restriction. Do not replace with an
# automatic unsandboxed fallback on systems that cannot apply the policy.
offline() { /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' "$@"; }
offline /usr/bin/true
if [[ $# == 4 ]]; then
  # Wait for both audio processes to finish before the picture pass. The
  # temporary file holds anonymous timings only, in a private directory.
  python="$(command -v "${FF_PYTHON:-python3}")"
  offline "$work/character-scan" pcm "$2" |
    offline "$python" -I "$base/voices.py" "$4" > "$work/turns"
  offline "$work/character-scan" combined "$2" "$1" "$3" < "$work/turns"
else
  offline "$work/character-scan" picture "$2" "$1" "$3"
fi
