use anyhow::{Context, Result};
use directories::UserDirs;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::ffmpeg::DownloadProgress;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const GITHUB_REPO: &str = "toorop/skali";
pub const GITHUB_RELEASES_API: &str = "https://api.github.com/repos/toorop/skali/releases/latest";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/toorop/skali/releases/latest";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppUpdateKind {
    WindowsInstaller,
    MacosDmg,
    LinuxAppImage,
    LinuxDeb,
    LinuxTarball,
    /// Arch Linux / Omarchy install managed by pacman (`skali-bin` package): the release
    /// `PKGBUILD` is downloaded into its own folder so the user can run `makepkg -si`.
    ArchPkgbuild,
}

/// Name of the Arch Linux package built from `packaging/linux/PKGBUILD.in`.
pub const ARCH_PACKAGE_NAME: &str = "skali-bin";
/// pacman's local database: one `<pkgname>-<pkgver>-<pkgrel>` folder per installed package.
const PACMAN_LOCAL_DB: &str = "/var/lib/pacman/local";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppReleaseAsset {
    pub name: String,
    pub download_url: String,
    pub kind: AppUpdateKind,
}

#[derive(Debug, Clone)]
pub struct AppUpdateResult {
    pub file_path: PathBuf,
    pub kind: AppUpdateKind,
    pub sha256_verified: bool,
    pub replaced_in_place: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LatestReleaseInfo {
    pub version: String,
    pub tag: String,
    pub html_url: String,
    pub body: String,
    pub web_bundle_url: Option<String>,
    pub web_bundle_name: Option<String>,
    pub checksums_url: Option<String>,
    pub app_asset: Option<AppReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

/// Extracts the release tag (e.g. `v0.9.7` or `2026.12.01`) from a GitHub
/// `/releases/latest` HTTP redirect `Location` URL.
pub fn extract_tag_from_redirect_location(location: &str) -> Option<String> {
    let trimmed = location.trim().trim_end_matches('/');
    let (_, tag) = trimmed.rsplit_once("/releases/tag/")?;
    let clean = tag.split(['?', '#']).next()?.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

/// Resolves the latest GitHub release tag for `repo` (e.g. `"toorop/skali"`) via the public
/// web redirect `https://github.com/{repo}/releases/latest` (zero REST API rate limit).
pub async fn resolve_github_latest_tag(repo: &str) -> Result<String> {
    let no_redirect = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("Skali/{APP_VERSION}"))
        .build()?;

    let url = format!("https://github.com/{repo}/releases/latest");
    let resp = no_redirect
        .head(&url)
        .send()
        .await
        .with_context(|| format!("Failed to reach {url}"))?;

    if let Some(loc) = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        && let Some(tag) = extract_tag_from_redirect_location(loc)
    {
        return Ok(tag);
    }

    anyhow::bail!(
        "GitHub redirect did not return a release tag (HTTP {})",
        resp.status()
    )
}

/// Lists all asset filenames present in a `SHA256SUMS.txt` manifest.
pub fn parse_sha256sums_asset_names(contents: &str) -> Vec<String> {
    let mut names = Vec::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let clean_name = raw_name.trim_start_matches('*').trim_start_matches("./");
        if !clean_name.is_empty() {
            names.push(clean_name.to_string());
        }
    }
    names
}

/// Fetches the latest published GitHub release for Skali (read-only, no tracking).
///
/// Uses the rate-limit-free `github.com/.../releases/latest` redirect + `SHA256SUMS.txt`
/// manifest first so VPN / shared-IP / CGNAT users never hit the 60 req/h `api.github.com`
/// ceiling, falling back to `api.github.com` only if redirect resolution fails.
pub async fn fetch_latest_release() -> Result<LatestReleaseInfo> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("Skali/{APP_VERSION}"))
        .build()?;

    if let Ok(info) = fetch_latest_release_via_redirect(&http).await {
        return Ok(info);
    }

    fetch_latest_release_via_api(&http).await
}

