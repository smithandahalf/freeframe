#!/bin/bash
# Builds FreeFrame.app and FreeFrame.dmg (fork). Needs a Mac with Apple's
# command line tools (xcode-select --install); no Xcode project.
#   apps/mac/build.sh [version]
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${1:-1.0}"
BUILD="$(date +%Y%m%d%H%M)"
OUT=build
APP="$OUT/FreeFrame.app"
rm -rf "$OUT" && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# One binary for Apple silicon and Intel.
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" \
    -framework AppKit -framework WebKit -framework UniformTypeIdentifiers \
    FreeFrame/main.swift -o "$OUT/FreeFrame-$arch"
done
lipo -create "$OUT/FreeFrame-arm64" "$OUT/FreeFrame-x86_64" -output "$APP/Contents/MacOS/FreeFrame"
sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD/" FreeFrame/Info.plist > "$APP/Contents/Info.plist"

# The icon, drawn from the web app's own if there is one.
SRC=""
for f in FreeFrame/AppIcon.png; do
  [ -f "$f" ] && SRC="$f" && break
done
if [ -n "$SRC" ]; then
  SET="$OUT/AppIcon.iconset"; mkdir -p "$SET"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$SRC" --out "$SET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$SRC" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$SET" -o "$APP/Contents/Resources/AppIcon.icns"
fi

# Signed for this Mac only (no Apple developer account): the first open is
# right-click › Open.
codesign --force --deep --sign - "$APP"

hdiutil create -volname FreeFrame -srcfolder "$APP" -ov -format UDZO "$OUT/FreeFrame.dmg" >/dev/null
echo "Built $APP and $OUT/FreeFrame.dmg"
