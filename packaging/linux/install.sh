#!/usr/bin/env bash
set -euo pipefail

# User-local Linux installer for Skali (no sudo required).
# Usage: ./install.sh [--uninstall]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
APP_DIR="$DATA_DIR/applications"
ICON_256="$DATA_DIR/icons/hicolor/256x256/apps"
ICON_SVG="$DATA_DIR/icons/hicolor/scalable/apps"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$BIN_DIR/skali-desktop" "$BIN_DIR/skali" \
        "$APP_DIR/skali.desktop" \
        "$ICON_256/skali.png" "$ICON_SVG/skali.svg"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" 2>/dev/null || true
  echo "Skali uninstalled."
  exit 0
fi

mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_256" "$ICON_SVG"
install -m 755 "$SCRIPT_DIR/skali-desktop" "$BIN_DIR/skali-desktop"
install -m 755 "$SCRIPT_DIR/skali" "$BIN_DIR/skali"
install -m 644 "$SCRIPT_DIR/skali.png" "$ICON_256/skali.png"
install -m 644 "$SCRIPT_DIR/skali.svg" "$ICON_SVG/skali.svg"
sed "s|^Exec=.*|Exec=$BIN_DIR/skali-desktop %F|" "$SCRIPT_DIR/skali.desktop" > "$APP_DIR/skali.desktop"
chmod 644 "$APP_DIR/skali.desktop"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$DATA_DIR/icons/hicolor" 2>/dev/null || true

echo "Skali installed to $BIN_DIR!"
echo "Launch 'Skali' from your application launcher, or run: skali-desktop"