async fn fetch_latest_release_via_redirect(http: &reqwest::Client) -> Result<LatestReleaseInfo> {
    let tag = resolve_github_latest_tag(GITHUB_REPO).await?;
    let version = tag.trim_start_matches(['v', 'V']).to_string();
    let html_url = format!("https://github.com/{GITHUB_REPO}/releases/tag/{tag}");
    let base_dl = format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}");
    let checksums_url = format!("{base_dl}/SHA256SUMS.txt");

    let mut asset_names: Vec<String> = Vec::new();
    let mut has_checksums = false;
    if let Ok(resp) = http.get(&checksums_url).send().await
        && resp.status().is_success()
        && let Ok(text) = resp.text().await
    {
        asset_names = parse_sha256sums_asset_names(&text);
        has_checksums = !asset_names.is_empty();
    }

    // Deterministic fallback asset list if SHA256SUMS.txt wasn't reachable yet
    if asset_names.is_empty() {
        asset_names = vec![
            format!("skali-web-{tag}.zip"),
            format!("Skali-Setup-{tag}-x86_64.exe"),
            format!("Skali-{tag}-macos-arm64.dmg"),
            format!("Skali-{tag}-macos-x86_64.dmg"),
            format!("Skali-{tag}-x86_64.AppImage"),
            format!("skali_{version}_amd64.deb"),
            format!("skali-{tag}-linux-x86_64.tar.gz"),
            "PKGBUILD".to_string(),
        ];
    }

    let asset_pairs: Vec<(String, String)> = asset_names
        .into_iter()
        .map(|name| {
            let url = format!("{base_dl}/{name}");
            (name, url)
        })
        .collect();

    let web_asset = asset_pairs
        .iter()
        .find(|(name, _)| name.starts_with("skali-web-") && name.ends_with(".zip"));
    let app_asset = detect_platform_asset(&asset_pairs);

    Ok(LatestReleaseInfo {
        version,
        tag,
        html_url,
        body: String::new(),
        web_bundle_url: web_asset.map(|(_, u)| u.clone()),
        web_bundle_name: web_asset.map(|(n, _)| n.clone()),
        checksums_url: has_checksums.then_some(checksums_url),
        app_asset,
    })
}

async fn fetch_latest_release_via_api(http: &reqwest::Client) -> Result<LatestReleaseInfo> {
    let resp = http
        .get(GITHUB_RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("Failed to reach GitHub Releases")?;

    if !resp.status().is_success() {
        let status = resp.status();
        anyhow::bail!("GitHub Releases returned HTTP {status}");
    }

    let gh: GhRelease = resp.json().await.context("Invalid GitHub release JSON")?;
    let version = gh.tag_name.trim_start_matches(['v', 'V']).to_string();

    let web_asset = gh
        .assets
        .iter()
        .find(|a| a.name.starts_with("skali-web-") && a.name.ends_with(".zip"));
    let checksums_asset = gh
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"));
    let asset_pairs: Vec<(String, String)> = gh
        .assets
        .iter()
        .map(|a| (a.name.clone(), a.browser_download_url.clone()))
        .collect();
    let app_asset = detect_platform_asset(&asset_pairs);

    Ok(LatestReleaseInfo {
        version,
        tag: gh.tag_name,
        html_url: gh.html_url,
        body: gh.body.unwrap_or_default(),
        web_bundle_url: web_asset.map(|a| a.browser_download_url.clone()),
        web_bundle_name: web_asset.map(|a| a.name.clone()),
        checksums_url: checksums_asset.map(|a| a.browser_download_url.clone()),
        app_asset,
    })
}

fn detect_platform_asset(assets: &[(String, String)]) -> Option<AppReleaseAsset> {
    let is_appimage = std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty());
    let runs_from_usr_bin = std::env::current_exe()
        .ok()
        .is_some_and(|p| p.starts_with("/usr/bin"));
    let is_pacman_install = cfg!(target_os = "linux")
        && runs_from_usr_bin
        && pacman_has_skali_bin(Path::new(PACMAN_LOCAL_DB));
    let is_deb_install =
        cfg!(target_os = "linux") && runs_from_usr_bin && Path::new("/usr/bin/dpkg").exists();
    select_platform_asset(
        assets,
        std::env::consts::OS,
        std::env::consts::ARCH,
        is_appimage,
        is_pacman_install,
        is_deb_install,
    )
}

