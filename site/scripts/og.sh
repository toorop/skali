#!/bin/sh
# Renders scripts/og.html to public/og.jpg (1200 x 630) with headless Chromium, then compresses with sharp.
# Run from site/.
set -e
for b in chromium google-chrome google-chrome-stable "/c/Program Files/Google/Chrome/Application/chrome.exe" \
         "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"; do
  if command -v "$b" >/dev/null 2>&1 || [ -x "$b" ]; then browser=$b; break; fi
done
[ -n "$browser" ] || { echo "No Chromium, Chrome or Edge found" >&2; exit 1; }
dir=$(pwd)
"$browser" --headless=new --disable-gpu --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1200,630 --screenshot="$dir/og-tmp.png" "file://$dir/scripts/og.html" 2>/dev/null
node -e "import('sharp').then(({default:s})=>s('og-tmp.png').jpeg({quality:88,mozjpeg:true}).toFile('public/og.jpg')).then(()=>import('node:fs').then(fs=>fs.unlinkSync('og-tmp.png')))"
echo "Generated public/og.jpg"
