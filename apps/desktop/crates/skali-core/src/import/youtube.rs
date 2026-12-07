use anyhow::{Context, Result};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::config::AppConfig;
use crate::ffmpeg::{DownloadProgress, FfmpegBins};
use crate::import::{ChapterInput, ImportMetadata};
use crate::process::{std_command, tokio_command};
use crate::updates::APP_VERSION;

#[derive(Debug, Clone)]
pub struct YtdlpUpdateInfo {
    pub latest_version: String,
    pub update_available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum YtdlpSource {
    Custom,
    Managed,
    System,
}

#[derive(Debug, Clone)]
pub struct YtdlpBin {
    pub path: PathBuf,
    pub version: String,
    pub source: YtdlpSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum YoutubeCookieSource {
    #[default]
    None,
    Browser(String),
    File(PathBuf),
}

impl YoutubeCookieSource {
    pub fn push_cli_args(&self, args: &mut Vec<String>) {
        match self {
            YoutubeCookieSource::None => {}
            YoutubeCookieSource::Browser(browser) => {
                let b = browser.trim();
                if !b.is_empty() {
                    args.push("--cookies-from-browser".to_string());
                    args.push(b.to_string());
                }
            }
            YoutubeCookieSource::File(path) => {
                args.push("--cookies".to_string());
                args.push(path.display().to_string());
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YoutubeJobSource {
    pub video_id: String,
    pub url: String,
    pub title_hint: String,
    #[serde(default)]
    pub cookies: YoutubeCookieSource,
    #[serde(default)]
    pub was_unlisted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YoutubeCatalogItem {
    pub id: String,
    pub url: String,
    pub title: String,
    pub duration_sec: Option<f64>,
    pub upload_date: Option<String>,
    pub uploader: Option<String>,
    pub availability: Option<String>,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Default)]
pub struct YoutubeCatalog {
    pub source_title: Option<String>,
    pub items: Vec<YoutubeCatalogItem>,
}

#[derive(Debug, Clone)]
pub struct YoutubeDownloadProgress {
    pub percent: f32,
    pub speed: Option<String>,
    pub stage: String,
}

#[derive(Debug, Clone)]
pub struct YoutubeDownloadOutput {
    pub video_path: PathBuf,
    pub thumbnail_path: Option<PathBuf>,
    pub metadata: ImportMetadata,
    pub is_unlisted: bool,
}

/// Persistent map of `youtube_video_id -> skali_video_id` so interrupted channel/playlist
/// migrations can resume without duplicating already-imported videos.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct YoutubeHistory {
    #[serde(default)]
    pub imported: HashMap<String, String>,
}

impl YoutubeHistory {
    pub fn history_path() -> Result<PathBuf> {
        Ok(AppConfig::data_dir()?.join("youtube_imported.json"))
    }

    pub fn load() -> Result<Self> {
        let path = Self::history_path()?;
        Self::load_from(&path)
    }

    pub fn load_from(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    pub fn save(&self) -> Result<()> {
        let path = Self::history_path()?;
        self.save_to(&path)
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(self)?)?;
        fs::rename(&tmp, path)?;
        Ok(())
    }

    pub fn contains(&self, youtube_id: &str) -> bool {
        self.imported.contains_key(youtube_id)
    }

    pub fn mark_imported(
        &mut self,
        youtube_id: impl Into<String>,
        skali_video_id: impl Into<String>,
    ) {
        self.imported
            .insert(youtube_id.into(), skali_video_id.into());
    }
}

pub fn managed_ytdlp_path() -> Result<PathBuf> {
    let name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    Ok(AppConfig::data_dir()?.join("bin").join(name))
}

/// Locates `yt-dlp` in priority order: custom configured path -> Skali managed dir.
/// System PATH binaries are intentionally ignored by default for cross-OS version predictability.
pub fn locate_ytdlp(config: &AppConfig) -> Option<YtdlpBin> {
    if let Some(custom) = &config.custom_ytdlp_path
        && let Ok(bin) = verify_ytdlp(custom, YtdlpSource::Custom)
    {
        return Some(bin);
    }

    if let Ok(managed) = managed_ytdlp_path()
        && let Ok(bin) = verify_ytdlp(&managed, YtdlpSource::Managed)
    {
        return Some(bin);
    }

    None
}

/// Checks GitHub (`yt-dlp/yt-dlp`) for a newer release than `installed.version`.
/// Uses the rate-limit-free `/releases/latest` redirect first, with `api.github.com` fallback.
pub async fn check_ytdlp_update(installed: &YtdlpBin) -> Result<YtdlpUpdateInfo> {
    let latest_version =
        if let Ok(tag) = crate::updates::resolve_github_latest_tag("yt-dlp/yt-dlp").await {
            tag
        } else {
            let client = reqwest::Client::builder()
                .user_agent(format!("Skali/{APP_VERSION}"))
                .timeout(std::time::Duration::from_secs(10))
                .build()?;
            let val: Value = client
                .get("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest")
                .header("Accept", "application/vnd.github+json")
                .send()
                .await
                .context("Could not reach GitHub yt-dlp releases")?
                .error_for_status()?
                .json()
                .await?;
            val.get("tag_name")
                .and_then(|v| v.as_str())
                .context("Missing tag_name in yt-dlp release")?
                .trim()
                .to_string()
        };
    let update_available = is_ytdlp_version_newer(&latest_version, &installed.version);
    Ok(YtdlpUpdateInfo {
        latest_version,
        update_available,
    })
}

fn is_ytdlp_version_newer(latest: &str, current: &str) -> bool {
    let parse_parts = |s: &str| -> Vec<u32> {
        s.trim()
            .trim_start_matches(['v', 'V'])
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse::<u32>()
                    .unwrap_or(0)
            })
            .collect()
    };
    let a = parse_parts(latest);
    let b = parse_parts(current);
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let av = a.get(i).copied().unwrap_or(0);
        let bv = b.get(i).copied().unwrap_or(0);
        if av != bv {
            return av > bv;
        }
    }
    false
}

fn verify_ytdlp(path: &Path, source: YtdlpSource) -> Result<YtdlpBin> {
    let out = std_command(path)
        .arg("--version")
        .output()
        .with_context(|| format!("Failed executing {}", path.display()))?;
    if !out.status.success() {
        anyhow::bail!("yt-dlp exited with non-zero status");
    }
    let version = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("unknown")
        .trim()
        .to_string();

    Ok(YtdlpBin {
        path: path.to_path_buf(),
        version,
        source,
    })
}

fn official_ytdlp_url() -> &'static str {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64"
    }
    #[cfg(target_os = "macos")]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
    }
    #[cfg(target_os = "windows")]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        target_os = "macos",
        target_os = "windows"
    )))]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    }
}

