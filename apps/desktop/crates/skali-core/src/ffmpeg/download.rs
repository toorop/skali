use anyhow::{Context, Result};
use futures::StreamExt;
#[cfg(not(target_os = "macos"))]
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(not(target_os = "macos"))]
use super::locate::read_managed_ffmpeg_meta;
use super::locate::{
    FfmpegBins, FfmpegSource, ManagedFfmpegMeta, binary_name, managed_ffmpeg_dir, verify_pair,
    write_managed_ffmpeg_meta,
};
use crate::updates::APP_VERSION;

#[derive(Debug, Clone)]
pub struct DownloadProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub stage: String,
}

#[derive(Debug, Clone)]
pub struct FfmpegUpdateInfo {
    pub latest_label: String,
    pub update_available: bool,
}

struct DownloadSpec {
    url: &'static str,
    kind: &'static str,
    label: &'static str,
}

fn official_download_specs() -> Result<&'static [DownloadSpec]> {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        const SPECS: &[DownloadSpec] = &[DownloadSpec {
            url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz",
            kind: "tar.xz",
            label: "FFmpeg",
        }];
        Ok(SPECS)
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        const SPECS: &[DownloadSpec] = &[DownloadSpec {
            url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz",
            kind: "tar.xz",
            label: "FFmpeg",
        }];
        Ok(SPECS)
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        const SPECS: &[DownloadSpec] = &[DownloadSpec {
            url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            kind: "zip",
            label: "FFmpeg",
        }];
        Ok(SPECS)
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        const SPECS: &[DownloadSpec] = &[
            DownloadSpec {
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip",
                kind: "zip",
                label: "FFmpeg",
            },
            DownloadSpec {
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffprobe.zip",
                kind: "zip",
                label: "FFprobe",
            },
        ];
        Ok(SPECS)
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        const SPECS: &[DownloadSpec] = &[
            DownloadSpec {
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip",
                kind: "zip",
                label: "FFmpeg",
            },
            DownloadSpec {
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffprobe.zip",
                kind: "zip",
                label: "FFprobe",
            },
        ];
        Ok(SPECS)
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
    )))]
    {
        anyhow::bail!("No prebuilt official FFmpeg archive configured for this platform/arch")
    }
}

/// Downloads official FFmpeg + FFprobe builds into Skali's local application data directory.
pub async fn download_managed_ffmpeg<F>(mut on_progress: F) -> Result<FfmpegBins>
where
    F: FnMut(DownloadProgress),
{
    let specs = official_download_specs()?;
    let dest_dir = managed_ffmpeg_dir()?;
    fs::create_dir_all(&dest_dir)?;

    let client = reqwest::Client::builder()
        .user_agent(format!("Skali/{APP_VERSION}"))
        .build()?;

    let total_steps = specs.len();
    for (idx, spec) in specs.iter().enumerate() {
        let step_label = if total_steps > 1 {
            format!("{} ({}/{})", spec.label, idx + 1, total_steps)
        } else {
            spec.label.to_string()
        };

        on_progress(DownloadProgress {
            downloaded_bytes: 0,
            total_bytes: None,
            stage: format!("Downloading {step_label}"),
        });

        let resp = client
            .get(spec.url)
            .send()
            .await
            .with_context(|| format!("Failed starting {} download", spec.label))?
            .error_for_status()?;

        let total = resp.content_length();
        let archive_path = dest_dir.join(format!("download-{idx}.{}", spec.kind));
        let mut file = fs::File::create(&archive_path)?;
        let mut downloaded: u64 = 0;

        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk?;
            file.write_all(&bytes)?;
            downloaded += bytes.len() as u64;
            on_progress(DownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes: total,
                stage: format!("Downloading {step_label}"),
            });
        }
        drop(file);

        on_progress(DownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            stage: format!("Extracting {step_label}"),
        });

        match spec.kind {
            "tar.xz" => extract_tar_xz(&archive_path, &dest_dir)?,
            "zip" => extract_zip(&archive_path, &dest_dir)?,
            other => anyhow::bail!("Unsupported archive format: {other}"),
        }

        let _ = fs::remove_file(&archive_path);
    }

    let ff = dest_dir.join(binary_name("ffmpeg"));
    let fp = dest_dir.join(binary_name("ffprobe"));
    set_executable(&ff)?;
    set_executable(&fp)?;

    let bins = verify_pair(&ff, &fp, FfmpegSource::Managed)?;

    // Record build date/tag metadata so future "Check for updates" calls can compare reliably
    let (release_tag, published_date) = fetch_installed_release_meta().await;
    let _ = write_managed_ffmpeg_meta(&ManagedFfmpegMeta {
        release_tag,
        published_date,
        version: bins.version.clone(),
    });

    Ok(bins)
}