/// Returns `true` when pacman's local database lists the `skali-bin` package, i.e. Skali was
/// installed on Arch / Omarchy from the `PKGBUILD` (manually with `makepkg -si`, or via the AUR).
fn pacman_has_skali_bin(db_dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(db_dir) else {
        return false;
    };
    entries
        .filter_map(|e| e.ok())
        .any(|e| e.file_name().to_str().is_some_and(is_skali_bin_db_entry))
}

/// Matches a pacman local-db folder name `skali-bin-<pkgver>-<pkgrel>` (pkgver may carry an
/// `<epoch>:` prefix). Rejects other packages sharing the prefix, such as `skali-bin-debug-…`.
pub fn is_skali_bin_db_entry(name: &str) -> bool {
    name.strip_prefix(ARCH_PACKAGE_NAME)
        .and_then(|rest| rest.strip_prefix('-'))
        .and_then(|rest| rest.chars().next())
        .is_some_and(|c| c.is_ascii_digit())
}

/// Selects the matching desktop installer/package asset for a given OS & CPU architecture.
pub fn select_platform_asset(
    assets: &[(String, String)],
    os: &str,
    arch: &str,
    is_appimage: bool,
    is_pacman_install: bool,
    is_deb_install: bool,
) -> Option<AppReleaseAsset> {
    let pick = |pred: fn(&str) -> bool, kind: AppUpdateKind| {
        assets
            .iter()
            .find(|(name, _)| pred(name))
            .map(|(name, url)| AppReleaseAsset {
                name: name.clone(),
                download_url: url.clone(),
                kind,
            })
    };

    match (os, arch) {
        ("windows", "x86_64") => pick(
            |n| n.starts_with("Skali-Setup-") && n.ends_with("-x86_64.exe"),
            AppUpdateKind::WindowsInstaller,
        ),
        ("macos", "aarch64") => pick(
            |n| n.starts_with("Skali-") && n.ends_with("-macos-arm64.dmg"),
            AppUpdateKind::MacosDmg,
        ),
        ("macos", "x86_64") => pick(
            |n| n.starts_with("Skali-") && n.ends_with("-macos-x86_64.dmg"),
            AppUpdateKind::MacosDmg,
        ),
        ("linux", "x86_64") => {
            if is_appimage {
                pick(
                    |n| n.ends_with("-x86_64.AppImage"),
                    AppUpdateKind::LinuxAppImage,
                )
            } else if is_pacman_install {
                // Checked before `.deb`: `dpkg` can be installed on Arch too. Falls back to the
                // tarball only if a release ever ships without a `PKGBUILD` asset.
                pick(|n| n == "PKGBUILD", AppUpdateKind::ArchPkgbuild).or_else(|| {
                    pick(
                        |n| n.ends_with("-linux-x86_64.tar.gz"),
                        AppUpdateKind::LinuxTarball,
                    )
                })
            } else if is_deb_install {
                pick(|n| n.ends_with("_amd64.deb"), AppUpdateKind::LinuxDeb)
            } else {
                pick(
                    |n| n.ends_with("-linux-x86_64.tar.gz"),
                    AppUpdateKind::LinuxTarball,
                )
            }
        }
        _ => None,
    }
}