/// Downloads the official standalone `yt-dlp` binary into Skali's local application data directory.
pub async fn download_managed_ytdlp<F>(mut on_progress: F) -> Result<YtdlpBin>
where
    F: FnMut(DownloadProgress),
{
    let url = official_ytdlp_url();
    let dest_path = managed_ytdlp_path()?;
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }

    on_progress(DownloadProgress {
        downloaded_bytes: 0,
        total_bytes: None,
        stage: "Downloading yt-dlp".to_string(),
    });

    let client = reqwest::Client::builder()
        .user_agent("skali-desktop/0.1")
        .build()?;
    let resp = client
        .get(url)
        .send()
        .await
        .context("Failed starting yt-dlp download")?
        .error_for_status()?;

    let total = resp.content_length();
    let tmp_path = dest_path.with_extension("download.tmp");
    let mut file = fs::File::create(&tmp_path)?;
    let mut downloaded: u64 = 0;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk?;
        file.write_all(&bytes)?;
        downloaded += bytes.len() as u64;
        on_progress(DownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            stage: "Downloading yt-dlp".to_string(),
        });
    }
    drop(file);

    fs::rename(&tmp_path, &dest_path)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&dest_path)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&dest_path, perms)?;
    }

    verify_ytdlp(&dest_path, YtdlpSource::Managed)
}

