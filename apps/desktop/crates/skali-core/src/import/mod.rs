pub mod youtube;

pub use youtube::{
    YoutubeCatalog, YoutubeCatalogItem, YoutubeCookieSource, YoutubeDownloadOutput,
    YoutubeDownloadProgress, YoutubeHistory, YoutubeJobSource, YtdlpBin, YtdlpSource,
    YtdlpUpdateInfo, check_ytdlp_update, convert_thumbnail_to_webp, download_managed_ytdlp,
    download_youtube_video, fetch_youtube_catalog, locate_ytdlp,
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterInput {
    pub start_sec: f64,
    pub title: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMetadata {
    pub title: Option<String>,
    pub description: Option<String>,
    pub recorded_at: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub chapters: Vec<ChapterInput>,
    #[serde(default)]
    pub collection_ids: Vec<String>,
    #[serde(default)]
    pub allow_download: bool,
}

#[derive(Debug, Clone)]
pub struct SourceItem {
    pub video_path: PathBuf,
    pub metadata: ImportMetadata,
}

/// Extensible source abstraction for V1 local files and V1.5/V2 importers
/// (selective `yt-dlp` import, Google Takeout archive, generic JSON sidecars).
pub trait VideoSource {
    fn discover(&self) -> Result<Vec<SourceItem>>;
}

pub struct LocalFileSource {
    pub files: Vec<PathBuf>,
    pub sidecar_metadata: Option<PathBuf>,
}

impl LocalFileSource {
    pub fn from_files(files: Vec<PathBuf>) -> Self {
        Self {
            files,
            sidecar_metadata: None,
        }
    }

    pub fn load_metadata_file(path: &Path) -> Result<ImportMetadata> {
        let raw = fs::read_to_string(path)?;
        let meta: ImportMetadata = serde_json::from_str(&raw)?;
        Ok(meta)
    }
}

impl VideoSource for LocalFileSource {
    fn discover(&self) -> Result<Vec<SourceItem>> {
        let shared_meta = match &self.sidecar_metadata {
            Some(path) => Some(Self::load_metadata_file(path)?),
            None => None,
        };

        let mut items = Vec::with_capacity(self.files.len());
        for path in &self.files {
            let meta = if let Some(m) = &shared_meta {
                m.clone()
            } else {
                // Auto-detect optional `<video>.skali.json` sidecar if present
                let sidecar = path.with_extension("skali.json");
                if sidecar.exists() {
                    Self::load_metadata_file(&sidecar).unwrap_or_default()
                } else {
                    ImportMetadata::default()
                }
            };
            items.push(SourceItem {
                video_path: path.clone(),
                metadata: meta,
            });
        }
        Ok(items)
    }
}