/// Parses a standard `sha256sum` manifest (`<hex>  <filename>`) and returns the lowercase hex
/// digest for `asset_name`, if present.
pub fn parse_sha256sums(contents: &str, asset_name: &str) -> Option<String> {
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let clean_name = raw_name.trim_start_matches('*').trim_start_matches("./");
        if clean_name == asset_name {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

/// Downloads the platform-matched desktop update asset, verifies its SHA-256 against
/// `SHA256SUMS.txt` when available, and atomically finalizes it on disk.
pub async fn download_app_update<F>(
    release: &LatestReleaseInfo,
    mut on_progress: F,
) -> Result<AppUpdateResult>
where
    F: FnMut(DownloadProgress),
{
    let asset = release
        .app_asset
        .as_ref()
        .context("No downloadable update package found for this OS/architecture")?;

    let (target_path, part_path, replaced_in_place) = if asset.kind == AppUpdateKind::LinuxAppImage
        && let Some(appimage_env) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())
    {
        let target = PathBuf::from(appimage_env);
        let parent = target
            .parent()
            .context("Invalid APPIMAGE path (missing parent directory)")?;
        let part = parent.join(format!("{}.skali-update.part", asset.name));
        (target, part, true)
    } else {
        let mut dl_dir = UserDirs::new()
            .and_then(|u| u.download_dir().map(Path::to_path_buf))
            .unwrap_or_else(|| std::env::temp_dir().join("skali-updates"));
        if asset.kind == AppUpdateKind::ArchPkgbuild {
            // makepkg builds in the PKGBUILD's folder: give each version its own folder
            // (e.g. ~/Downloads/skali-bin-0.9.11/PKGBUILD) instead of a bare ~/Downloads/PKGBUILD.
            dl_dir = dl_dir.join(arch_pkgbuild_dir_name(&release.version));
        }
        fs::create_dir_all(&dl_dir)?;
        let target = dl_dir.join(&asset.name);
        let part = dl_dir.join(format!("{}.part", asset.name));
        (target, part, false)
    };

    on_progress(DownloadProgress {
        downloaded_bytes: 0,
        total_bytes: None,
        stage: format!("Downloading {}", asset.name),
    });

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .user_agent(format!("Skali/{APP_VERSION}"))
        .build()?;

    let resp = http
        .get(&asset.download_url)
        .send()
        .await
        .with_context(|| format!("Failed starting download for {}", asset.name))?
        .error_for_status()?;

    let total = resp.content_length();
    let mut file = fs::File::create(&part_path)?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = match chunk {
            Ok(b) => b,
            Err(err) => {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err(err.into());
            }
        };
        if let Err(err) = file.write_all(&bytes) {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return Err(err.into());
        }
        hasher.update(&bytes);
        downloaded += bytes.len() as u64;
        on_progress(DownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            stage: format!("Downloading {}", asset.name),
        });
    }
    file.flush()?;
    drop(file);

    let actual_hex: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let sha256_verified = if let Some(sums_url) = &release.checksums_url {
        on_progress(DownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            stage: "Verifying SHA-256".to_string(),
        });
        let sums_txt = http
            .get(sums_url)
            .send()
            .await
            .context("Failed fetching SHA256SUMS.txt")?
            .error_for_status()?
            .text()
            .await?;
        let Some(expected_hex) = parse_sha256sums(&sums_txt, &asset.name) else {
            let _ = fs::remove_file(&part_path);
            anyhow::bail!("{} was not listed in SHA256SUMS.txt", asset.name);
        };
        if actual_hex != expected_hex {
            let _ = fs::remove_file(&part_path);
            anyhow::bail!(
                "SHA-256 verification failed for {} (expected {}, got {})",
                asset.name,
                expected_hex,
                actual_hex
            );
        }
        true
    } else {
        false
    };

    #[cfg(unix)]
    if replaced_in_place {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&part_path)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&part_path, perms)?;
    }

    if !replaced_in_place && target_path.exists() {
        let _ = fs::remove_file(&target_path);
    }
    fs::rename(&part_path, &target_path).with_context(|| {
        format!(
            "Failed moving downloaded update into {}",
            target_path.display()
        )
    })?;

    Ok(AppUpdateResult {
        file_path: target_path,
        kind: asset.kind,
        sha256_verified,
        replaced_in_place,
    })
}

/// Folder name the release `PKGBUILD` is downloaded into, e.g. `skali-bin-0.9.11`.
pub fn arch_pkgbuild_dir_name(version: &str) -> String {
    format!("{ARCH_PACKAGE_NAME}-{version}")
}