fn push_ytdlp_runtime_args(ytdlp: &YtdlpBin, args: &mut Vec<String>) {
    // yt-dlp >= 2025.11.12 uses external JS runtimes (deno by default) + EJS solver
    // to solve YouTube's n-challenge; without them YouTube throttles or hides fast DASH formats.
    if ytdlp.version.as_str() >= "2025.11.12" {
        for rt in ["deno", "node", "bun", "quickjs"] {
            if command_exists(rt) {
                args.push("--js-runtimes".to_string());
                args.push(rt.to_string());
            }
        }
        args.push("--remote-components".to_string());
        args.push("ejs:github".to_string());
    }
}

fn command_exists(name: &str) -> bool {
    let bin = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(&bin);
            if candidate.is_file() {
                return true;
            }
        }
    }
    false
}

/// Normalizes user-provided YouTube input so creators can paste:
/// - a standard YouTube URL (`watch?v=...`, `youtu.be/...`, `/shorts/...`, playlist, channel)
/// - a YouTube Studio URL (`studio.youtube.com/video/<ID>/...` or `studio.youtube.com/channel/<ID>/...`)
/// - a bare 11-character video ID (e.g. `QiNi9Ibb7_0`)
/// - a bare channel handle (e.g. `@mychannel`)
/// - a bare playlist ID (e.g. `PL...`)
pub fn normalize_youtube_input(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Veuillez saisir une URL ou un identifiant YouTube.");
    }

    // Bare channel handle: @mychannel
    if trimmed.starts_with('@') && !trimmed.contains(char::is_whitespace) && !trimmed.contains('/')
    {
        return Ok(format!("https://www.youtube.com/{trimmed}/videos"));
    }

    // Bare 11-char YouTube video ID (e.g. QiNi9Ibb7_0)
    if is_youtube_video_id(trimmed) {
        return Ok(format!("https://www.youtube.com/watch?v={trimmed}"));
    }

    // Bare YouTube playlist ID (PL..., UU..., FL..., OLAK5uy_...)
    if !trimmed.contains('/')
        && !trimmed.contains(char::is_whitespace)
        && (trimmed.starts_with("PL")
            || trimmed.starts_with("UU")
            || trimmed.starts_with("OLAK5uy_"))
        && trimmed.len() >= 16
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Ok(format!("https://www.youtube.com/playlist?list={trimmed}"));
    }

    // YouTube Studio video URL: https://studio.youtube.com/video/<ID>/edit (or /analytics, etc.)
    if let Some(after) = strip_studio_prefix(trimmed, "/video/") {
        let id = after.split(['/', '?', '#']).next().unwrap_or("");
        if is_youtube_video_id(id) {
            return Ok(format!("https://www.youtube.com/watch?v={id}"));
        }
    }

    // YouTube Studio channel URL: https://studio.youtube.com/channel/<UC...>/...
    if let Some(after) = strip_studio_prefix(trimmed, "/channel/") {
        let chan_id = after.split(['/', '?', '#']).next().unwrap_or("");
        if !chan_id.is_empty() {
            return Ok(format!("https://www.youtube.com/channel/{chan_id}/videos"));
        }
    }

    Ok(trimmed.to_string())
}

fn strip_studio_prefix<'a>(url: &'a str, path_prefix: &str) -> Option<&'a str> {
    let lower = url.to_ascii_lowercase();
    let idx = lower.find("studio.youtube.com")?;
    let rest = &url[idx + "studio.youtube.com".len()..];
    let rest_lower = &lower[idx + "studio.youtube.com".len()..];
    if rest_lower.starts_with(path_prefix) {
        Some(&rest[path_prefix.len()..])
    } else {
        None
    }
}

