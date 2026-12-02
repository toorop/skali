use anyhow::{Context, Result};
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::config::{AppConfig, InstanceConfig};
use crate::encode::{EncodePlan, EncodePreset, HwAccelPreference, encode_video_package};
use crate::ffmpeg::{FfmpegBins, HwEncoder, MediaProbe, detect_hw_encoders, probe_media};
use crate::import::{ChapterInput, ImportMetadata};

#[derive(Debug, Clone)]
pub enum PublishEvent {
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
    Encoding,
    Uploading,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishJob {
    pub id: String,
    pub source_path: PathBuf,
    pub instance_name: String,
    pub preset: EncodePreset,
    pub metadata: ImportMetadata,
    pub status: JobStatus,
    pub work_dir: PathBuf,
    pub remote_video_id: Option<String>,
    pub uploaded_files: HashSet<String>,
    pub auto_thumbnails: Vec<String>,
    pub has_sprite: bool,
    pub total_size_bytes: u64,
    pub admin_edit_url: Option<String>,
    pub last_error: Option<String>,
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
            instance_name,
            preset,
            metadata,
            status: JobStatus::Pending,
            work_dir,
            remote_video_id: None,
            uploaded_files: HashSet::new(),
            auto_thumbnails: Vec::new(),
            has_sprite: false,
            total_size_bytes: 0,
            admin_edit_url: None,
            last_error: None,
        })
    }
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
    has_sprite: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitUploadResponse {
    video_id: String,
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
    has_sprite: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteUploadResponse {
    pub admin_edit_url: String,
}

impl SkaliClient {
    pub fn from_instance(inst: &InstanceConfig) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent("skali-client/0.1")
            .timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            base_url: inst.base_url.trim_end_matches('/').to_string(),
            api_key: inst.api_key.clone(),
            http,
        })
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
                    anyhow::bail!("PUT failed ({status}): {body}");
                }
                Err(err) if attempt >= 4 => return Err(err.into()),
                _ => {
                    tokio::time::sleep(Duration::from_millis(400 * (1 << (attempt - 1)))).await;
                }
            }
        }
    }
}

/// Executes (or resumes) a single `PublishJob`: probe -> encode (skipped if already encoded)
/// -> init upload (skipped if resuming) -> parallel batched presigned PUTs -> complete -> cleanup.
pub async fn run_publish_job<F>(
    job: &mut PublishJob,
    bins: &FfmpegBins,
    instance: &InstanceConfig,
    hw_pref: HwAccelPreference,
    concurrency: usize,
    mut on_event: F,
) -> Result<String>
where
    F: FnMut(PublishEvent),
{
    let job_id = job.id.clone();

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
        let encoder = match hw_pref {
            HwAccelPreference::CpuOnly => HwEncoder::Cpu,
            HwAccelPreference::Auto => *detect_hw_encoders(bins).first().unwrap_or(&HwEncoder::Cpu),
        };
        let plan = EncodePlan::from_probe(&probe, job.preset, encoder);
        let enc_out =
            encode_video_package(bins, &job.source_path, &job.work_dir, &probe, &plan, |p| {
                on_event(PublishEvent::EncodeProgress {
                    job_id: job_id.clone(),
                    percent: p.percent,
                    speed: p.speed,
                    stage: p.stage,
                });
            })
            .await?;

        job.auto_thumbnails = enc_out.auto_thumbnails;
        job.has_sprite = enc_out.has_sprite;
        job.total_size_bytes = enc_out.total_size_bytes;
    }

    // Step 2: Init upload on Skali server if not already created
    job.status = JobStatus::Uploading;
    let client = Arc::new(SkaliClient::from_instance(instance)?);

    let video_id = match &job.remote_video_id {
        Some(existing) => existing.clone(),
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
                has_sprite: job.has_sprite,
            };
            let init_res = client.init_upload(&init_req).await?;
            job.remote_video_id = Some(init_res.video_id.clone());
            init_res.video_id
        }
    };

    // Step 3: Collect all generated files & skip already uploaded ones (resumable!)
    let all_files = list_package_files(&job.work_dir)?;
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

    let uploaded_count = Arc::new(Mutex::new(job.uploaded_files.len()));
    let uploaded_bytes = Arc::new(Mutex::new(already_bytes));
    let completed_paths = Arc::new(Mutex::new(Vec::<String>::new()));

    // Process in presign batches of 50 files
    for chunk in pending.chunks(50) {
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

        let results: Vec<Result<(String, u64)>> = stream::iter(tasks)
            .map(|(item, abs_path, size)| {
                let c = Arc::clone(&client);
                async move {
                    c.put_file_with_retry(&item.put_url, &item.content_type, &abs_path)
                        .await?;
                    Ok((item.path, size))
                }
            })
            .buffer_unordered(concurrency.clamp(1, 16))
            .collect()
            .await;

        for r in results {
            let (rel, sz) = r?;
            {
                let mut uc = uploaded_count.lock().await;
                let mut ub = uploaded_bytes.lock().await;
                *uc += 1;
                *ub += sz;
                completed_paths.lock().await.push(rel.clone());
                job.uploaded_files.insert(rel);
                on_event(PublishEvent::UploadProgress {
                    job_id: job_id.clone(),
                    uploaded_files: *uc,
                    total_files,
                    uploaded_bytes: *ub,
                    total_bytes,
                });
            }
        }
    }

    // Step 4: Finalize upload
    let complete = client
        .complete_upload(
            &video_id,
            &CompleteUploadRequest {
                size_bytes: total_bytes,
                auto_thumbnails: job.auto_thumbnails.clone(),
                has_sprite: job.has_sprite,
            },
        )
        .await?;

    job.status = JobStatus::Completed;
    job.admin_edit_url = Some(complete.admin_edit_url.clone());
    job.last_error = None;

    // Clean temporary encoded files once confirmed in R2
    let _ = fs::remove_dir_all(&job.work_dir);

    on_event(PublishEvent::Completed {
        job_id,
        video_id,
        admin_edit_url: complete.admin_edit_url.clone(),
    });

    Ok(complete.admin_edit_url)
}

fn list_package_files(work_dir: &Path) -> Result<Vec<(String, PathBuf, u64)>> {
    let mut files = Vec::new();
    for entry in walkdir::WalkDir::new(work_dir)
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
            instance_name: "prod".into(),
            preset: EncodePreset::Auto4k,
            metadata: ImportMetadata::default(),
            status: JobStatus::Uploading,
            work_dir: dir.join("work"),
            remote_video_id: Some("vid123".into()),
            uploaded_files: HashSet::from(["hls/v0/seg_00001.m4s".into()]),
            auto_thumbnails: vec!["thumbs/auto_0.webp".into()],
            has_sprite: true,
            total_size_bytes: 4096,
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
}