/// Returns `true` if `latest` is strictly newer than `current` (major.minor.patch).
pub fn is_version_newer(latest: &str, current: &str) -> bool {
    let parse = |raw: &str| -> (u64, u64, u64) {
        let clean = raw
            .trim()
            .trim_start_matches(['v', 'V'])
            .split('-')
            .next()
            .unwrap_or("");
        let mut parts = clean.split('.');
        let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        (major, minor, patch)
    };
    parse(latest) > parse(current)
}

/// Redacts any sensitive tokens/keys before displaying or copying diagnostic logs.
pub fn sanitize_diagnostics(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let mut clean = line.to_string();
        for prefix in [
            "Bearer ",
            "bearer ",
            "skl_",
            "cfwau_",
            "eyJ",
            "\"jwt\": \"",
            "token=",
            "api_key=",
            "secret=",
            "PLAYBACK_HMAC_SECRET=",
        ] {
            let mut cursor = 0;
            while let Some(rel_idx) = clean[cursor..].find(prefix) {
                let start = cursor + rel_idx + prefix.len();
                let end = clean[start..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '&' | '"' | '\'' | ',' | ')' | ']' | '}')
                    })
                    .map(|off| start + off)
                    .unwrap_or(clean.len());
                if end > start {
                    clean.replace_range(start..end, "[REDACTED]");
                    cursor = start + "[REDACTED]".len();
                } else {
                    cursor = start;
                }
                if cursor >= clean.len() {
                    break;
                }
            }
        }
        out.push_str(&clean);
        out.push('\n');
    }
    out
}

#[derive(Debug, Clone)]
pub struct DiagnosticReportInput {
    pub app_version: String,
    pub web_version: Option<String>,
    pub ffmpeg_info: String,
    pub hw_encoders: String,
    pub context_summary: String,
    pub recent_logs: String,
}

/// Builds a human-readable, secret-redacted diagnostic report suitable for pasting or GitHub issues.
pub fn format_diagnostic_report(input: &DiagnosticReportInput) -> String {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let clean_logs = sanitize_diagnostics(&input.recent_logs);
    let clean_context = sanitize_diagnostics(&input.context_summary);

    let mut trimmed_logs: Vec<&str> = clean_logs.lines().collect();
    if trimmed_logs.len() > 45 {
        trimmed_logs = trimmed_logs.split_off(trimmed_logs.len() - 45);
    }
    let logs_block = if trimmed_logs.is_empty() {
        "(no logs recorded yet)".to_string()
    } else {
        trimmed_logs.join("\n")
    };

    format!(
        "### Description\n\
         <!-- Describe what happened and what you expected -->\n\n\
         ### Environment (auto-collected, secrets redacted)\n\
         - **Skali app**: `{}`\n\
         - **Skali web instance**: `{}`\n\
         - **OS / Arch**: `{os} / {arch}`\n\
         - **FFmpeg**: `{}`\n\
         - **Hardware encoders**: `{}`\n\
         {}\n\
         ### Recent logs\n\
         ```text\n\
         {}\n\
         ```\n",
        input.app_version,
        input.web_version.as_deref().unwrap_or("n/a"),
        input.ffmpeg_info,
        input.hw_encoders,
        if clean_context.trim().is_empty() {
            String::new()
        } else {
            format!("- **Context**: {}\n", clean_context.trim())
        },
        logs_block
    )
}

/// Builds a pre-filled GitHub new-issue URL (kept under safe URL length limits).
pub fn build_github_bug_report_url(title_hint: &str, report_markdown: &str) -> String {
    let mut body = report_markdown.to_string();
    // Keep URL well below browser/server ~8 KB limit
    if body.len() > 3800 {
        body.truncate(3800);
        body.push_str("\n… (truncated; copy full report from Skali)\n```");
    }
    format!(
        "https://github.com/{GITHUB_REPO}/issues/new?labels=bug&title={}&body={}",
        percent_encode(title_hint),
        percent_encode(&body)
    )
}