fn is_youtube_video_id(s: &str) -> bool {
    s.len() == 11
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Fetches the list of videos from a YouTube video, playlist, or channel URL using `--flat-playlist`.
pub async fn fetch_youtube_catalog(
    ytdlp: &YtdlpBin,
    url: &str,
    cookies: &YoutubeCookieSource,
    history: &YoutubeHistory,
) -> Result<YoutubeCatalog> {
    let normalized = normalize_youtube_input(url)?;

    let mut args = vec![
        "--flat-playlist".to_string(),
        "--dump-single-json".to_string(),
        "--ignore-errors".to_string(),
    ];
    push_ytdlp_runtime_args(ytdlp, &mut args);
    cookies.push_cli_args(&mut args);
    args.push(normalized.clone());

    tracing::info!(
        ytdlp = %ytdlp.path.display(),
        version = %ytdlp.version,
        input = %url.trim(),
        normalized_url = %normalized,
        "Analyzing YouTube catalog"
    );
    tracing::debug!(args = ?args, "yt-dlp catalog args");

    let output = tokio_command(&ytdlp.path)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .context("Failed running yt-dlp to inspect URL")?;

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        tracing::warn!(stderr = %stderr, "yt-dlp catalog stderr");
    }

    if !output.status.success() && output.stdout.is_empty() {
        anyhow::bail!("{}", format_ytdlp_catalog_error(&stderr));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let catalog = parse_ytdlp_catalog_json(&raw, history).unwrap_or_default();
    if catalog.items.is_empty() {
        anyhow::bail!("{}", format_ytdlp_catalog_error(&stderr));
    }
    Ok(catalog)
}

fn format_ytdlp_catalog_error(stderr: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("private video")
        || lower.contains("cannot decrypt")
        || (lower.contains("cookie") && lower.contains("key"))
    {
        return "Cette vidéo est privée sur YouTube. Pour l'importer simplement sans partager vos cookies, passez-la temporairement en « Non répertoriée » dans YouTube Studio, puis relancez l'analyse (Skali vous rappellera de la repasser en privée après l'import).".to_string();
    }
    if !stderr.is_empty() {
        let concise: Vec<&str> = stderr
            .lines()
            .filter(|l| l.starts_with("ERROR:") || l.starts_with("WARNING:"))
            .take(3)
            .collect();
        if !concise.is_empty() {
            return concise.join("\n");
        }
        return format!("Impossible d'analyser cette URL YouTube : {stderr}");
    }
    "Aucune vidéo trouvée pour cette URL. Vérifiez le lien (si la vidéo est privée, passez-la temporairement en « Non répertoriée » dans YouTube Studio).".to_string()
}

pub fn parse_ytdlp_catalog_json(raw: &str, history: &YoutubeHistory) -> Result<YoutubeCatalog> {
    let v: Value = serde_json::from_str(raw.trim()).context("Invalid JSON returned by yt-dlp")?;

    let source_title = v
        .get("title")
        .and_then(|t| t.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut items = Vec::new();
    let mut seen = HashSet::new();

    if v.get("entries").and_then(|e| e.as_array()).is_some() {
        collect_catalog_entries(&v, history, &mut seen, &mut items);
    } else if let Some(item) = entry_to_catalog_item(&v, history) {
        items.push(item);
    }

    Ok(YoutubeCatalog {
        source_title,
        items,
    })
}

fn collect_catalog_entries(
    node: &Value,
    history: &YoutubeHistory,
    seen: &mut HashSet<String>,
    out: &mut Vec<YoutubeCatalogItem>,
) {
    let Some(entries) = node.get("entries").and_then(|e| e.as_array()) else {
        return;
    };

    for entry in entries {
        if entry.is_null() {
            continue;
        }
        // Channel URLs (e.g. https://www.youtube.com/@handle) can contain nested tab playlists
        if entry.get("entries").and_then(|e| e.as_array()).is_some() {
            collect_catalog_entries(entry, history, seen, out);
            continue;
        }
        if let Some(item) = entry_to_catalog_item(entry, history)
            && seen.insert(item.id.clone())
        {
            out.push(item);
        }
    }
}

fn entry_to_catalog_item(entry: &Value, history: &YoutubeHistory) -> Option<YoutubeCatalogItem> {
    let id = entry
        .get("id")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let title = entry
        .get("title")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();

    // Skip private/deleted placeholder entries that have no usable video
    if title == "[Deleted video]" || title == "[Private video]" {
        return None;
    }

    let raw_url = entry
        .get("webpage_url")
        .or_else(|| entry.get("url"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let url = if raw_url.starts_with("http://") || raw_url.starts_with("https://") {
        raw_url.to_string()
    } else {
        format!("https://www.youtube.com/watch?v={id}")
    };

    let duration_sec = entry.get("duration").and_then(|d| d.as_f64());
    let upload_date = entry
        .get("upload_date")
        .or_else(|| entry.get("release_date"))
        .and_then(|d| d.as_str())
        .and_then(format_yyyymmdd);
    let uploader = entry
        .get("uploader")
        .or_else(|| entry.get("channel"))
        .and_then(|u| u.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let availability = entry
        .get("availability")
        .and_then(|a| a.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let already_imported = history.contains(&id);

    Some(YoutubeCatalogItem {
        id,
        url,
        title,
        duration_sec,
        upload_date,
        uploader,
        availability,
        already_imported,
    })
}

/// Downloads a single YouTube video (+ `.info.json` + thumbnail) into `source_dir`.
pub async fn download_youtube_video<F>(
    ytdlp: &YtdlpBin,
    ffmpeg_bins: &FfmpegBins,
    source: &YoutubeJobSource,
    source_dir: &Path,
    mut on_progress: F,
) -> Result<YoutubeDownloadOutput>
where
    F: FnMut(YoutubeDownloadProgress),
{
    fs::create_dir_all(source_dir)?;

    on_progress(YoutubeDownloadProgress {
        percent: 0.0,
        speed: None,
        stage: "Downloading from YouTube".to_string(),
    });

    let out_template = source_dir.join("video.%(ext)s");
    let mut args = vec![
        "--no-playlist".to_string(),
        "--newline".to_string(),
        "--no-warnings".to_string(),
        "--concurrent-fragments".to_string(),
        "12".to_string(),
        "--http-chunk-size".to_string(),
        "10M".to_string(),
        "--progress-template".to_string(),
        "download:SKALI_DL|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._total_bytes_estimate_str)s|%(progress.fragment_index)s|%(progress.fragment_count)s".to_string(),
        "-f".to_string(),
        "bv*+ba/b".to_string(),
        "--merge-output-format".to_string(),
        "mkv".to_string(),
        "--write-info-json".to_string(),
        "--write-thumbnail".to_string(),
        "-o".to_string(),
        out_template.display().to_string(),
    ];

    if let Some(ff_dir) = ffmpeg_bins.ffmpeg.parent()
        && !ff_dir.as_os_str().is_empty()
    {
        args.push("--ffmpeg-location".to_string());
        args.push(ff_dir.display().to_string());
    }

    push_ytdlp_runtime_args(ytdlp, &mut args);
    source.cookies.push_cli_args(&mut args);
    args.push(source.url.clone());

    tracing::info!(
        video_id = %source.video_id,
        url = %source.url,
        "Starting YouTube download"
    );
    tracing::debug!(args = ?args, "yt-dlp download args");

    let mut child = tokio_command(&ytdlp.path)
        .args(&args)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("Failed spawning yt-dlp process")?;

    let stdout = child.stdout.take().context("Missing yt-dlp stdout")?;
    let mut reader = BufReader::new(stdout).lines();

    while let Some(line) = reader.next_line().await? {
        if let Some(rest) = line.trim().strip_prefix("SKALI_DL|") {
            let parts: Vec<&str> = rest.splitn(5, '|').collect();
            let pct_raw = parts
                .first()
                .copied()
                .unwrap_or("")
                .trim()
                .trim_end_matches('%');
            let speed_raw = parts.get(1).copied().unwrap_or("").trim();
            let total_raw = parts.get(2).copied().unwrap_or("").trim();
            let frag_idx = parts
                .get(3)
                .copied()
                .unwrap_or("")
                .trim()
                .parse::<u32>()
                .ok();
            let frag_cnt = parts
                .get(4)
                .copied()
                .unwrap_or("")
                .trim()
                .parse::<u32>()
                .ok();

            let parsed_pct = pct_raw
                .parse::<f32>()
                .ok()
                .or_else(|| match (frag_idx, frag_cnt) {
                    (Some(i), Some(c)) if c > 0 => Some((i as f32 / c as f32) * 100.0),
                    _ => None,
                });

            if let Some(pct) = parsed_pct {
                let speed =
                    if !speed_raw.is_empty() && speed_raw != "N/A" && speed_raw != "Unknown B/s" {
                        Some(speed_raw.to_string())
                    } else {
                        None
                    };
                let size_suffix =
                    if !total_raw.is_empty() && total_raw != "N/A" && total_raw != "Unknown" {
                        format!(" ({total_raw})")
                    } else {
                        String::new()
                    };
                let stage = match (frag_idx, frag_cnt) {
                    (Some(i), Some(c)) if c > 0 => {
                        format!("Downloading YouTube{size_suffix} · frag {i}/{c}")
                    }
                    _ => format!("Downloading YouTube{size_suffix}"),
                };
                on_progress(YoutubeDownloadProgress {
                    percent: pct.clamp(0.0, 100.0),
                    speed,
                    stage,
                });
            }
        }
    }

    let output = child.wait_with_output().await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        tracing::error!(video_id = %source.video_id, stderr = %stderr.trim(), "yt-dlp download failed");
        anyhow::bail!("yt-dlp download failed: {}", stderr.trim());
    }
    let stderr_str = String::from_utf8_lossy(&output.stderr);
    if !stderr_str.trim().is_empty() {
        tracing::debug!(stderr = %stderr_str.trim(), "yt-dlp stderr");
    }

    // Locate downloaded video, info.json, and thumbnail inside source_dir
    let mut video_path: Option<PathBuf> = None;
    let mut info_json_path: Option<PathBuf> = None;
    let mut thumbnail_path: Option<PathBuf> = None;

    for entry in fs::read_dir(source_dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();

        if name.ends_with(".info.json") {
            info_json_path = Some(path);
        } else if name.ends_with(".webp")
            || name.ends_with(".jpg")
            || name.ends_with(".jpeg")
            || name.ends_with(".png")
        {
            thumbnail_path = Some(path);
        } else if name.ends_with(".mkv")
            || name.ends_with(".mp4")
            || name.ends_with(".webm")
            || name.ends_with(".mov")
        {
            // Prefer merged mkv/mp4 if multiple files exist
            let is_preferred = name == "video.mkv" || name == "video.mp4";
            if video_path.is_none() || is_preferred {
                video_path = Some(path);
            }
        }
    }

    let video_path =
        video_path.context("yt-dlp completed but no downloaded video file was found")?;

    let (mut metadata, is_unlisted) = if let Some(info_path) = info_json_path {
        let raw = fs::read_to_string(&info_path)?;
        let unlisted = serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| {
                v.get("availability")
                    .and_then(|a| a.as_str())
                    .map(|s| s.eq_ignore_ascii_case("unlisted"))
            })
            .unwrap_or(false);
        (parse_ytdlp_info_json(&raw).unwrap_or_default(), unlisted)
    } else {
        (ImportMetadata::default(), false)
    };

    if metadata.title.is_none() && !source.title_hint.trim().is_empty() {
        metadata.title = Some(source.title_hint.trim().to_string());
    }

    tracing::info!(
        video_id = %source.video_id,
        video_file = %video_path.display(),
        has_thumb = thumbnail_path.is_some(),
        is_unlisted = is_unlisted,
        desc_len = metadata.description.as_deref().map(str::len).unwrap_or(0),
        tags = metadata.tags.len(),
        chapters = metadata.chapters.len(),
        recorded_at = ?metadata.recorded_at,
        "YouTube download & metadata extraction complete"
    );

    on_progress(YoutubeDownloadProgress {
        percent: 100.0,
        speed: None,
        stage: "YouTube download complete".to_string(),
    });

    Ok(YoutubeDownloadOutput {
        video_path,
        thumbnail_path,
        metadata,
        is_unlisted,
    })
}

/// Converts a downloaded YouTube thumbnail (jpg/png/webp) into a clean WebP cover image.
pub async fn convert_thumbnail_to_webp(
    ffmpeg_bins: &FfmpegBins,
    src_thumb: &Path,
    dest_webp: &Path,
) -> Result<()> {
    if let Some(parent) = dest_webp.parent() {
        fs::create_dir_all(parent)?;
    }
    let out = tokio_command(&ffmpeg_bins.ffmpeg)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(src_thumb)
        .args([
            "-vf",
            "scale='min(1280,iw)':-2",
            "-vframes",
            "1",
            "-c:v",
            "libwebp",
            "-quality",
            "85",
        ])
        .arg(dest_webp)
        .output()
        .await
        .context("Failed executing ffmpeg for YouTube thumbnail conversion")?;

    if !out.status.success() {
        anyhow::bail!(
            "Thumbnail conversion failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}

/// Maps a `yt-dlp` `.info.json` payload into Skali's `ImportMetadata`, enforcing
/// Skali Worker API field constraints (title <= 200 chars, description <= 20_000 chars,
/// up to 30 tags of <= 50 chars, up to 200 chapters of <= 160 chars).
pub fn parse_ytdlp_info_json(raw: &str) -> Result<ImportMetadata> {
    let v: Value = serde_json::from_str(raw).context("Invalid yt-dlp .info.json")?;

    let title = v
        .get("title")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 200));

    let description = v
        .get("description")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 20_000));

    let recorded_at = v
        .get("upload_date")
        .or_else(|| v.get("release_date"))
        .and_then(|x| x.as_str())
        .and_then(format_yyyymmdd);

    let mut seen_tags = HashSet::new();
    let mut tags = Vec::new();
    if let Some(arr) = v.get("tags").and_then(|x| x.as_array()) {
        for item in arr {
            if tags.len() >= 30 {
                break;
            }
            if let Some(raw_tag) = item.as_str() {
                let cleaned = truncate_chars(raw_tag.trim(), 50);
                if !cleaned.is_empty() && seen_tags.insert(cleaned.to_lowercase()) {
                    tags.push(cleaned);
                }
            }
        }
    }

    let mut chapters = Vec::new();
    if let Some(arr) = v.get("chapters").and_then(|x| x.as_array()) {
        for ch in arr {
            if chapters.len() >= 200 {
                break;
            }
            let Some(start) = ch.get("start_time").and_then(|s| s.as_f64()) else {
                continue;
            };
            let title_str = ch
                .get("title")
                .and_then(|t| t.as_str())
                .map(str::trim)
                .unwrap_or("");
            if title_str.is_empty() || start < 0.0 {
                continue;
            }
            chapters.push(ChapterInput {
                start_sec: start,
                title: truncate_chars(title_str, 160),
            });
        }
    }

    Ok(ImportMetadata {
        title,
        description,
        recorded_at,
        tags,
        chapters,
        collection_ids: Vec::new(),
        allow_download: false,
    })
}

fn format_yyyymmdd(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 8 && trimmed.chars().all(|c| c.is_ascii_digit()) {
        Some(format!(
            "{}-{}-{}",
            &trimmed[0..4],
            &trimmed[4..6],
            &trimmed[6..8]
        ))
    } else if trimmed.len() >= 10
        && trimmed.as_bytes().get(4) == Some(&b'-')
        && trimmed.as_bytes().get(7) == Some(&b'-')
    {
        Some(trimmed[0..10].to_string())
    } else {
        None
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        s.chars().take(max_chars).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ytdlp_info_json_metadata() {
        let json = r#"{
            "id": "abc123XYZ",
            "title": "Vacances été 2024 à la mer",
            "description": "Super souvenirs en famille.\n0:00 Plage",
            "upload_date": "20240815",
            "tags": ["vacances", "Famille", "vacances", "mer"],
            "chapters": [
                {"start_time": 0.0, "title": "Plage"},
                {"start_time": 125.5, "title": "Baignade"}
            ]
        }"#;

        let meta = parse_ytdlp_info_json(json).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Vacances été 2024 à la mer"));
        assert_eq!(
            meta.description.as_deref(),
            Some("Super souvenirs en famille.\n0:00 Plage")
        );
        assert_eq!(meta.recorded_at.as_deref(), Some("2024-08-15"));
        assert_eq!(meta.tags, vec!["vacances", "Famille", "mer"]);
        assert_eq!(meta.chapters.len(), 2);
        assert_eq!(meta.chapters[1].start_sec, 125.5);
        assert_eq!(meta.chapters[1].title, "Baignade");
    }

    #[test]
    fn parses_flat_playlist_and_nested_channel_tabs() {
        let mut history = YoutubeHistory::default();
        history.mark_imported("vid001", "skali_1");

        let json = r#"{
            "_type": "playlist",
            "title": "Ma Chaîne Famille",
            "entries": [
                {
                    "_type": "playlist",
                    "title": "Videos",
                    "entries": [
                        {"id": "vid001", "title": "Déjà faite", "duration": 95.0, "upload_date": "20230710"},
                        {"id": "vid002", "title": "Nouvelle vidéo", "duration": 210.0, "availability": "unlisted"},
                        {"id": "vid003", "title": "[Deleted video]"}
                    ]
                }
            ]
        }"#;

        let cat = parse_ytdlp_catalog_json(json, &history).unwrap();
        assert_eq!(cat.source_title.as_deref(), Some("Ma Chaîne Famille"));
        assert_eq!(cat.items.len(), 2);
        assert!(cat.items[0].already_imported);
        assert_eq!(cat.items[0].upload_date.as_deref(), Some("2023-07-10"));
        assert!(!cat.items[1].already_imported);
        assert_eq!(cat.items[1].availability.as_deref(), Some("unlisted"));
        assert_eq!(cat.items[1].url, "https://www.youtube.com/watch?v=vid002");
    }

    #[test]
    fn normalizes_studio_urls_and_bare_ids() {
        assert_eq!(
            normalize_youtube_input("https://studio.youtube.com/video/QiNi9Ibb7_0/edit").unwrap(),
            "https://www.youtube.com/watch?v=QiNi9Ibb7_0"
        );
        assert_eq!(
            normalize_youtube_input("QiNi9Ibb7_0").unwrap(),
            "https://www.youtube.com/watch?v=QiNi9Ibb7_0"
        );
        assert_eq!(
            normalize_youtube_input("https://studio.youtube.com/channel/UC12345abc/videos/upload")
                .unwrap(),
            "https://www.youtube.com/channel/UC12345abc/videos"
        );
        assert_eq!(
            normalize_youtube_input("@monhandle").unwrap(),
            "https://www.youtube.com/@monhandle/videos"
        );
        assert_eq!(
            normalize_youtube_input("PL1234567890abcdef").unwrap(),
            "https://www.youtube.com/playlist?list=PL1234567890abcdef"
        );
        assert_eq!(
            normalize_youtube_input("https://www.youtube.com/watch?v=hKSXqCKTC2c").unwrap(),
            "https://www.youtube.com/watch?v=hKSXqCKTC2c"
        );
    }

    #[test]
    fn youtube_history_persists_roundtrip() {
        let dir = std::env::temp_dir().join(format!("skali-yt-hist-{}", uuid::Uuid::new_v4()));
        let path = dir.join("youtube_imported.json");
        let mut h = YoutubeHistory::default();
        h.mark_imported("yt_abc", "sk_123");
        h.save_to(&path).unwrap();

        let loaded = YoutubeHistory::load_from(&path).unwrap();
        assert!(loaded.contains("yt_abc"));
        assert!(!loaded.contains("yt_other"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compares_ytdlp_calver_versions() {
        assert!(is_ytdlp_version_newer("2026.04.01", "2026.03.17"));
        assert!(is_ytdlp_version_newer("2026.03.17.1", "2026.03.17"));
        assert!(!is_ytdlp_version_newer("2026.03.17", "2026.03.17"));
        assert!(!is_ytdlp_version_newer("2025.12.01", "2026.01.05"));
    }
}
