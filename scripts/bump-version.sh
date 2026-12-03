#!/usr/bin/env bash
set -euo pipefail

# Keeps apps/web/package.json, apps/web/src/worker/version.ts, apps/desktop/Cargo.toml,
# and site/src/lib/downloads.ts in sync.
# Usage: ./scripts/bump-version.sh 1.0.0

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NEW_VER="${1:?Usage: bump-version.sh <major.minor.patch>}"
NEW_VER="${NEW_VER#v}"

if [[ ! "$NEW_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid semver: $NEW_VER" >&2
  exit 1
fi

python3 - "$ROOT_DIR" "$NEW_VER" <<'PY'
import json, pathlib, re, sys

root = pathlib.Path(sys.argv[1])
ver = sys.argv[2]

# 1. apps/web/package.json
pkg_path = root / "apps/web/package.json"
pkg = json.loads(pkg_path.read_text())
pkg["version"] = ver
pkg_path.write_text(json.dumps(pkg, indent=2) + "\n")

# 2. apps/web/src/worker/version.ts
ver_ts = root / "apps/web/src/worker/version.ts"
ver_ts.write_text(
    "// Single source of truth for the deployed Skali Web Worker version.\n"
    "// Kept in sync with apps/web/package.json and apps/desktop/Cargo.toml on each release.\n"
    f"export const SKALI_VERSION = '{ver}';\n"
)

# 3. apps/desktop/Cargo.toml ([workspace.package] version)
cargo_path = root / "apps/desktop/Cargo.toml"
cargo_txt = cargo_path.read_text()
cargo_txt, count = re.subn(
    r'(\[workspace\.package\]\s*\nversion\s*=\s*")[^"]+(")',
    rf'\g<1>{ver}\g<2>',
    cargo_txt,
    count=1,
)
assert count == 1, "Could not locate [workspace.package] version in apps/desktop/Cargo.toml"
cargo_path.write_text(cargo_txt)

# 4. site/src/lib/downloads.ts (SKALI_VERSION)
site_dl_path = root / "site/src/lib/downloads.ts"
if site_dl_path.exists():
    dl_txt = site_dl_path.read_text()
    dl_txt, dl_count = re.subn(
        r"(export const SKALI_VERSION = ')[^']+(';)",
        rf"\g<1>{ver}\g<2>",
        dl_txt,
        count=1,
    )
    assert dl_count == 1, "Could not locate SKALI_VERSION in site/src/lib/downloads.ts"
    site_dl_path.write_text(dl_txt)

print(f"Updated all Skali version files to {ver}")
PY