#[cfg(target_os = "macos")]
async fn fetch_installed_release_meta() -> (String, String) {
    match fetch_martin_riedl_release_info().await {
        Ok((ver, date)) => (ver, date),
        Err(_) => ("release".to_string(), system_time_to_ymd(SystemTime::now())),
    }
}

#[cfg(not(target_os = "macos"))]
async fn fetch_installed_release_meta() -> (String, String) {
    let published_date = fetch_remote_ffmpeg_build_date()
        .await
        .ok()
        .unwrap_or_else(|| system_time_to_ymd(SystemTime::now()));
    ("latest".to_string(), published_date)
}

/// Checks whether a newer Skali-managed FFmpeg build is available upstream
/// (`BtbN/FFmpeg-Builds` on Linux/Windows, `ffmpeg.martin-riedl.de` on macOS).
#[cfg(target_os = "macos")]
pub async fn check_ffmpeg_update(installed: &FfmpegBins) -> Result<FfmpegUpdateInfo> {
    let (remote_ver, _remote_date) = fetch_martin_riedl_release_info().await?;
    let update_available = normalize_version_for_compare(&remote_ver)
        != normalize_version_for_compare(&installed.version);
    Ok(FfmpegUpdateInfo {
        latest_label: format!("v{remote_ver}"),
        update_available,
    })
}

/// Checks whether a newer Skali-managed FFmpeg build is available upstream
/// (`BtbN/FFmpeg-Builds` on Linux/Windows, `ffmpeg.martin-riedl.de` on macOS).
#[cfg(not(target_os = "macos"))]
pub async fn check_ffmpeg_update(installed: &FfmpegBins) -> Result<FfmpegUpdateInfo> {
    let remote_date = fetch_remote_ffmpeg_build_date().await?;
    let local_date = read_managed_ffmpeg_meta()
        .map(|m| m.published_date)
        .or_else(|| {
            fs::metadata(&installed.ffmpeg)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(system_time_to_ymd)
        })
        .unwrap_or_default();

    let update_available =
        !remote_date.is_empty() && (local_date.is_empty() || remote_date > local_date);

    Ok(FfmpegUpdateInfo {
        latest_label: remote_date,
        update_available,
    })
}

#[cfg(target_os = "macos")]
async fn fetch_martin_riedl_release_info() -> Result<(String, String)> {
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "amd64"
    } else {
        anyhow::bail!("Unsupported macOS architecture for FFmpeg update check");
    };

    let url =
        format!("https://ffmpeg.martin-riedl.de/redirect/latest/macos/{arch}/release/ffmpeg.zip");
    let client = reqwest::Client::builder()
        .user_agent(format!("Skali/{APP_VERSION}"))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .context("Could not reach ffmpeg.martin-riedl.de")?;

    let location = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .context("Missing redirect Location header from ffmpeg.martin-riedl.de")?;

    parse_martin_riedl_location(location)
        .with_context(|| format!("Unexpected redirect Location from martin-riedl.de: {location}"))
}

/// Parses a redirect location like `/download/macos/arm64/1795207104_9.1/ffmpeg.zip`
/// into `(version, YYYY-MM-DD)`.
#[allow(dead_code)]
fn parse_martin_riedl_location(location: &str) -> Option<(String, String)> {
    for segment in location.split('/') {
        let Some((ts_part, ver_part)) = segment.split_once('_') else {
            continue;
        };
        if ts_part.len() >= 9 && ts_part.chars().all(|c| c.is_ascii_digit()) && !ver_part.is_empty()
        {
            let secs: u64 = ts_part.parse().ok()?;
            let date = system_time_to_ymd(UNIX_EPOCH + Duration::from_secs(secs));
            return Some((ver_part.trim().to_string(), date));
        }
    }
    None
}

