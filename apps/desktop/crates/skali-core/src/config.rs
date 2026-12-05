use anyhow::{Context, Result};
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use crate::encode::{EncodePreset, HwAccelPreference};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Fr,
    En,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CloudflareDeploymentMeta {
    pub account_id: String,
    pub script_name: String,
    pub d1_database_id: String,
    pub d1_database_name: String,
    pub r2_bucket_name: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub custom_domain: Option<String>,
    #[serde(default)]
    pub admin_email: String,
    #[serde(default)]
    pub email_from: Option<String>,
    #[serde(default)]
    pub site_name: String,
    #[serde(default)]
    pub enable_email_binding: bool,
    #[serde(default)]
    pub deployed_web_version: Option<String>,
    #[serde(default)]
    pub previous_web_version: Option<String>,
    #[serde(default)]
    pub current_cf_version_id: Option<String>,
    #[serde(default)]
    pub previous_cf_version_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceConfig {
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    #[serde(default)]
    pub cloudflare: Option<CloudflareDeploymentMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub language: Language,
    #[serde(default)]
    pub default_preset: EncodePreset,
    #[serde(default)]
    pub hw_accel: HwAccelPreference,
    #[serde(default)]
    pub custom_ffmpeg_path: Option<PathBuf>,
    #[serde(default)]
    pub custom_ffprobe_path: Option<PathBuf>,
    #[serde(default)]
    pub custom_ytdlp_path: Option<PathBuf>,
    #[serde(default)]
    pub active_instance: Option<String>,
    #[serde(default)]
    pub instances: Vec<InstanceConfig>,
    #[serde(default = "default_upload_concurrency")]
    pub upload_concurrency: usize,
    #[serde(default)]
    pub debug_log_to_file: bool,
    #[serde(default)]
    pub cloudflare_api_token: Option<String>,
    #[serde(default = "default_ui_scale")]
    pub ui_scale: f32,
    #[serde(default)]
    pub default_allow_download: bool,
}

fn default_upload_concurrency() -> usize {
    6
}

fn default_ui_scale() -> f32 {
    1.0
}

pub fn clamp_ui_scale(scale: f32) -> f32 {
    if !scale.is_finite() {
        1.0
    } else {
        scale.clamp(0.9, 1.5)
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            language: Language::Fr,
            default_preset: EncodePreset::Auto4k,
            hw_accel: HwAccelPreference::Auto,
            custom_ffmpeg_path: None,
            custom_ffprobe_path: None,
            custom_ytdlp_path: None,
            active_instance: None,
            instances: Vec::new(),
            upload_concurrency: default_upload_concurrency(),
            debug_log_to_file: false,
            cloudflare_api_token: None,
            ui_scale: default_ui_scale(),
            default_allow_download: false,
        }
    }
}

impl AppConfig {
    pub fn project_dirs() -> Result<ProjectDirs> {
        ProjectDirs::from("org", "skali", "skali")
            .context("Could not determine OS config/data directories")
    }

    pub fn config_path() -> Result<PathBuf> {
        let dirs = Self::project_dirs()?;
        Ok(dirs.config_dir().join("config.toml"))
    }

    pub fn data_dir() -> Result<PathBuf> {
        let dirs = Self::project_dirs()?;
        Ok(dirs.data_local_dir().to_path_buf())
    }

    pub fn log_dir() -> Result<PathBuf> {
        Ok(Self::data_dir()?.join("logs"))
    }

    pub fn log_file_path() -> Result<PathBuf> {
        Ok(Self::log_dir()?.join("skali-desktop.log"))
    }

    pub fn load() -> Result<Self> {
        let path = Self::config_path()?;
        Self::load_from(&path)
    }

    pub fn load_from(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)
            .with_context(|| format!("Failed reading config at {}", path.display()))?;
        let mut cfg: Self = toml::from_str(&raw)
            .with_context(|| format!("Invalid TOML config at {}", path.display()))?;
        cfg.ui_scale = clamp_ui_scale(cfg.ui_scale);
        Ok(cfg)
    }

    pub fn save(&self) -> Result<()> {
        let path = Self::config_path()?;
        self.save_to(&path)
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let serialized = toml::to_string_pretty(self)?;
        let tmp = path.with_extension("toml.tmp");
        fs::write(&tmp, serialized)?;
        fs::rename(&tmp, path)?;
        Ok(())
    }

    pub fn active_instance_config(&self) -> Option<&InstanceConfig> {
        if let Some(name) = &self.active_instance
            && let Some(found) = self.instances.iter().find(|i| &i.name == name)
        {
            return Some(found);
        }
        self.instances.first()
    }

    pub fn upsert_instance(&mut self, mut instance: InstanceConfig) {
        instance.base_url = instance.base_url.trim_end_matches('/').to_string();
        if let Some(existing) = self.instances.iter_mut().find(|i| i.name == instance.name) {
            *existing = instance.clone();
        } else {
            self.instances.push(instance.clone());
        }
        if self.active_instance.is_none() {
            self.active_instance = Some(instance.name);
        }
    }

    pub fn remove_instance(&mut self, name: &str) -> bool {
        let before = self.instances.len();
        self.instances.retain(|i| i.name != name);
        if self.active_instance.as_deref() == Some(name) {
            self.active_instance = self.instances.first().map(|i| i.name.clone());
        }
        self.instances.len() != before
    }
}
