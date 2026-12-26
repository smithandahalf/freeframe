#!/bin/bash
# Sound against picture on this Mac: test clips only. Records its own window and the Mac's sound while it runs, and keeps nothing.
cd "$(dirname "$0")" || exit 1
command -v swiftc >/dev/null || { echo "STOPPED: this needs Apple's command line tools (xcode-select --install)"; exit 1; }
python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 & S=$!
trap 'kill $S 2>/dev/null' EXIT
echo "Building..."; swiftc -O -swift-version 5 -suppress-warnings main.swift -o /tmp/soundtest || exit 1
/tmp/soundtest "$@" 2>&1 | grep -v "^20[0-9][0-9]-" | tee result.txt
pbcopy < result.txt 2>/dev/null && echo "(Copied. Paste it into the chat.)"
