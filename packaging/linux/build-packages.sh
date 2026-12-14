#!/usr/bin/env bash
set -euo pipefail

# Builds Linux release artifacts from compiled Rust release binaries:
#   - skali-v<VER>-linux-x86_64.tar.gz
#   - skali_<VER>_amd64.deb
#   - Skali-v<VER>-x86_64.AppImage (if appimagetool is available)
#   - PKGBUILD (Arch / Omarchy / AUR skali-bin)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="${1:?Usage: build-packages.sh <version> [bin_dir] [out_dir]}"
VERSION="${VERSION#v}"
BIN_DIR="${2:-$ROOT_DIR/apps/desktop/target/release}"
OUT_DIR="${3:-$ROOT_DIR/dist-release}"

mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Generic tarball (.tar.gz) with install.sh
TAR_NAME="skali-v${VERSION}-linux-x86_64"
TAR_STAGE="$WORK/$TAR_NAME"
mkdir -p "$TAR_STAGE"
cp "$BIN_DIR/skali-desktop" "$TAR_STAGE/skali-desktop"
cp "$BIN_DIR/skali" "$TAR_STAGE/skali"
cp "$ROOT_DIR/packaging/linux/skali.desktop" "$TAR_STAGE/skali.desktop"
cp "$ROOT_DIR/packaging/linux/install.sh" "$TAR_STAGE/install.sh"
chmod +x "$TAR_STAGE/install.sh"
cp "$ROOT_DIR/assets/logo/skali-icon-256.png" "$TAR_STAGE/skali.png"
cp "$ROOT_DIR/assets/logo/skali-icon.svg" "$TAR_STAGE/skali.svg"
cp "$ROOT_DIR/LICENSE" "$TAR_STAGE/LICENSE"

TAR_OUT="$OUT_DIR/${TAR_NAME}.tar.gz"
tar -C "$WORK" -czf "$TAR_OUT" "$TAR_NAME"
TAR_SHA256="$(sha256sum "$TAR_OUT" | awk '{print $1}')"
echo "==> Built: $TAR_OUT"

# 2. Arch Linux / Omarchy PKGBUILD
sed -e "s/@VERSION@/${VERSION}/g" -e "s/@TAR_SHA256@/${TAR_SHA256}/g" \
  "$ROOT_DIR/packaging/linux/PKGBUILD.in" > "$OUT_DIR/PKGBUILD"
echo "==> Built: $OUT_DIR/PKGBUILD"

# 3. Debian / Ubuntu .deb package (via dpkg-deb)
if command -v dpkg-deb >/dev/null 2>&1; then
  DEB_STAGE="$WORK/deb"
  mkdir -p \
    "$DEB_STAGE/DEBIAN" \
    "$DEB_STAGE/usr/bin" \
    "$DEB_STAGE/usr/share/applications" \
    "$DEB_STAGE/usr/share/metainfo" \
    "$DEB_STAGE/usr/share/icons/hicolor/256x256/apps" \
    "$DEB_STAGE/usr/share/icons/hicolor/scalable/apps" \
    "$DEB_STAGE/usr/share/doc/skali"

  install -m 755 "$BIN_DIR/skali-desktop" "$DEB_STAGE/usr/bin/skali-desktop"
  install -m 755 "$BIN_DIR/skali" "$DEB_STAGE/usr/bin/skali"
  install -m 644 "$ROOT_DIR/packaging/linux/skali.desktop" "$DEB_STAGE/usr/share/applications/skali.desktop"
  install -m 644 "$ROOT_DIR/packaging/linux/com.dppst.skali.appdata.xml" "$DEB_STAGE/usr/share/metainfo/com.dppst.skali.appdata.xml"
  install -m 644 "$ROOT_DIR/assets/logo/skali-icon-256.png" "$DEB_STAGE/usr/share/icons/hicolor/256x256/apps/skali.png"
  install -m 644 "$ROOT_DIR/assets/logo/skali-icon.svg" "$DEB_STAGE/usr/share/icons/hicolor/scalable/apps/skali.svg"
  install -m 644 "$ROOT_DIR/LICENSE" "$DEB_STAGE/usr/share/doc/skali/copyright"

  INSTALLED_KB="$(du -sk "$DEB_STAGE/usr" | awk '{print $1}')"
  cat > "$DEB_STAGE/DEBIAN/control" <<EOF
Package: skali
Version: ${VERSION}
Section: video
Priority: optional
Architecture: amd64
Installed-Size: ${INSTALLED_KB}
Depends: libc6, libgtk-3-0 | libgtk-3-0t64, libxkbcommon0, libwayland-client0 | libx11-6
Recommends: ffmpeg
Suggests: yt-dlp, wl-clipboard
Maintainer: Skali Maintainers <https://github.com/toorop/skali>
Homepage: https://skali.dppst.com
Description: Sovereign self-hosted video publisher for Cloudflare
 Skali encodes videos locally into adaptive HLS (4K/2K/1080p/720p),
 uploads directly to your private Cloudflare R2 bucket, and manages
 your Cloudflare Workers video site deployment and updates.
EOF

  DEB_OUT="$OUT_DIR/skali_${VERSION}_amd64.deb"
  dpkg-deb --build --root-owner-group "$DEB_STAGE" "$DEB_OUT"
  echo "==> Built: $DEB_OUT"
else
  echo "WARNING: dpkg-deb not found, skipping .deb build"
fi

# 4. Universal Linux AppImage (via appimagetool)
if command -v appimagetool >/dev/null 2>&1; then
  APPDIR="$WORK/Skali.AppDir"
  mkdir -p \
    "$APPDIR/usr/bin" \
    "$APPDIR/usr/share/applications" \
    "$APPDIR/usr/share/metainfo" \
    "$APPDIR/usr/share/icons/hicolor/256x256/apps"

  install -m 755 "$BIN_DIR/skali-desktop" "$APPDIR/usr/bin/skali-desktop"
  install -m 755 "$BIN_DIR/skali" "$APPDIR/usr/bin/skali"
  install -m 644 "$ROOT_DIR/packaging/linux/skali.desktop" "$APPDIR/skali.desktop"
  install -m 644 "$ROOT_DIR/packaging/linux/skali.desktop" "$APPDIR/usr/share/applications/skali.desktop"
  install -m 644 "$ROOT_DIR/packaging/linux/com.dppst.skali.appdata.xml" "$APPDIR/usr/share/metainfo/com.dppst.skali.appdata.xml"
  install -m 644 "$ROOT_DIR/assets/logo/skali-icon-256.png" "$APPDIR/skali.png"
  install -m 644 "$ROOT_DIR/assets/logo/skali-icon-256.png" "$APPDIR/.DirIcon"
  install -m 644 "$ROOT_DIR/assets/logo/skali-icon-256.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/skali.png"

  cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "$0")")"
export PATH="$HERE/usr/bin:$PATH"
exec "$HERE/usr/bin/skali-desktop" "$@"
EOF
  chmod +x "$APPDIR/AppRun"

  APPIMAGE_OUT="$OUT_DIR/Skali-v${VERSION}-x86_64.AppImage"
  ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 appimagetool "$APPDIR" "$APPIMAGE_OUT"
  echo "==> Built: $APPIMAGE_OUT"
else
  echo "INFO: appimagetool not found, skipping AppImage build"
fi
