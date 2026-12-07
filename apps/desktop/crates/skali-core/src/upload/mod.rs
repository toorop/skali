use anyhow::{Context, Result};
use futures::stream::{self, FuturesUnordered, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

const MULTIPART_THRESHOLD_BYTES: u64 = 20 * 1024 * 1024; // 20 MiB -> switch to R2 multipart upload
const MULTIPART_PART_SIZE_BYTES: usize = 8 * 1024 * 1024; // 8 MiB per part (>= 5 MiB R2 min, << 100 MiB Worker cap)

use crate::config::{AppConfig, InstanceConfig};
use crate::encode::{
    EncodePlan, EncodePreset, HwAccelPreference, encode_video_package, generate_og_card,
};
use crate::ffmpeg::{FfmpegBins, HwEncoder, MediaProbe, detect_hw_encoders, probe_media};
use crate::import::{
    ChapterInput, ImportMetadata, YoutubeHistory, YoutubeJobSource, YtdlpBin,
    convert_thumbnail_to_webp, download_youtube_video,
};

#[derive(Debug, Clone)]
pub enum PublishEvent {
    DownloadProgress {
        job_id: String,
        percent: f32,
        speed: Option<String>,
        stage: String,
    },
    Probed {
        job_id: String,
        title: String,
        duration_sec: f64,
        width: u32,
        height: u32,
    },
    EncodeProgress {
        job_id: String,
        percent: f32,
        speed: Option<String>,
        stage: String,
    },
    UploadProgress {
        job_id: String,
        uploaded_files: usize,
        total_files: usize,
        uploaded_bytes: u64,
        total_bytes: u64,
    },
    /// Emitted at key milestones (download done, encode done, init_upload, each batch / large file)
    /// so callers can persist `queue.json` and resume without repeating completed work.
    JobCheckpointed(Box<PublishJob>),
    Completed {
        job_id: String,
        video_id: String,
        admin_edit_url: String,
    },
    Failed {
        job_id: String,
        error: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Pending,
    Downloading,
    Encoding,
    Uploading,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishJob {
    pub id: String,
    pub source_path: PathBuf,
    #[serde(default)]
    pub youtube_source: Option<YoutubeJobSource>,
    pub instance_name: String,
    pub preset: EncodePreset,
    pub metadata: ImportMetadata,
    pub status: JobStatus,
    pub work_dir: PathBuf,
    pub remote_video_id: Option<String>,
    pub uploaded_files: HashSet<String>,
    pub auto_thumbnails: Vec<String>,
    #[serde(default)]
    pub preferred_thumbnail: Option<String>,
    pub has_sprite: bool,
    pub total_size_bytes: u64,
    #[serde(default)]
    pub supports_download: bool,
    #[serde(default)]
    pub supports_multipart: bool,
    pub admin_edit_url: Option<String>,
    pub last_error: Option<String>,
}

impl PublishJob {
    pub fn display_name(&self) -> String {
        if let Some(title) = self
            .metadata
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return title.to_string();
        }
        if let Some(yt) = &self.youtube_source
            && !yt.title_hint.trim().is_empty()
        {
            return yt.title_hint.trim().to_string();
        }
        self.source_path
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("video")
            .to_string()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PublishQueue {
    pub jobs: Vec<PublishJob>,
}

impl PublishQueue {
    pub fn queue_path() -> Result<PathBuf> {
        Ok(AppConfig::data_dir()?.join("queue.json"))
    }

    pub fn load() -> Result<Self> {
        let path = Self::queue_path()?;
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
        let path = Self::queue_path()?;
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

    pub fn new_job(
        source_path: PathBuf,
        instance_name: String,
        preset: EncodePreset,
        metadata: ImportMetadata,
    ) -> Result<PublishJob> {
        let id = Uuid::new_v4().to_string();
        let work_dir = AppConfig::data_dir()?.join("jobs").join(&id);
        Ok(PublishJob {
            id,
            source_path,
            youtube_source: None,
            instance_name,
            preset,
            metadata,
            status: JobStatus::Pending,
            work_dir,
            remote_video_id: None,
            uploaded_files: HashSet::new(),
            auto_thumbnails: Vec::new(),
            preferred_thumbnail: None,
            has_sprite: false,
            total_size_bytes: 0,
            supports_download: false,
            supports_multipart: false,
            admin_edit_url: None,
            last_error: None,
        })
    }

    pub fn new_youtube_job(
        source: YoutubeJobSource,
        instance_name: String,
        preset: EncodePreset,
        allow_download: bool,
    ) -> Result<PublishJob> {
        let id = Uuid::new_v4().to_string();
        let work_dir = AppConfig::data_dir()?.join("jobs").join(&id);
        let metadata = ImportMetadata {
            title: if source.title_hint.trim().is_empty() {
                None
            } else {
                Some(source.title_hint.trim().to_string())
            },
            allow_download,
            ..Default::default()
        };
        Ok(PublishJob {
            id,
            source_path: PathBuf::new(),
            youtube_source: Some(source),
            instance_name,
            preset,
            metadata,
            status: JobStatus::Pending,
            work_dir,
            remote_video_id: None,
            uploaded_files: HashSet::new(),
            auto_thumbnails: Vec::new(),
            preferred_thumbnail: None,
            has_sprite: false,
            total_size_bytes: 0,
            supports_download: false,
            supports_multipart: false,
            admin_edit_url: None,
            last_error: None,
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamHealthTarget {
    pub status: String,
    pub video_id: Option<String>,
    pub video_title: Option<String>,
    pub segment_path: Option<String>,
    pub probe_url: Option<String>,
    pub expected_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StreamHealthCheck {
    Healthy {
        video_id: String,
        video_title: Option<String>,
        segment_path: String,
        http_status: u16,
        content_type: String,
    },
    NoVideos,
    Restricted {
        video_id: String,
        video_title: Option<String>,
        segment_path: String,
        http_status: u16,
        content_type: String,
        snippet: String,
    },
}

/// Pure classifier for an external HLS media segment probe (`Range: bytes=0-63`).
/// Returns `true` when the response looks like genuine binary fMP4 or MPEG-TS media,
/// and `false` when intercepted (e.g. Cloudflare HTML "This video has been restricted").
pub fn is_valid_stream_probe_sample(http_status: u16, content_type: &str, bytes: &[u8]) -> bool {
    if http_status != 200 && http_status != 206 {
        return false;
    }
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("text/html") || ct.contains("application/xhtml") {
        return false;
    }
    if bytes.is_empty() {
        return false;
    }
    if let Some(&first) = bytes.iter().find(|b| !b.is_ascii_whitespace())
        && first == b'<'
    {
        return false;
    }
    // MPEG-TS sync byte
    if bytes[0] == 0x47 {
        return true;
    }
    // ISO BMFF / fMP4 box type at bytes 4..8
    if bytes.len() >= 8 {
        let box_type = &bytes[4..8];
        if matches!(
            box_type,
            b"ftyp" | b"styp" | b"moof" | b"sidx" | b"mdat" | b"free" | b"moov"
        ) {
            return true;
        }
    }
    ct.starts_with("video/") || ct.contains("octet-stream") || ct.contains("mp4")
}

#[derive(Debug, Clone)]
pub struct SkaliClient {
    base_url: String,
    api_key: String,
    http: reqwest::Client,
}

#[derive(Debug, Deserialize)]
struct ApiEnvelope<T> {
    data: T,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthMeData {
    pub user: Option<AuthUserInfo>,
    pub site: SiteInfo,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthUserInfo {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub role: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteInfo {
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InitUploadRequest {
    title: String,
    description: String,
    recorded_at: Option<String>,
    duration_sec: f64,
    width: u32,
    height: u32,
    fps: f64,
    size_bytes: u64,
    chapters: Vec<ChapterInput>,
    tags: Vec<String>,
    collection_ids: Vec<String>,
    auto_thumbnails: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_thumbnail: Option<String>,
    has_sprite: bool,
    allow_download: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitUploadResponse {
    video_id: String,
    #[serde(default)]
    supports_download: bool,
    #[serde(default)]
    supports_multipart: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MultipartCreateRequest {
    path: String,
    content_type: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MultipartCreateResponse {
    upload_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MultipartPart {
    part_number: u32,
    etag: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MultipartCompleteRequest {
    path: String,
    upload_id: String,
    parts: Vec<MultipartPart>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MultipartAbortRequest {
    path: String,
    upload_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PresignFileReq {
    path: String,
    size_bytes: u64,
}

#[derive(Debug, Serialize)]
struct PresignRequest {
    files: Vec<PresignFileReq>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresignUrlItem {
    path: String,
    put_url: String,
    content_type: String,
}

#[derive(Debug, Deserialize)]
struct PresignResponse {
    urls: Vec<PresignUrlItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CompleteUploadRequest {
    size_bytes: u64,
    auto_thumbnails: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_thumbnail: Option<String>,
    has_sprite: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteUploadResponse {
    pub admin_edit_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthInfo {
    pub status: String,
    #[serde(default)]
    pub service: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MagicLoginResponse {
    login_url: String,
}

impl SkaliClient {
    pub fn from_instance(inst: &InstanceConfig) -> Result<Self> {
        let mut default_headers = reqwest::header::HeaderMap::new();
        let client_header = format!("desktop/{}", crate::updates::APP_VERSION);
        if let Ok(val) = reqwest::header::HeaderValue::from_str(&client_header) {
            default_headers.insert("x-skali-client", val);
        }
        let http = reqwest::Client::builder()
            .user_agent(format!("Skali/{}", crate::updates::APP_VERSION))
            .default_headers(default_headers)
            .timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            base_url: inst.base_url.trim_end_matches('/').to_string(),
            api_key: inst.api_key.clone(),
            http,
        })
    }

    pub async fn health(&self) -> Result<HealthInfo> {
        let resp = self
            .http
            .get(format!("{}/api/health", self.base_url))
            .send()
            .await
            .context("Could not reach Skali instance")?;
        if !resp.status().is_success() {
            anyhow::bail!("Health check returned HTTP {}", resp.status());
        }
        let env: ApiEnvelope<HealthInfo> = resp.json().await?;
        Ok(env.data)
    }

    pub async fn create_admin_magic_login(&self) -> Result<String> {
        let resp = self
            .http
            .post(format!("{}/api/admin/magic-login", self.base_url))
            .bearer_auth(&self.api_key)
            .send()
            .await
            .context("Could not request admin login link")?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Admin magic login failed ({status}): {body}");
        }
        let env: ApiEnvelope<MagicLoginResponse> = resp.json().await?;
        Ok(env.data.login_url)
    }

    pub async fn test_connection(&self) -> Result<AuthMeData> {
        let resp = self
            .http
            .get(format!("{}/api/auth/me", self.base_url))
            .bearer_auth(&self.api_key)
            .send()
            .await
            .context("Could not reach Skali instance")?;

        if !resp.status().is_success() {
            anyhow::bail!("Server returned HTTP {}", resp.status());
        }
        let env: ApiEnvelope<AuthMeData> = resp.json().await?;
        if env.data.user.is_none() {
            anyhow::bail!("API key rejected or revoked");
        }
        Ok(env.data)
    }

    /// Probes an actual HLS segment through the instance's public URL (`Range: bytes=0-63`)
    /// to detect Cloudflare edge HTML restriction pages before viewers report playback failures.
    pub async fn check_stream_health(&self) -> Result<StreamHealthCheck> {
        let resp = self
            .http
            .get(format!("{}/api/admin/stream-health", self.base_url))
            .bearer_auth(&self.api_key)
            .send()
            .await
            .context("Could not reach /api/admin/stream-health")?;
        if !resp.status().is_success() {
            anyhow::bail!("Stream health endpoint returned HTTP {}", resp.status());
        }
        let env: ApiEnvelope<StreamHealthTarget> = resp.json().await?;
        let target = env.data;
        if target.status != "ready" {
            return Ok(StreamHealthCheck::NoVideos);
        }
        let Some(probe_rel) = target.probe_url else {
            return Ok(StreamHealthCheck::NoVideos);
        };
        let video_id = target.video_id.unwrap_or_default();
        let segment_path = target.segment_path.unwrap_or_default();

        let full_url = if probe_rel.starts_with("http://") || probe_rel.starts_with("https://") {
            probe_rel
        } else {
            format!("{}{}", self.base_url, probe_rel)
        };

        let seg_resp = self
            .http
            .get(&full_url)
            .header(reqwest::header::RANGE, "bytes=0-63")
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send()
            .await
            .context("Could not fetch HLS probe segment")?;

        let http_status = seg_resp.status().as_u16();
        let content_type = seg_resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let bytes = seg_resp.bytes().await.unwrap_or_default();
        let sample = &bytes[..bytes.len().min(64)];

        if is_valid_stream_probe_sample(http_status, &content_type, sample) {
            Ok(StreamHealthCheck::Healthy {
                video_id,
                video_title: target.video_title,
                segment_path,
                http_status,
                content_type,
            })
        } else {
            let snippet = String::from_utf8_lossy(sample)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            Ok(StreamHealthCheck::Restricted {
                video_id,
                video_title: target.video_title,
                segment_path,
                http_status,
                content_type,
                snippet,
            })
        }
    }

    async fn init_upload(&self, req: &InitUploadRequest) -> Result<InitUploadResponse> {
        let resp = self
            .http
            .post(format!("{}/api/uploads/init", self.base_url))
            .bearer_auth(&self.api_key)
            .json(req)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Upload init failed ({status}): {body}");
        }
        let env: ApiEnvelope<InitUploadResponse> = resp.json().await?;
        Ok(env.data)
    }

    async fn presign_batch(
        &self,
        video_id: &str,
        files: Vec<PresignFileReq>,
    ) -> Result<Vec<PresignUrlItem>> {
        let resp = self
            .http
            .post(format!("{}/api/uploads/{video_id}/presign", self.base_url))
            .bearer_auth(&self.api_key)
            .json(&PresignRequest { files })
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Presign failed ({status}): {body}");
        }
        let env: ApiEnvelope<PresignResponse> = resp.json().await?;
        Ok(env.data.urls)
    }

    async fn complete_upload(
        &self,
        video_id: &str,
        req: &CompleteUploadRequest,
    ) -> Result<CompleteUploadResponse> {
        let resp = self
            .http
            .post(format!("{}/api/uploads/{video_id}/complete", self.base_url))
            .bearer_auth(&self.api_key)
            .json(req)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Complete upload failed ({status}): {body}");
        }
        let env: ApiEnvelope<CompleteUploadResponse> = resp.json().await?;
        Ok(env.data)
    }

    async fn put_file_with_retry(
        &self,
        put_url: &str,
        content_type: &str,
        file_path: &Path,
    ) -> Result<()> {
        let bytes = tokio::fs::read(file_path)
            .await
            .with_context(|| format!("Failed reading {}", file_path.display()))?;

        let mut attempt = 0;
        loop {
            attempt += 1;
            let res = self
                .http
                .put(put_url)
                .header("Content-Type", content_type)
                .body(bytes.clone())
                .send()
                .await;

            match res {
                Ok(resp) if resp.status().is_success() => return Ok(()),
                Ok(resp) if attempt >= 4 || resp.status().is_client_error() => {
                    let status = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    tracing::warn!(
                        file = %file_path.display(),
                        attempt = attempt,
                        status = %status,
                        "PUT file failed permanently"
                    );
                    anyhow::bail!("PUT failed ({status}): {body}");
                }
                Ok(resp) => {
                    let status = resp.status();
                    let backoff_ms = 400 * (1u64 << (attempt - 1));
                    tracing::warn!(
                        file = %file_path.display(),
                        attempt = attempt,
                        status = %status,
                        backoff_ms = backoff_ms,
                        "PUT file returned server error; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
                Err(err) if attempt >= 4 => {
                    tracing::warn!(
                        file = %file_path.display(),
                        attempt = attempt,
                        error = %err,
                        "PUT file failed after max retries"
                    );
                    return Err(err.into());
                }
                Err(err) => {
                    let backoff_ms = 400 * (1u64 << (attempt - 1));
                    tracing::warn!(
                        file = %file_path.display(),
                        attempt = attempt,
                        error = %err,
                        backoff_ms = backoff_ms,
                        "PUT file network error; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
            }
        }
    }

    async fn create_multipart(
        &self,
        video_id: &str,
        rel_path: &str,
        content_type: &str,
    ) -> Result<String> {
        let resp = self
            .http
            .post(format!(
                "{}/api/uploads/{video_id}/multipart/create",
                self.base_url
            ))
            .bearer_auth(&self.api_key)
            .json(&MultipartCreateRequest {
                path: rel_path.to_string(),
                content_type: content_type.to_string(),
            })
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Multipart create failed ({status}): {body}");
        }
        let env: ApiEnvelope<MultipartCreateResponse> = resp.json().await?;
        Ok(env.data.upload_id)
    }

    async fn upload_multipart_part_with_retry(
        &self,
        video_id: &str,
        rel_path: &str,
        upload_id: &str,
        part_number: u32,
        chunk: Vec<u8>,
    ) -> Result<MultipartPart> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let res = self
                .http
                .put(format!(
                    "{}/api/uploads/{video_id}/multipart/part",
                    self.base_url
                ))
                .bearer_auth(&self.api_key)
                .query(&[
                    ("path", rel_path),
                    ("uploadId", upload_id),
                    ("partNumber", &part_number.to_string()),
                ])
                .header("Content-Type", "application/octet-stream")
                .timeout(Duration::from_secs(300))
                .body(chunk.clone())
                .send()
                .await;

            match res {
                Ok(resp) if resp.status().is_success() => {
                    let env: ApiEnvelope<MultipartPart> = resp.json().await?;
                    return Ok(env.data);
                }
                Ok(resp) if attempt >= 4 || resp.status().is_client_error() => {
                    let status = resp.status();
                    let body = resp.text().await.unwrap_or_default();
                    tracing::warn!(
                        video_id = %video_id,
                        path = %rel_path,
                        part = part_number,
                        attempt = attempt,
                        status = %status,
                        "Multipart part failed permanently"
                    );
                    anyhow::bail!("Multipart part {part_number} failed ({status}): {body}");
                }
                Ok(resp) => {
                    let status = resp.status();
                    let backoff_ms = 500 * (1u64 << (attempt - 1));
                    tracing::warn!(
                        video_id = %video_id,
                        path = %rel_path,
                        part = part_number,
                        attempt = attempt,
                        status = %status,
                        backoff_ms = backoff_ms,
                        "Multipart part returned server error; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
                Err(err) if attempt >= 4 => {
                    tracing::warn!(
                        video_id = %video_id,
                        path = %rel_path,
                        part = part_number,
                        attempt = attempt,
                        error = %err,
                        "Multipart part failed after max retries"
                    );
                    return Err(err.into());
                }
                Err(err) => {
                    let backoff_ms = 500 * (1u64 << (attempt - 1));
                    tracing::warn!(
                        video_id = %video_id,
                        path = %rel_path,
                        part = part_number,
                        attempt = attempt,
                        error = %err,
                        backoff_ms = backoff_ms,
                        "Multipart part network error; retrying"
                    );
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                }
            }
        }
    }

    async fn complete_multipart(
        &self,
        video_id: &str,
        rel_path: &str,
        upload_id: &str,
        parts: Vec<MultipartPart>,
    ) -> Result<()> {
        let resp = self
            .http
            .post(format!(
                "{}/api/uploads/{video_id}/multipart/complete",
                self.base_url
            ))
            .bearer_auth(&self.api_key)
            .json(&MultipartCompleteRequest {
                path: rel_path.to_string(),
                upload_id: upload_id.to_string(),
                parts,
            })
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Multipart complete failed ({status}): {body}");
        }
        Ok(())
    }

    async fn abort_multipart(&self, video_id: &str, rel_path: &str, upload_id: &str) {
        let _ = self
            .http
            .post(format!(
                "{}/api/uploads/{video_id}/multipart/abort",
                self.base_url
            ))
            .bearer_auth(&self.api_key)
            .json(&MultipartAbortRequest {
                path: rel_path.to_string(),
                upload_id: upload_id.to_string(),
            })
            .send()
            .await;
    }

    async fn upload_file_multipart<P>(
        &self,
        video_id: &str,
        rel_path: &str,
        file_path: &Path,
        part_concurrency: usize,
        mut on_part_bytes: P,
    ) -> Result<usize>
    where
        P: FnMut(u64),
    {
        let content_type = guess_content_type(rel_path);
        let upload_id = self
            .create_multipart(video_id, rel_path, content_type)
            .await?;

        let max_in_flight = part_concurrency.clamp(1, 3);
        let upload_res: Result<Vec<MultipartPart>> = async {
            let mut file = tokio::fs::File::open(file_path)
                .await
                .with_context(|| format!("Failed opening {}", file_path.display()))?;
            let mut parts = Vec::new();
            let mut in_flight = FuturesUnordered::new();
            let mut next_part_number: u32 = 1;
            let mut eof = false;

            loop {
                while !eof && in_flight.len() < max_in_flight {
                    let mut chunk = Vec::with_capacity(MULTIPART_PART_SIZE_BYTES);
                    let mut reader = (&mut file).take(MULTIPART_PART_SIZE_BYTES as u64);
                    let n = reader.read_to_end(&mut chunk).await?;
                    if n == 0 {
                        eof = true;
                        break;
                    }
                    let part_number = next_part_number;
                    next_part_number += 1;
                    let uid = upload_id.as_str();
                    in_flight.push(async move {
                        let part = self
                            .upload_multipart_part_with_retry(
                                video_id,
                                rel_path,
                                uid,
                                part_number,
                                chunk,
                            )
                            .await?;
                        Ok::<(MultipartPart, u64), anyhow::Error>((part, n as u64))
                    });
                }

                match in_flight.next().await {
                    Some(Ok((part, bytes))) => {
                        parts.push(part);
                        on_part_bytes(bytes);
                    }
                    Some(Err(err)) => {
                        in_flight.clear();
                        return Err(err);
                    }
                    None => break,
                }
            }

            if parts.is_empty() {
                anyhow::bail!("Cannot multipart-upload empty file {}", file_path.display());
            }
            parts.sort_by_key(|p| p.part_number);
            Ok(parts)
        }
        .await;

        match upload_res {
            Ok(parts) => {
                let part_count = parts.len();
                if let Err(err) = self
                    .complete_multipart(video_id, rel_path, &upload_id, parts)
                    .await
                {
                    self.abort_multipart(video_id, rel_path, &upload_id).await;
                    return Err(err);
                }
                tracing::info!(
                    video_id = %video_id,
                    path = %rel_path,
                    parts = part_count,
                    "Completed R2 multipart upload"
                );
                Ok(part_count)
            }
            Err(err) => {
                self.abort_multipart(video_id, rel_path, &upload_id).await;
                Err(err)
            }
        }
    }
}

fn guess_content_type(rel_path: &str) -> &'static str {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".mp4") {
        "video/mp4"
    } else if lower.ends_with(".m4s") {
        "video/iso.segment"
    } else if lower.ends_with(".m3u8") {
        "application/vnd.apple.mpegurl"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".vtt") {
        "text/vtt; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

/// Executes (or resumes) a single `PublishJob`: optional YouTube download -> probe
/// -> encode (skipped if already encoded) -> init upload (skipped if resuming)
/// -> parallel batched presigned PUTs -> complete -> cleanup.
pub async fn run_publish_job<F>(
    job: &mut PublishJob,
    bins: &FfmpegBins,
    ytdlp: Option<&YtdlpBin>,
    instance: &InstanceConfig,
    hw_pref: HwAccelPreference,
    concurrency: usize,
    mut on_event: F,
) -> Result<String>
where
    F: FnMut(PublishEvent),
{
    let job_id = job.id.clone();

    // Step 0: If this is a YouTube import job and source isn't downloaded yet, fetch via yt-dlp
    if let Some(yt_src) = job.youtube_source.clone()
        && (job.source_path.as_os_str().is_empty() || !job.source_path.exists())
    {
        let ytdlp_bin = ytdlp.context(
            "yt-dlp not found. Install yt-dlp or download it from Settings before importing from YouTube.",
        )?;
        job.status = JobStatus::Downloading;
        let source_dir = job.work_dir.join("_source");
        let dl = download_youtube_video(ytdlp_bin, bins, &yt_src, &source_dir, |p| {
            on_event(PublishEvent::DownloadProgress {
                job_id: job_id.clone(),
                percent: p.percent,
                speed: p.speed,
                stage: p.stage,
            });
        })
        .await?;

        job.source_path = dl.video_path;
        if let Some(yt) = job.youtube_source.as_mut()
            && dl.is_unlisted
        {
            yt.was_unlisted = true;
        }
        merge_import_metadata(&mut job.metadata, dl.metadata);

        // Convert YouTube cover thumbnail to WebP so it becomes the default Skali cover
        if let Some(thumb_src) = dl.thumbnail_path {
            let dest_thumb = job.work_dir.join("thumbs").join("cover.webp");
            if let Err(err) = convert_thumbnail_to_webp(bins, &thumb_src, &dest_thumb).await {
                tracing::warn!("Could not convert YouTube thumbnail: {err}");
            } else {
                job.preferred_thumbnail = Some("thumbs/cover.webp".to_string());
            }
        }
        on_event(PublishEvent::JobCheckpointed(Box::new(job.clone())));
    }

    let job_started = Instant::now();

    let probe: MediaProbe = probe_media(bins, &job.source_path)?;
    let default_title = job
        .source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .to_string();

    let title = job
        .metadata
        .title
        .clone()
        .or_else(|| probe.title.clone())
        .unwrap_or(default_title);

    on_event(PublishEvent::Probed {
        job_id: job_id.clone(),
        title: title.clone(),
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
    });

    // Step 1: Encode if master playlist does not yet exist in work_dir
    let master_path = job.work_dir.join("hls").join("master.m3u8");
    if !master_path.exists() {
        job.status = JobStatus::Encoding;
        let encode_started = Instant::now();
        let encoder = match hw_pref {
            HwAccelPreference::CpuOnly => HwEncoder::Cpu,
            HwAccelPreference::Auto => *detect_hw_encoders(bins).first().unwrap_or(&HwEncoder::Cpu),
        };
        let plan = EncodePlan::from_probe(&probe, job.preset, encoder);
        tracing::info!(
            job_id = %job_id,
            title = %title,
            encoder = %plan.encoder.label(),
            renditions = plan.renditions.len(),
            src_w = probe.width,
            src_h = probe.height,
            allow_download = job.metadata.allow_download,
            "Starting HLS encoding"
        );
        let enc_out = encode_video_package(
            bins,
            &job.source_path,
            &job.work_dir,
            &probe,
            &plan,
            job.metadata.allow_download,
            |p| {
                on_event(PublishEvent::EncodeProgress {
                    job_id: job_id.clone(),
                    percent: p.percent,
                    speed: p.speed,
                    stage: p.stage,
                });
            },
        )
        .await?;

        job.auto_thumbnails = enc_out.auto_thumbnails;
        job.has_sprite = enc_out.has_sprite;
        job.total_size_bytes = enc_out.total_size_bytes;
        tracing::info!(
            job_id = %job_id,
            elapsed_sec = encode_started.elapsed().as_secs(),
            total_size_bytes = job.total_size_bytes,
            has_download = enc_out.has_download,
            has_sprite = job.has_sprite,
            "Encoding finished"
        );
    } else {
        tracing::info!(
            job_id = %job_id,
            "Skipping encoding: existing HLS package found in work_dir"
        );
    }

    // Pre-generate 1200x630 OpenGraph JPEG card (`thumbs/og.jpg`) from the cover thumbnail + title
    let og_path = job.work_dir.join("thumbs").join("og.jpg");
    if !og_path.exists() {
        let cover_rel = job.preferred_thumbnail.clone().or_else(|| {
            if job.auto_thumbnails.is_empty() {
                None
            } else {
                Some(job.auto_thumbnails[job.auto_thumbnails.len() / 2].clone())
            }
        });
        if let Some(rel) = cover_rel {
            let cover_abs = job.work_dir.join(&rel);
            if cover_abs.exists() {
                let temp_dir = job.work_dir.join("_source");
                if let Err(err) =
                    generate_og_card(bins, &cover_abs, &title, &temp_dir, &og_path).await
                {
                    tracing::warn!("Could not generate OG card: {err}");
                }
            }
        }
    }

    // Step 2: Init upload on Skali server if not already created
    job.status = JobStatus::Uploading;
    on_event(PublishEvent::JobCheckpointed(Box::new(job.clone())));
    let client = Arc::new(SkaliClient::from_instance(instance)?);

    let video_id = match &job.remote_video_id {
        Some(existing) => {
            tracing::info!(
                job_id = %job_id,
                video_id = %existing,
                already_uploaded = job.uploaded_files.len(),
                "Resuming upload for existing remote video"
            );
            existing.clone()
        }
        None => {
            let chapters: Vec<ChapterInput> = if !job.metadata.chapters.is_empty() {
                job.metadata.chapters.clone()
            } else {
                probe
                    .chapters
                    .iter()
                    .map(|c| ChapterInput {
                        start_sec: c.start_sec,
                        title: c.title.clone(),
                    })
                    .collect()
            };

            let init_req = InitUploadRequest {
                title,
                description: job.metadata.description.clone().unwrap_or_default(),
                recorded_at: job
                    .metadata
                    .recorded_at
                    .clone()
                    .or(probe.recorded_at.clone()),
                duration_sec: probe.duration_sec,
                width: probe.width,
                height: probe.height,
                fps: probe.fps,
                size_bytes: job.total_size_bytes,
                chapters,
                tags: job.metadata.tags.clone(),
                collection_ids: job.metadata.collection_ids.clone(),
                auto_thumbnails: job.auto_thumbnails.clone(),
                preferred_thumbnail: job.preferred_thumbnail.clone(),
                has_sprite: job.has_sprite,
                allow_download: job.metadata.allow_download,
            };
            let init_res = client.init_upload(&init_req).await?;
            job.remote_video_id = Some(init_res.video_id.clone());
            job.supports_download = init_res.supports_download;
            job.supports_multipart = init_res.supports_multipart;
            tracing::info!(
                job_id = %job_id,
                video_id = %init_res.video_id,
                supports_download = init_res.supports_download,
                supports_multipart = init_res.supports_multipart,
                allow_download = job.metadata.allow_download,
                "Upload initialized on server"
            );
            on_event(PublishEvent::JobCheckpointed(Box::new(job.clone())));
            init_res.video_id
        }
    };

    // Step 3: Collect all generated files & skip already uploaded ones (resumable!)
    let mut all_files = list_package_files(&job.work_dir)?;
    if !job.metadata.allow_download || !job.supports_download {
        let skipped = all_files
            .iter()
            .filter(|(rel, _, _)| rel.starts_with("download/"))
            .count();
        if skipped > 0 {
            if !job.metadata.allow_download {
                tracing::info!("Download disabled for this job; skipping download/ artifacts");
            } else {
                tracing::info!(
                    "Server does not support download/video.mp4 yet; skipping MP4 download upload"
                );
            }
            all_files.retain(|(rel, _, _)| !rel.starts_with("download/"));
        }
    }
    let total_files = all_files.len();
    let total_bytes: u64 = all_files.iter().map(|(_, _, sz)| *sz).sum();

    let already_bytes: u64 = all_files
        .iter()
        .filter(|(rel, _, _)| job.uploaded_files.contains(rel))
        .map(|(_, _, sz)| *sz)
        .sum();

    let pending: Vec<(String, PathBuf, u64)> = all_files
        .into_iter()
        .filter(|(rel, _, _)| !job.uploaded_files.contains(rel))
        .collect();

    let (large_pending, small_pending): (Vec<_>, Vec<_>) = pending
        .into_iter()
        .partition(|(_, _, sz)| job.supports_multipart && *sz > MULTIPART_THRESHOLD_BYTES);

    let mut uploaded_count = job.uploaded_files.len();
    let mut uploaded_bytes = already_bytes;

    // Emit initial upload progress immediately so UI switches to byte counter right away
    on_event(PublishEvent::UploadProgress {
        job_id: job_id.clone(),
        uploaded_files: uploaded_count,
        total_files,
        uploaded_bytes,
        total_bytes,
    });

    // Process small files in presign batches of 50, streaming progress as each file completes
    if !small_pending.is_empty() {
        let small_bytes: u64 = small_pending.iter().map(|(_, _, sz)| *sz).sum();
        let small_started = Instant::now();
        tracing::info!(
            job_id = %job_id,
            video_id = %video_id,
            files = small_pending.len(),
            bytes = small_bytes,
            "Starting small-files upload phase"
        );

        for chunk in small_pending.chunks(50) {
            let req_files: Vec<PresignFileReq> = chunk
                .iter()
                .map(|(rel, _, sz)| PresignFileReq {
                    path: rel.clone(),
                    size_bytes: *sz,
                })
                .collect();

            let signed = client.presign_batch(&video_id, req_files).await?;
            let tasks: Vec<(PresignUrlItem, PathBuf, u64)> = signed
                .into_iter()
                .filter_map(|item| {
                    chunk
                        .iter()
                        .find(|(rel, _, _)| rel == &item.path)
                        .map(|(_, abs, sz)| (item, abs.clone(), *sz))
                })
                .collect();

            let mut batch_stream = stream::iter(tasks)
                .map(|(item, abs_path, size)| {
                    let c = Arc::clone(&client);
                    async move {
                        c.put_file_with_retry(&item.put_url, &item.content_type, &abs_path)
                            .await?;
                        Ok::<(String, u64), anyhow::Error>((item.path, size))
                    }
                })
                .buffer_unordered(concurrency.clamp(1, 16));

            let mut batch_err: Option<anyhow::Error> = None;
            let mut batch_completed_any = false;
            while let Some(res) = batch_stream.next().await {
                match res {
                    Ok((rel, sz)) => {
                        uploaded_count += 1;
                        uploaded_bytes += sz;
                        job.uploaded_files.insert(rel);
                        batch_completed_any = true;
                        on_event(PublishEvent::UploadProgress {
                            job_id: job_id.clone(),
                            uploaded_files: uploaded_count,
                            total_files,
                            uploaded_bytes,
                            total_bytes,
                        });
                    }
                    Err(err) => {
                        if batch_err.is_none() {
                            batch_err = Some(err);
                        }
                    }
                }
            }

            if batch_completed_any {
                on_event(PublishEvent::JobCheckpointed(Box::new(job.clone())));
            }
            if let Some(err) = batch_err {
                return Err(err);
            }
        }

        tracing::info!(
            job_id = %job_id,
            video_id = %video_id,
            files = small_pending.len(),
            bytes = small_bytes,
            elapsed_sec = small_started.elapsed().as_secs(),
            "Finished small-files upload phase"
        );
    }

    // Upload large files (> 20 MiB) via chunked R2 multipart upload with bounded parallel parts
    if !large_pending.is_empty() {
        let large_bytes: u64 = large_pending.iter().map(|(_, _, sz)| *sz).sum();
        let part_concurrency = concurrency.clamp(1, 3);
        tracing::info!(
            job_id = %job_id,
            video_id = %video_id,
            files = large_pending.len(),
            bytes = large_bytes,
            part_concurrency = part_concurrency,
            "Starting multipart upload phase"
        );

        for (rel, abs_path, sz) in large_pending {
            let file_started = Instant::now();
            tracing::info!(
                job_id = %job_id,
                video_id = %video_id,
                path = %rel,
                size_bytes = sz,
                "Starting multipart file upload"
            );
            let mut current_uploaded_bytes = uploaded_bytes;
            let parts_uploaded = client
                .upload_file_multipart(&video_id, &rel, &abs_path, part_concurrency, |delta| {
                    current_uploaded_bytes += delta;
                    on_event(PublishEvent::UploadProgress {
                        job_id: job_id.clone(),
                        uploaded_files: uploaded_count,
                        total_files,
                        uploaded_bytes: current_uploaded_bytes,
                        total_bytes,
                    });
                })
                .await?;

            uploaded_count += 1;
            uploaded_bytes = current_uploaded_bytes;
            job.uploaded_files.insert(rel.clone());
            tracing::info!(
                job_id = %job_id,
                video_id = %video_id,
                path = %rel,
                size_bytes = sz,
                parts = parts_uploaded,
                elapsed_sec = file_started.elapsed().as_secs(),
                "Finished multipart file upload"
            );
            on_event(PublishEvent::UploadProgress {
                job_id: job_id.clone(),
                uploaded_files: uploaded_count,
                total_files,
                uploaded_bytes,
                total_bytes,
            });
            on_event(PublishEvent::JobCheckpointed(Box::new(job.clone())));
        }
    }

    // Step 4: Finalize upload
    tracing::info!(
        job_id = %job_id,
        video_id = %video_id,
        total_files = total_files,
        total_bytes = total_bytes,
        "Finalizing video upload on server"
    );
    let complete = client
        .complete_upload(
            &video_id,
            &CompleteUploadRequest {
                size_bytes: total_bytes,
                auto_thumbnails: job.auto_thumbnails.clone(),
                preferred_thumbnail: job.preferred_thumbnail.clone(),
                has_sprite: job.has_sprite,
            },
        )
        .await?;

    job.status = JobStatus::Completed;
    job.admin_edit_url = Some(complete.admin_edit_url.clone());
    job.last_error = None;
    tracing::info!(
        job_id = %job_id,
        video_id = %video_id,
        total_bytes = total_bytes,
        elapsed_sec = job_started.elapsed().as_secs(),
        "Upload completed cleanly"
    );

    // Record YouTube ID in persistent history so repeated channel scans know it's done
    if let Some(yt_src) = &job.youtube_source
        && let Ok(mut hist) = YoutubeHistory::load()
    {
        hist.mark_imported(&yt_src.video_id, &video_id);
        let _ = hist.save();
    }

    // Clean temporary downloaded & encoded files once confirmed in R2
    let _ = fs::remove_dir_all(&job.work_dir);

    on_event(PublishEvent::Completed {
        job_id,
        video_id,
        admin_edit_url: complete.admin_edit_url.clone(),
    });

    Ok(complete.admin_edit_url)
}

fn merge_import_metadata(target: &mut ImportMetadata, extracted: ImportMetadata) {
    if extracted.title.is_some() {
        target.title = extracted.title;
    }
    if target
        .description
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
        && extracted.description.is_some()
    {
        target.description = extracted.description;
    }
    if target.recorded_at.is_none() && extracted.recorded_at.is_some() {
        target.recorded_at = extracted.recorded_at;
    }
    if target.tags.is_empty() && !extracted.tags.is_empty() {
        target.tags = extracted.tags;
    }
    if target.chapters.is_empty() && !extracted.chapters.is_empty() {
        target.chapters = extracted.chapters;
    }
}

fn list_package_files(work_dir: &Path) -> Result<Vec<(String, PathBuf, u64)>> {
    let mut files = Vec::new();
    // Collect the 4 uploadable package subdirs (excludes `_source/` staging files)
    for subdir in ["hls", "download", "thumbs", "sprite"] {
        let dir = work_dir.join(subdir);
        if !dir.exists() {
            continue;
        }
        for entry in walkdir::WalkDir::new(&dir)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let abs = entry.path().to_path_buf();
            let rel = abs
                .strip_prefix(work_dir)?
                .to_string_lossy()
                .replace('\\', "/");
            let size = entry.metadata()?.len();
            files.push((rel, abs, size));
        }
    }
    // Upload playlists last so segments exist before master.m3u8 appears
    files.sort_by_key(|(rel, _, _)| (rel.ends_with(".m3u8"), rel.clone()));
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_persists_and_reloads_cleanly() {
        let dir = std::env::temp_dir().join(format!("skali-q-test-{}", Uuid::new_v4()));
        let qpath = dir.join("queue.json");
        let mut q = PublishQueue::default();
        q.jobs.push(PublishJob {
            id: "job-1".into(),
            source_path: PathBuf::from("/tmp/demo.mp4"),
            youtube_source: None,
            instance_name: "prod".into(),
            preset: EncodePreset::Auto4k,
            metadata: ImportMetadata::default(),
            status: JobStatus::Uploading,
            work_dir: dir.join("work"),
            remote_video_id: Some("vid123".into()),
            uploaded_files: HashSet::from(["hls/v0/seg_00001.m4s".into()]),
            auto_thumbnails: vec!["thumbs/auto_0.webp".into()],
            preferred_thumbnail: Some("thumbs/cover.webp".into()),
            has_sprite: true,
            total_size_bytes: 4096,
            supports_download: true,
            supports_multipart: true,
            admin_edit_url: None,
            last_error: None,
        });
        q.save_to(&qpath).unwrap();
        let loaded = PublishQueue::load_from(&qpath).unwrap();
        assert_eq!(loaded.jobs.len(), 1);
        assert!(
            loaded.jobs[0]
                .uploaded_files
                .contains("hls/v0/seg_00001.m4s")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_stream_probe_samples_accurately() {
        let fmp4_styp = b"\x00\x00\x00\x18stypmsdh\x00\x00\x00\x00msdhmsix";
        assert!(is_valid_stream_probe_sample(
            206,
            "video/iso.segment",
            fmp4_styp
        ));

        let fmp4_ftyp = b"\x00\x00\x00\x1cftypisom\x00\x00\x02\x00isomiso2";
        assert!(is_valid_stream_probe_sample(200, "video/mp4", fmp4_ftyp));

        let mpeg_ts = b"\x47\x40\x00\x10\x00\x00\xb0\x0d";
        assert!(is_valid_stream_probe_sample(206, "video/mp2t", mpeg_ts));

        let cf_html = b"<!DOCTYPE html><html><body>This video has been restricted</body></html>";
        assert!(!is_valid_stream_probe_sample(
            200,
            "text/html; charset=utf-8",
            cf_html
        ));
        // Even if Content-Type is misleading, HTML markup is rejected
        assert!(!is_valid_stream_probe_sample(
            200,
            "application/octet-stream",
            cf_html
        ));
        assert!(!is_valid_stream_probe_sample(
            403,
            "video/iso.segment",
            fmp4_styp
        ));
        assert!(!is_valid_stream_probe_sample(200, "video/mp4", b""));
    }
}