#[allow(dead_code)]
fn normalize_version_for_compare(ver: &str) -> &str {
    ver.trim().trim_start_matches(['v', 'V', 'n', 'N'])
}

#[cfg(not(target_os = "macos"))]
async fn fetch_remote_ffmpeg_build_date() -> Result<String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("Skali/{APP_VERSION}"))
        .timeout(Duration::from_secs(10))
        .build()?;
    let val: Value = client
        .get("https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("Could not reach GitHub BtbN/FFmpeg-Builds releases")?
        .error_for_status()?
        .json()
        .await?;

    let asset_name = expected_btbn_asset_name();
    let asset_ts = asset_name.and_then(|wanted| {
        val.get("assets")
            .and_then(|a| a.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|item| item.get("name").and_then(|n| n.as_str()) == Some(wanted))
            })
            .and_then(|item| item.get("updated_at").and_then(|u| u.as_str()))
    });

    let ts = asset_ts
        .or_else(|| val.get("published_at").and_then(|p| p.as_str()))
        .or_else(|| val.get("created_at").and_then(|c| c.as_str()))
        .context("Missing build timestamp in BtbN release")?;

    Ok(ts.get(..10).unwrap_or(ts).to_string())
}

#[cfg(not(target_os = "macos"))]
fn expected_btbn_asset_name() -> Option<&'static str> {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Some("ffmpeg-master-latest-linux64-gpl.tar.xz")
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        Some("ffmpeg-master-latest-linuxarm64-gpl.tar.xz")
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Some("ffmpeg-master-latest-win64-gpl.zip")
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    {
        None
    }
}

/// Converts a `SystemTime` into an ISO-8601 UTC date string (`YYYY-MM-DD`).
fn system_time_to_ymd(t: SystemTime) -> String {
    let secs = t.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    let days = secs.div_euclid(86_400);
    // Howard Hinnant's civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02}")
}

fn extract_tar_xz(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    let file = fs::File::open(archive_path)?;
    let decompressor = xz2::read::XzDecoder::new(file);
    let mut archive = tar::Archive::new(decompressor);

    let ff_name = binary_name("ffmpeg");
    let fp_name = binary_name("ffprobe");

    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.to_path_buf();
        let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if file_name == ff_name || file_name == fp_name {
            let out_path = dest_dir.join(file_name);
            entry.unpack(&out_path)?;
        }
    }
    Ok(())
}

fn extract_zip(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    let file = fs::File::open(archive_path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let ff_name = binary_name("ffmpeg");
    let fp_name = binary_name("ffprobe");

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let entry_path = PathBuf::from(entry.name());
        let file_name = entry_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if file_name == ff_name || file_name == fp_name {
            let mut out = fs::File::create(dest_dir.join(file_name))?;
            std::io::copy(&mut entry, &mut out)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn set_executable(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    if path.exists() {
        let mut perms = fs::metadata(path)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(path, perms)?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn set_executable(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_unix_timestamps_to_iso_date() {
        assert_eq!(system_time_to_ymd(UNIX_EPOCH), "1970-01-01");
        // 2026-04-12T00:00:00Z = 1775952000
        let t = UNIX_EPOCH + Duration::from_secs(1_775_952_000);
        assert_eq!(system_time_to_ymd(t), "2026-04-12");
    }

    #[test]
    fn parses_martin_riedl_redirect_locations() {
        assert_eq!(
            parse_martin_riedl_location("/download/macos/arm64/1795207104_9.1/ffmpeg.zip"),
            Some(("9.1".to_string(), "2026-11-20".to_string()))
        );
        assert_eq!(
            parse_martin_riedl_location(
                "https://ffmpeg.martin-riedl.de/download/macos/amd64/1795212433_9.1/ffmpeg.zip"
            ),
            Some(("9.1".to_string(), "2026-11-20".to_string()))
        );
        assert_eq!(
            parse_martin_riedl_location("/invalid/path/ffmpeg.zip"),
            None
        );
    }

    #[test]
    fn normalizes_ffmpeg_version_strings() {
        assert_eq!(normalize_version_for_compare("v9.1"), "9.1");
        assert_eq!(normalize_version_for_compare("n9.1"), "9.1");
        assert_eq!(normalize_version_for_compare(" 9.1 "), "9.1");
    }
}
