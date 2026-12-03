---
title: Download & install
description: Install the native Skali app on Windows, macOS (including Sequoia Gatekeeper steps), or Linux, and set up FFmpeg in one click.
---

The **Skali** app is a single native Rust binary (GUI + CLI), with no Electron, no Docker, and no Node.js. Download the latest build from the [GitHub Releases page](https://github.com/toorop/skali/releases/latest) or directly from the [home page](/#download).

Every release ships with a `SHA256SUMS.txt` manifest so you can verify file integrity.

## Windows (10 / 11, 64-bit)

- **Recommended: Installer (`.exe`)**: run `Skali-Setup-vX.Y.Z-x86_64.exe`. It installs cleanly into `%LOCALAPPDATA%\Skali` without requiring administrator rights, adds a Start Menu entry (optional Desktop shortcut), and includes an uninstaller.
- **Portable (`.zip`)**: extract `skali-vX.Y.Z-windows-x86_64.zip` anywhere and launch `Skali.exe`. The CLI is included as `skali-cli.exe`.

> **Windows SmartScreen note**: because Skali is an independent MIT-licensed project not yet signed with a paid commercial certificate, Windows SmartScreen may show *"Windows protected your PC"* on the first launch. Click **More info → Run anyway** (after optionally checking the SHA-256 hash against `SHA256SUMS.txt`).

## macOS (Apple Silicon & Intel)

1. Download the `.dmg` matching your Mac:
   - **Apple Silicon (M1 / M2 / M3 / M4)**: `Skali-vX.Y.Z-macos-arm64.dmg`
   - **Intel**: `Skali-vX.Y.Z-macos-x86_64.dmg`
2. Open the `.dmg` and drag **Skali.app** into `/Applications`.

<span id="macos-gatekeeper"></span>

### macOS Gatekeeper (Sequoia & Sonoma)

Skali v1.0 is not yet Apple-notarized. When you open `Skali.app` the first time, macOS will block it because it comes from an unidentified developer. You have two clean ways to allow it:

**Option A: System Settings (no Terminal)**
1. Try opening **Skali** from `/Applications`, then dismiss the warning.
2. Open **System Settings → Privacy & Security**, scroll down to the Security section, and click **Open Anyway** next to Skali.
3. Confirm once with your password or Touch ID.

**Option B: Terminal (one command)**
```bash
xattr -dr com.apple.quarantine /Applications/Skali.app
```
After removing the quarantine attribute, Skali opens normally.

## Linux (x86_64)

Choose whichever format fits your distribution:

- **AppImage (universal)**:
  ```bash
  chmod +x Skali-v*-x86_64.AppImage
  ./Skali-v*-x86_64.AppImage
  ```
- **Debian / Ubuntu / Linux Mint (`.deb`)**:
  ```bash
  sudo apt install ./skali_*_amd64.deb
  ```
- **Tarball (`.tar.gz`)**: extract and run the bundled `./install.sh` script (installs user-wide into `~/.local/bin` with desktop entry and icons).

### Arch Linux / Omarchy (`PKGBUILD`)

The downloaded `PKGBUILD` file has no extension — it is the standard Arch Linux build recipe (it fetches the verified release archive, builds the native package, and installs it via `pacman`). Move it into an empty directory and run `makepkg -si`:

```bash
mkdir -p /tmp/skali-pkg && mv ~/Downloads/PKGBUILD /tmp/skali-pkg/
cd /tmp/skali-pkg && makepkg -si
```

## FFmpeg &amp; yt-dlp setup (1 click)

Skali relies on two standard open-source tools locally on your computer:

- **FFmpeg &amp; FFprobe** (required for encoding and metadata extraction): if FFmpeg is already on your `PATH`, Skali detects it automatically. Otherwise, click **Download FFmpeg** inside Skali to install an official static build in one click.
- **yt-dlp** (optional, only needed if you use [YouTube import](/docs/youtube-import/)): Skali detects `yt-dlp` automatically if it is already installed on your system, or lets you download the official standalone binary in one click right inside the app.

Next step: [Deploy your video platform to Cloudflare in 1 click](/docs/one-click-deploy/).