pub fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions() {
        assert!(is_version_newer("1.0.1", "1.0.0"));
        assert!(is_version_newer("v1.2.0", "1.1.9"));
        assert!(is_version_newer("2.0.0", "1.9.9"));
        assert!(!is_version_newer("1.0.0", "1.0.0"));
        assert!(!is_version_newer("0.9.5", "1.0.0"));
        assert!(is_version_newer("1.0.0", "0.1.0"));
    }

    #[test]
    fn sanitizes_tokens_and_keys() {
        let raw = "Authorization: Bearer super_secret_cf_token\nkey=skl_abc123456789\nurl=https://a.b/?token=xyz999&x=1\n\"jwt\": \"cfwau_eyJhbGciOiJFZERTQSJ9.secretpayload\"";
        let clean = sanitize_diagnostics(raw);
        assert!(!clean.contains("super_secret_cf_token"));
        assert!(!clean.contains("abc123456789"));
        assert!(!clean.contains("xyz999"));
        assert!(!clean.contains("secretpayload"));
        assert!(clean.contains("[REDACTED]"));
    }

    #[test]
    fn selects_correct_platform_release_asset() {
        let assets = vec![
            (
                "Skali-Setup-v0.9.3-x86_64.exe".into(),
                "https://dl/win.exe".into(),
            ),
            (
                "Skali-v0.9.3-macos-arm64.dmg".into(),
                "https://dl/mac-arm.dmg".into(),
            ),
            (
                "Skali-v0.9.3-macos-x86_64.dmg".into(),
                "https://dl/mac-x64.dmg".into(),
            ),
            (
                "Skali-v0.9.3-x86_64.AppImage".into(),
                "https://dl/appimage".into(),
            ),
            ("skali_0.9.3_amd64.deb".into(), "https://dl/deb".into()),
            (
                "skali-v0.9.3-linux-x86_64.tar.gz".into(),
                "https://dl/tar.gz".into(),
            ),
            ("PKGBUILD".into(), "https://dl/PKGBUILD".into()),
        ];

        assert_eq!(
            select_platform_asset(&assets, "macos", "aarch64", false, false, false)
                .map(|a| (a.name, a.kind)),
            Some((
                "Skali-v0.9.3-macos-arm64.dmg".into(),
                AppUpdateKind::MacosDmg
            ))
        );
        assert_eq!(
            select_platform_asset(&assets, "macos", "x86_64", false, false, false)
                .map(|a| (a.name, a.kind)),
            Some((
                "Skali-v0.9.3-macos-x86_64.dmg".into(),
                AppUpdateKind::MacosDmg
            ))
        );
        assert_eq!(
            select_platform_asset(&assets, "windows", "x86_64", false, false, false)
                .map(|a| (a.name, a.kind)),
            Some((
                "Skali-Setup-v0.9.3-x86_64.exe".into(),
                AppUpdateKind::WindowsInstaller
            ))
        );
        assert_eq!(
            select_platform_asset(&assets, "linux", "x86_64", true, false, false)
                .map(|a| (a.name, a.kind)),
            Some((
                "Skali-v0.9.3-x86_64.AppImage".into(),
                AppUpdateKind::LinuxAppImage
            ))
        );
        assert_eq!(
            select_platform_asset(&assets, "linux", "x86_64", false, false, true)
                .map(|a| (a.name, a.kind)),
            Some(("skali_0.9.3_amd64.deb".into(), AppUpdateKind::LinuxDeb))
        );
        assert_eq!(
            select_platform_asset(&assets, "linux", "x86_64", false, false, false)
                .map(|a| (a.name, a.kind)),
            Some((
                "skali-v0.9.3-linux-x86_64.tar.gz".into(),
                AppUpdateKind::LinuxTarball
            ))
        );
    }

    #[test]
    fn selects_pkgbuild_for_pacman_installs() {
        let assets: Vec<(String, String)> = vec![
            (
                "Skali-v0.9.3-x86_64.AppImage".into(),
                "https://dl/appimage".into(),
            ),
            ("skali_0.9.3_amd64.deb".into(), "https://dl/deb".into()),
            (
                "skali-v0.9.3-linux-x86_64.tar.gz".into(),
                "https://dl/tar.gz".into(),
            ),
            ("PKGBUILD".into(), "https://dl/PKGBUILD".into()),
        ];
        let kind = |assets: &[(String, String)], appimage: bool, pacman: bool, deb: bool| {
            select_platform_asset(assets, "linux", "x86_64", appimage, pacman, deb)
                .map(|a| (a.name, a.kind))
        };

        // pacman install -> PKGBUILD, even when dpkg is also present on the Arch system.
        let pkgbuild = Some(("PKGBUILD".to_string(), AppUpdateKind::ArchPkgbuild));
        assert_eq!(kind(&assets, false, true, false), pkgbuild);
        assert_eq!(kind(&assets, false, true, true), pkgbuild);
        // A running AppImage keeps updating itself in place.
        assert_eq!(
            kind(&assets, true, true, false),
            Some((
                "Skali-v0.9.3-x86_64.AppImage".to_string(),
                AppUpdateKind::LinuxAppImage
            ))
        );
        // Release without a PKGBUILD asset -> tarball fallback.
        assert_eq!(
            kind(&assets[..3], false, true, false),
            Some((
                "skali-v0.9.3-linux-x86_64.tar.gz".to_string(),
                AppUpdateKind::LinuxTarball
            ))
        );
        // The PKGBUILD is never offered on Windows / macOS.
        assert!(select_platform_asset(&assets, "windows", "x86_64", false, true, false).is_none());
    }

    #[test]
    fn recognizes_skali_bin_pacman_db_entries() {
        assert!(is_skali_bin_db_entry("skali-bin-0.9.10-1"));
        assert!(is_skali_bin_db_entry("skali-bin-1:2.0.0-3"));
        assert!(!is_skali_bin_db_entry("skali-bin-debug-0.9.10-1"));
        assert!(!is_skali_bin_db_entry("skali-0.9.10-1"));
        assert!(!is_skali_bin_db_entry("skali-bin"));
        assert!(!is_skali_bin_db_entry("other-skali-bin-0.9.10-1"));
    }

    #[test]
    fn detects_skali_bin_in_pacman_local_db() {
        let db = std::env::temp_dir().join(format!("skali-pacman-db-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&db);
        fs::create_dir_all(db.join("gtk3-1:3.24.49-1")).unwrap();
        fs::create_dir_all(db.join("skali-bin-debug-0.9.10-1")).unwrap();
        assert!(!pacman_has_skali_bin(&db));
        fs::create_dir_all(db.join("skali-bin-0.9.10-1")).unwrap();
        assert!(pacman_has_skali_bin(&db));
        assert!(!pacman_has_skali_bin(&db.join("missing")));
        let _ = fs::remove_dir_all(&db);
    }

    #[test]
    fn names_pkgbuild_download_folder_per_version() {
        assert_eq!(arch_pkgbuild_dir_name("0.9.11"), "skali-bin-0.9.11");
    }

    #[test]
    fn parses_sha256sums_manifest() {
        let manifest = "\
            0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  Skali-v0.9.3-macos-arm64.dmg\n\
            ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789 *./Skali-Setup-v0.9.3-x86_64.exe\n";
        assert_eq!(
            parse_sha256sums(manifest, "Skali-v0.9.3-macos-arm64.dmg"),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".into())
        );
        assert_eq!(
            parse_sha256sums(manifest, "Skali-Setup-v0.9.3-x86_64.exe"),
            Some("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789".into())
        );
        assert_eq!(parse_sha256sums(manifest, "missing.dmg"), None);
        assert_eq!(
            parse_sha256sums_asset_names(manifest),
            vec![
                "Skali-v0.9.3-macos-arm64.dmg".to_string(),
                "Skali-Setup-v0.9.3-x86_64.exe".to_string(),
            ]
        );
    }

    #[test]
    fn extracts_tag_from_github_redirect_location() {
        assert_eq!(
            extract_tag_from_redirect_location(
                "https://github.com/toorop/skali/releases/tag/v0.9.7"
            ),
            Some("v0.9.7".into())
        );
        assert_eq!(
            extract_tag_from_redirect_location(
                "https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.01/"
            ),
            Some("2026.12.01".into())
        );
        assert_eq!(
            extract_tag_from_redirect_location("https://github.com/toorop/skali/releases"),
            None
        );
    }
}
