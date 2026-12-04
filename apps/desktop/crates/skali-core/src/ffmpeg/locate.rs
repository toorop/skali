use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::config::AppConfig;
use crate::process::std_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FfmpegSource {
    Custom,
    Managed,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FfmpegBins {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub version: String,
    pub major_version: Option<u32>,
    pub source: FfmpegSource,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedFfmpegMeta {
    pub release_tag: String,
    pub published_date: String,
    pub version: String,
}

pub fn managed_ffmpeg_dir() -> Result<PathBuf> {
    Ok(AppConfig::data_dir()?.join("ffmpeg"))
}

pub fn managed_ffmpeg_meta_path() -> Result<PathBuf> {
    Ok(managed_ffmpeg_dir()?.join("skali-ffmpeg-meta.json"))
}

pub fn read_managed_ffmpeg_meta() -> Option<ManagedFfmpegMeta> {
    let path = managed_ffmpeg_meta_path().ok()?;
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn write_managed_ffmpeg_meta(meta: &ManagedFfmpegMeta) -> Result<()> {
    let path = managed_ffmpeg_meta_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let body = serde_json::to_string_pretty(meta)?;
    std::fs::write(path, body)?;
    Ok(())
}

pub fn binary_name(base: &str) -> String {
    if cfg!(windows) {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

/// Locates FFmpeg + FFprobe in priority order:
/// 1. User-configured custom path (`custom_ffmpeg_path`)
/// 2. Skali-managed binaries (`data_dir/ffmpeg/`)
///
/// System PATH binaries are intentionally ignored by default so encoding capabilities
/// (codecs, filters, hardware encoders) remain 100% predictable across machines and OSes.
pub fn locate_ffmpeg(config: &AppConfig) -> Option<FfmpegBins> {
    // 1. Custom path configured by the user
    if let Some(custom_ff) = &config.custom_ffmpeg_path {
        let custom_fp = config
            .custom_ffprobe_path
            .clone()
            .unwrap_or_else(|| sibling_ffprobe(custom_ff));
        if let Ok(bins) = verify_pair(custom_ff, &custom_fp, FfmpegSource::Custom) {
            return Some(bins);
        }
    }

    // 2. Managed FFmpeg downloaded by Skali
    if let Ok(dir) = managed_ffmpeg_dir() {
        let ff = dir.join(binary_name("ffmpeg"));
        let fp = dir.join(binary_name("ffprobe"));
        if ff.exists()
            && fp.exists()
            && let Ok(bins) = verify_pair(&ff, &fp, FfmpegSource::Managed)
        {
            return Some(bins);
        }
    }

    None
}

/// Explicitly probes the system `PATH` for FFmpeg + FFprobe (used by CI/integration tests).
pub fn locate_system_ffmpeg() -> Option<FfmpegBins> {
    let ff = PathBuf::from(binary_name("ffmpeg"));
    let fp = PathBuf::from(binary_name("ffprobe"));
    verify_pair(&ff, &fp, FfmpegSource::System).ok()
}

fn sibling_ffprobe(ffmpeg_path: &Path) -> PathBuf {
    match ffmpeg_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(binary_name("ffprobe")),
        _ => PathBuf::from(binary_name("ffprobe")),
    }
}

pub fn verify_pair(ffmpeg: &Path, ffprobe: &Path, source: FfmpegSource) -> Result<FfmpegBins> {
    let out = std_command(ffmpeg)
        .arg("-version")
        .output()
        .with_context(|| format!("Could not execute {}", ffmpeg.display()))?;
    if !out.status.success() {
        anyhow::bail!("ffmpeg exited with non-zero status");
    }

    let fp_out = std_command(ffprobe)
        .arg("-version")
        .output()
        .with_context(|| format!("Could not execute {}", ffprobe.display()))?;
    if !fp_out.status.success() {
        anyhow::bail!("ffprobe exited with non-zero status");
    }

    let first_line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("unknown")
        .trim()
        .to_string();

    let version = extract_version_token(&first_line);
    let major_version = parse_major_version(&version);

    Ok(FfmpegBins {
        ffmpeg: ffmpeg.to_path_buf(),
        ffprobe: ffprobe.to_path_buf(),
        version,
        major_version,
        source,
    })
}

fn extract_version_token(line: &str) -> String {
    // Example: "ffmpeg version n9.0.2 Copyright ..." or "ffmpeg version 7.1.1 ..."
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() >= 3 && parts[1] == "version" {
        parts[2].to_string()
    } else {
        line.to_string()
    }
}

fn parse_major_version(token: &str) -> Option<u32> {
    let trimmed = token.trim_start_matches(['n', 'N', 'v', 'V']);
    let first = trimmed.split('.').next()?;
    first.parse::<u32>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_version_strings() {
        assert_eq!(
            extract_version_token("ffmpeg version n9.0.2 Copyright (c) 2000-2026"),
            "n9.0.2"
        );
        assert_eq!(parse_major_version("n9.0.2"), Some(9));
        assert_eq!(parse_major_version("7.1.1-static"), Some(7));
    }
}
