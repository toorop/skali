#!/usr/bin/env bash
set -euo pipefail

# Builds Skali.app and a drag-and-drop Skali-v<VER>-macos-<ARCH>.dmg on macOS.
# Usage: build-dmg.sh <version> <arch_label> <bin_dir> <out_dir>

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="${1:?Missing version}"
VERSION="${VERSION#v}"
ARCH_LABEL="${2:?Missing arch label (arm64|x86_64)}"
BIN_DIR="${3:?Missing bin dir}"
OUT_DIR="${4:-$ROOT_DIR/dist-release}"

mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Build AppIcon.icns from our Skali V5 PNGs
ICONSET="$WORK/AppIcon.iconset"
mkdir -p "$ICONSET"
SRC_512="$ROOT_DIR/assets/logo/skali-icon-512.png"
sips -z 16 16     "$SRC_512" --out "$ICONSET/icon_16x16.png"      >/dev/null
sips -z 32 32     "$SRC_512" --out "$ICONSET/icon_16x16@2x.png"   >/dev/null
sips -z 32 32     "$SRC_512" --out "$ICONSET/icon_32x32.png"      >/dev/null
sips -z 64 64     "$SRC_512" --out "$ICONSET/icon_32x32@2x.png"   >/dev/null
sips -z 128 128   "$SRC_512" --out "$ICONSET/icon_128x128.png"    >/dev/null
sips -z 256 256   "$SRC_512" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
sips -z 256 256   "$SRC_512" --out "$ICONSET/icon_256x256.png"    >/dev/null
sips -z 512 512   "$SRC_512" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
cp "$SRC_512"                      "$ICONSET/icon_512x512.png"
cp "$SRC_512"                      "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o "$WORK/AppIcon.icns"

# 2. Assemble Skali.app bundle
APP="$WORK/dmg/Skali.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN_DIR/skali-desktop" "$APP/Contents/MacOS/skali-desktop"
cp "$BIN_DIR/skali" "$APP/Contents/MacOS/skali"
chmod +x "$APP/Contents/MacOS/skali-desktop" "$APP/Contents/MacOS/skali"
cp "$WORK/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
sed "s/@VERSION@/${VERSION}/g" "$ROOT_DIR/packaging/macos/Info.plist.in" > "$APP/Contents/Info.plist"

# Ad-hoc signature so Apple Silicon macOS allows local launch after Gatekeeper approval
codesign --force --deep --sign - "$APP" || true

# 3. Create drag-and-drop DMG with /Applications shortcut
ln -s /Applications "$WORK/dmg/Applications"
DMG_OUT="$OUT_DIR/Skali-v${VERSION}-macos-${ARCH_LABEL}.dmg"
rm -f "$DMG_OUT"
hdiutil create -volname "Skali ${VERSION}" -srcfolder "$WORK/dmg" -ov -format UDZO "$DMG_OUT"
echo "==> Built: $DMG_OUT"
