#!/usr/bin/env bash
set -euo pipefail

# Builds a self-contained `skali-web-v<VERSION>.zip` bundle ready for
# direct Cloudflare Workers API deployment/updates from the Skali app.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${1:-}"
OUT_DIR="${2:-$ROOT_DIR/dist-release}"

if [[ -z "$VERSION" ]]; then
  VERSION="$(node -p "require('$ROOT_DIR/apps/web/package.json').version")"
fi
VERSION="${VERSION#v}"

echo "==> Building Skali Web v${VERSION}..."
npm --prefix "$ROOT_DIR/apps/web" run build

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

mkdir -p "$STAGE_DIR/worker" "$STAGE_DIR/assets" "$STAGE_DIR/migrations"
cp "$ROOT_DIR/apps/web/dist/skali/index.js" "$STAGE_DIR/worker/index.js"
cp -R "$ROOT_DIR/apps/web/dist/client/." "$STAGE_DIR/assets/"
rm -f "$STAGE_DIR/assets/.assetsignore"
cp "$ROOT_DIR/apps/web/migrations/"*.sql "$STAGE_DIR/migrations/"

cat > "$STAGE_DIR/manifest.json" <<EOF
{
  "version": "${VERSION}",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": ["nodejs_compat"],
  "run_worker_first": [
    "/",
    "/collections",
    "/c/*",
    "/og-site.jpg",
    "/og-collection/*",
    "/manifest.webmanifest",
    "/api/*",
    "/media/*",
    "/v/*",
    "/embed/*",
    "/s/*"
  ]
}
EOF

mkdir -p "$OUT_DIR"
OUT_ZIP="$OUT_DIR/skali-web-v${VERSION}.zip"
rm -f "$OUT_ZIP"

python3 - "$STAGE_DIR" "$OUT_ZIP" <<'PY'
import os, sys, zipfile
stage, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, _, files in os.walk(stage):
        for fname in sorted(files):
            full = os.path.join(root, fname)
            rel = os.path.relpath(full, stage).replace(os.sep, '/')
            zf.write(full, rel)
PY

echo "==> Built: $OUT_ZIP ($(du -h "$OUT_ZIP" | cut -f1))"
