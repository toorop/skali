mod i18n;
mod logging;
mod worker;

use iced::widget::{
    Space, button, checkbox, column, container, pick_list, progress_bar, row, rule, scrollable,
    svg, text, text_input, tooltip,
};
use iced::{
    Alignment, Background, Border, Color, Element, Length, Subscription, Task, Theme, window,
};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use skali_core::config::{AppConfig, InstanceConfig, Language};
use skali_core::encode::{EncodePreset, HwAccelPreference};
use skali_core::ffmpeg::{FfmpegBins, HwEncoder, detect_hw_encoders, locate_ffmpeg};
use skali_core::import::{
    ImportMetadata, YoutubeCatalog, YoutubeCookieSource, YoutubeHistory, YoutubeJobSource,
    YtdlpBin, fetch_youtube_catalog, locate_ytdlp,
};
use skali_core::upload::{JobStatus, PublishEvent, PublishQueue, SkaliClient};

use crate::i18n::strings;
use crate::worker::{
    FfmpegDownloadEvent, WorkerEvent, YtdlpDownloadEvent, download_ffmpeg_stream,
    download_ytdlp_stream, run_job_stream,
};

const WINDOW_ICON_PNG: &[u8] = include_bytes!("../assets/icon.png");
const NAVBAR_LOGO_SVG: &[u8] = include_bytes!("../assets/skali-mark.svg");

pub fn main() -> iced::Result {
    let initial_cfg = AppConfig::load().unwrap_or_default();
    logging::init(
        initial_cfg.debug_log_to_file,
        AppConfig::log_file_path().ok(),
    );
    tracing::info!("Starting Skali desktop");

    let window_icon = window::icon::from_file_data(WINDOW_ICON_PNG, None).ok();

    iced::application(App::boot, App::update, App::view)
        .title(App::title)
        .theme(App::theme)
        .subscription(App::subscription)
        .settings(iced::Settings {
            default_text_size: iced::Pixels(13.0),
            ..Default::default()
        })
        .window(window::Settings {
            size: iced::Size::new(960.0, 660.0),
            icon: window_icon,
            ..Default::default()
        })
        .run()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tab {
    Publish,
    YouTube,
    Instances,
    Settings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BrowserCookieOption {
    None,
    Firefox,
}

impl BrowserCookieOption {
    const ALL: &'static [BrowserCookieOption] =
        &[BrowserCookieOption::None, BrowserCookieOption::Firefox];

    fn to_cookie_source(self) -> YoutubeCookieSource {
        match self {
            BrowserCookieOption::None => YoutubeCookieSource::None,
            BrowserCookieOption::Firefox => YoutubeCookieSource::Browser("firefox".to_string()),
        }
    }
}

impl std::fmt::Display for BrowserCookieOption {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BrowserCookieOption::None => f.write_str("None / Public"),
            BrowserCookieOption::Firefox => f.write_str("Firefox"),
        }
    }
}

#[derive(Debug, Clone, Default)]
struct JobProgressUi {
    percent: f32,
    detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PresetOption(EncodePreset, Language);

impl std::fmt::Display for PresetOption {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.1 {
            Language::Fr => f.write_str(self.0.label_fr()),
            Language::En => f.write_str(self.0.label_en()),
        }
    }
}

struct App {
    tab: Tab,
    config: AppConfig,
    queue: PublishQueue,
    progress: HashMap<String, JobProgressUi>,
    running_job_id: Option<String>,
    running_job_handle: Option<iced::task::Handle>,
    hovering_file: bool,

    // FFmpeg & yt-dlp state
    ffmpeg_bins: Option<FfmpegBins>,
    hw_encoders: Vec<HwEncoder>,
    ffmpeg_downloading: bool,
    ffmpeg_download_status: String,
    custom_ffmpeg_input: String,

    ytdlp_bin: Option<YtdlpBin>,
    ytdlp_downloading: bool,
    ytdlp_download_status: String,
    custom_ytdlp_input: String,

    // YouTube import state
    yt_url_input: String,
    yt_cookie_opt: BrowserCookieOption,
    yt_analyzing: bool,
    yt_error: Option<String>,
    yt_catalog: Option<YoutubeCatalog>,
    yt_selected_ids: HashSet<String>,

    // Instance form
    inst_name: String,
    inst_url: String,
    inst_key: String,
    inst_feedback: Option<String>,
}

#[derive(Debug, Clone)]
enum Message {
    SwitchTab(Tab),
    ToggleLanguage,
    PickFiles,
    FilesPicked(Vec<PathBuf>),
    FileHovered,
    FileHoverLeft,
    FileDropped(PathBuf),
    SelectActiveInstance(String),
    SelectDefaultPreset(PresetOption),
    StartQueue,
    CancelJob(String),
    RetryJob(String),
    RemoveJob(String),
    ClearCompleted,
    OpenUrl(String),
    Worker(WorkerEvent),

    // Instances
    InstNameChanged(String),
    InstUrlChanged(String),
    InstKeyChanged(String),
    SaveInstance,
    ActivateInstance(String),
    RemoveInstance(String),
    TestInstance(String),
    InstanceTestResult(Result<String, String>),

    // Settings / FFmpeg / yt-dlp
    SelectHwPref(HwAccelPreference),
    CustomFfmpegChanged(String),
    CustomYtdlpChanged(String),
    SaveSettings,
    RedetectFfmpeg,
    StartFfmpegDownload,
    FfmpegDownload(FfmpegDownloadEvent),
    RedetectYtdlp,
    StartYtdlpDownload,
    YtdlpDownload(YtdlpDownloadEvent),
    ToggleDebugLog(bool),
    OpenLogsFolder,
    ClearLogFile,

    // YouTube import
    YtUrlChanged(String),
    YtCookieSelected(BrowserCookieOption),
    AnalyzeYoutube,
    YoutubeCatalogLoaded(Result<YoutubeCatalog, String>),
    ToggleYoutubeSelection(String, bool),
    SelectAllYoutube,
    SelectNoneYoutube,
    ImportSelectedYoutube,
}

impl App {
    fn boot() -> (Self, Task<Message>) {
        let config = AppConfig::load().unwrap_or_default();
        let mut queue = PublishQueue::load().unwrap_or_default();
        // Reset any jobs left in-flight from an abrupt previous exit so they don't look stuck
        let mut queue_dirty = false;
        for job in &mut queue.jobs {
            if matches!(job.status, JobStatus::Downloading | JobStatus::Encoding) {
                job.status = JobStatus::Pending;
                queue_dirty = true;
            }
        }
        if queue_dirty {
            let _ = queue.save();
        }
        let ffmpeg_bins = locate_ffmpeg(&config);
        let hw_encoders = ffmpeg_bins
            .as_ref()
            .map(detect_hw_encoders)
            .unwrap_or_else(|| vec![HwEncoder::Cpu]);
        let custom_ffmpeg_input = config
            .custom_ffmpeg_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let ytdlp_bin = locate_ytdlp(&config);
        let custom_ytdlp_input = config
            .custom_ytdlp_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();

        let app = Self {
            tab: Tab::Publish,
            config,
            queue,
            progress: HashMap::new(),
            running_job_id: None,
            running_job_handle: None,
            hovering_file: false,
            ffmpeg_bins,
            hw_encoders,
            ffmpeg_downloading: false,
            ffmpeg_download_status: String::new(),
            custom_ffmpeg_input,
            ytdlp_bin,
            ytdlp_downloading: false,
            ytdlp_download_status: String::new(),
            custom_ytdlp_input,
            yt_url_input: String::new(),
            yt_cookie_opt: BrowserCookieOption::None,
            yt_analyzing: false,
            yt_error: None,
            yt_catalog: None,
            yt_selected_ids: HashSet::new(),
            inst_name: String::new(),
            inst_url: String::new(),
            inst_key: String::new(),
            inst_feedback: None,
        };
        (app, Task::none())
    }

    fn title(&self) -> String {
        "Skali".to_string()
    }

    fn theme(&self) -> Theme {
        Theme::custom(
            "Skali Cinema".to_string(),
            iced::theme::Palette {
                background: Color::from_rgb8(0x0B, 0x0C, 0x0F),
                text: Color::from_rgb8(0xEC, 0xEE, 0xF2),
                primary: Color::from_rgb8(0xE8, 0xEA, 0xED),
                success: Color::from_rgb8(0x34, 0xD3, 0x99),
                warning: Color::from_rgb8(0xFB, 0xBF, 0x24),
                danger: Color::from_rgb8(0xF8, 0x71, 0x71),
            },
        )
    }

    fn subscription(&self) -> Subscription<Message> {
        window::events().filter_map(|(_id, event)| match event {
            window::Event::FileHovered(_) => Some(Message::FileHovered),
            window::Event::FilesHoveredLeft => Some(Message::FileHoverLeft),
            window::Event::FileDropped(path) => Some(Message::FileDropped(path)),
            _ => None,
        })
    }

    fn enqueue_paths(&mut self, paths: Vec<PathBuf>) {
        let Some(inst_name) = self.config.active_instance_config().map(|i| i.name.clone()) else {
            return;
        };

        for path in paths {
            if !path.is_file() {
                continue;
            }
            if let Ok(job) = PublishQueue::new_job(
                path,
                inst_name.clone(),
                self.config.default_preset,
                ImportMetadata::default(),
            ) {
                self.queue.jobs.push(job);
            }
        }
        let _ = self.queue.save();
    }

    fn launch_next_pending_job(&mut self) -> Task<Message> {
        if self.running_job_id.is_some() {
            return Task::none();
        }
        let Some(bins) = self.ffmpeg_bins.clone() else {
            return Task::none();
        };

        let next_idx = self.queue.jobs.iter().position(|j| {
            matches!(
                j.status,
                JobStatus::Pending | JobStatus::Downloading | JobStatus::Uploading
            )
        });

        let Some(idx) = next_idx else {
            return Task::none();
        };

        let job = self.queue.jobs[idx].clone();
        let Some(inst) = self
            .config
            .instances
            .iter()
            .find(|i| i.name == job.instance_name)
            .or_else(|| self.config.active_instance_config())
            .cloned()
        else {
            return Task::none();
        };

        self.running_job_id = Some(job.id.clone());
        self.queue.jobs[idx].status = if job.youtube_source.is_some()
            && (job.source_path.as_os_str().is_empty() || !job.source_path.exists())
        {
            JobStatus::Downloading
        } else {
            JobStatus::Encoding
        };
        let _ = self.queue.save();

        let (task, handle) = Task::run(
            run_job_stream(
                job,
                bins,
                self.ytdlp_bin.clone(),
                inst,
                self.config.hw_accel,
                self.config.upload_concurrency,
            ),
            Message::Worker,
        )
        .abortable();
        self.running_job_handle = Some(handle.abort_on_drop());
        task
    }

    fn update(&mut self, message: Message) -> Task<Message> {
        match message {
            Message::SwitchTab(t) => {
                self.tab = t;
                Task::none()
            }
            Message::ToggleLanguage => {
                self.config.language = match self.config.language {
                    Language::Fr => Language::En,
                    Language::En => Language::Fr,
                };
                let _ = self.config.save();
                Task::none()
            }
            Message::PickFiles => Task::perform(
                async {
                    let files = rfd::AsyncFileDialog::new()
                        .add_filter(
                            "Video",
                            &["mp4", "mov", "mkv", "webm", "avi", "m4v", "mts", "ts"],
                        )
                        .pick_files()
                        .await;
                    files
                        .unwrap_or_default()
                        .into_iter()
                        .map(|h| h.path().to_path_buf())
                        .collect()
                },
                Message::FilesPicked,
            ),
            Message::FilesPicked(paths) => {
                self.enqueue_paths(paths);
                Task::none()
            }
            Message::FileHovered => {
                self.hovering_file = true;
                Task::none()
            }
            Message::FileHoverLeft => {
                self.hovering_file = false;
                Task::none()
            }
            Message::FileDropped(path) => {
                self.hovering_file = false;
                self.enqueue_paths(vec![path]);
                Task::none()
            }
            Message::SelectActiveInstance(name) => {
                self.config.active_instance = Some(name);
                let _ = self.config.save();
                Task::none()
            }
            Message::SelectDefaultPreset(opt) => {
                self.config.default_preset = opt.0;
                let _ = self.config.save();
                Task::none()
            }
            Message::StartQueue => self.launch_next_pending_job(),
            Message::CancelJob(job_id) => {
                if self.running_job_id.as_deref() == Some(&job_id) {
                    if let Some(handle) = self.running_job_handle.take() {
                        handle.abort();
                    }
                    self.running_job_id = None;
                }
                self.progress.remove(&job_id);
                if let Some(job) = self.queue.jobs.iter().find(|j| j.id == job_id) {
                    let _ = std::fs::remove_dir_all(&job.work_dir);
                }
                self.queue.jobs.retain(|j| j.id != job_id);
                let _ = self.queue.save();
                Task::none()
            }
            Message::RetryJob(job_id) => {
                if let Some(j) = self.queue.jobs.iter_mut().find(|j| j.id == job_id) {
                    j.status = JobStatus::Pending;
                    j.last_error = None;
                }
                let _ = self.queue.save();
                self.launch_next_pending_job()
            }
            Message::RemoveJob(job_id) => {
                if self.running_job_id.as_deref() != Some(&job_id) {
                    if let Some(job) = self.queue.jobs.iter().find(|j| j.id == job_id) {
                        let _ = std::fs::remove_dir_all(&job.work_dir);
                    }
                    self.queue.jobs.retain(|j| j.id != job_id);
                    let _ = self.queue.save();
                }
                Task::none()
            }
            Message::ClearCompleted => {
                self.queue.jobs.retain(|j| j.status != JobStatus::Completed);
                let _ = self.queue.save();
                Task::none()
            }
            Message::OpenUrl(url) => {
                let _ = open::that(url);
                Task::none()
            }
            Message::Worker(ev) => match ev {
                WorkerEvent::Publish(pe) => {
                    match pe {
                        PublishEvent::DownloadProgress {
                            job_id,
                            percent,
                            speed,
                            stage,
                        } => {
                            let sp = speed.map(|s| format!(" ({s})")).unwrap_or_default();
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: percent.clamp(0.0, 100.0),
                                    detail: format!("[1/3] {stage} — {percent:.0}%{sp}"),
                                },
                            );
                        }
                        PublishEvent::Probed {
                            job_id,
                            title,
                            width,
                            height,
                            ..
                        } => {
                            let mut is_yt = false;
                            if let Some(slot) = self.queue.jobs.iter_mut().find(|j| j.id == job_id)
                            {
                                if slot.metadata.title.is_none() {
                                    slot.metadata.title = Some(title);
                                }
                                slot.status = JobStatus::Encoding;
                                is_yt = slot.youtube_source.is_some();
                            }
                            let step = if is_yt { "[2/3]" } else { "[1/2]" };
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: 2.0,
                                    detail: format!("{step} {width}x{height}"),
                                },
                            );
                        }
                        PublishEvent::EncodeProgress {
                            job_id,
                            percent,
                            speed,
                            stage,
                        } => {
                            let is_yt = self
                                .queue
                                .jobs
                                .iter()
                                .find(|j| j.id == job_id)
                                .is_some_and(|j| j.youtube_source.is_some());
                            let step = if is_yt { "[2/3]" } else { "[1/2]" };
                            let sp = speed.map(|s| format!(" ({s})")).unwrap_or_default();
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: percent.clamp(0.0, 100.0),
                                    detail: format!("{step} {stage} — {percent:.0}%{sp}"),
                                },
                            );
                        }
                        PublishEvent::UploadProgress {
                            job_id,
                            uploaded_files,
                            total_files,
                            ..
                        } => {
                            let is_yt = self
                                .queue
                                .jobs
                                .iter()
                                .find(|j| j.id == job_id)
                                .is_some_and(|j| j.youtube_source.is_some());
                            let step = if is_yt { "[3/3]" } else { "[2/2]" };
                            let ratio = if total_files > 0 {
                                uploaded_files as f32 / total_files as f32
                            } else {
                                1.0
                            };
                            let pct = (ratio * 100.0).clamp(0.0, 100.0);
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: pct,
                                    detail: format!(
                                        "{step} Upload {uploaded_files}/{total_files} ({pct:.0}%)"
                                    ),
                                },
                            );
                        }
                        PublishEvent::Completed { job_id, .. } => {
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: 100.0,
                                    detail: "100%".to_string(),
                                },
                            );
                        }
                        PublishEvent::Failed { job_id, error } => {
                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: 0.0,
                                    detail: error,
                                },
                            );
                        }
                    }
                    Task::none()
                }
                WorkerEvent::JobFinished(updated_job) => {
                    if let Some(slot) = self.queue.jobs.iter_mut().find(|j| j.id == updated_job.id)
                    {
                        *slot = *updated_job;
                    }
                    let _ = self.queue.save();
                    self.running_job_id = None;
                    self.running_job_handle = None;
                    self.launch_next_pending_job()
                }
            },

            // Instances
            Message::InstNameChanged(v) => {
                self.inst_name = v;
                Task::none()
            }
            Message::InstUrlChanged(v) => {
                self.inst_url = v;
                Task::none()
            }
            Message::InstKeyChanged(v) => {
                self.inst_key = v;
                Task::none()
            }
            Message::SaveInstance => {
                if !self.inst_name.trim().is_empty()
                    && !self.inst_url.trim().is_empty()
                    && !self.inst_key.trim().is_empty()
                {
                    self.config.upsert_instance(InstanceConfig {
                        name: self.inst_name.trim().to_string(),
                        base_url: self.inst_url.trim().to_string(),
                        api_key: self.inst_key.trim().to_string(),
                    });
                    let _ = self.config.save();
                    self.inst_name.clear();
                    self.inst_url.clear();
                    self.inst_key.clear();
                    self.inst_feedback = Some("OK".to_string());
                }
                Task::none()
            }
            Message::ActivateInstance(name) => {
                self.config.active_instance = Some(name);
                let _ = self.config.save();
                Task::none()
            }
            Message::RemoveInstance(name) => {
                self.config.remove_instance(&name);
                let _ = self.config.save();
                Task::none()
            }
            Message::TestInstance(name) => {
                if let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == name)
                    .cloned()
                {
                    self.inst_feedback = Some("Testing…".to_string());
                    return Task::perform(
                        async move {
                            let client =
                                SkaliClient::from_instance(&inst).map_err(|e| e.to_string())?;
                            let me = client.test_connection().await.map_err(|e| e.to_string())?;
                            Ok(format!(
                                "{} ({})",
                                me.site.name,
                                me.user.map(|u| u.email).unwrap_or_default()
                            ))
                        },
                        Message::InstanceTestResult,
                    );
                }
                Task::none()
            }
            Message::InstanceTestResult(res) => {
                self.inst_feedback = Some(match res {
                    Ok(info) => format!("Connected: {info}"),
                    Err(err) => format!("Error: {err}"),
                });
                Task::none()
            }

            // Settings
            Message::SelectHwPref(pref) => {
                self.config.hw_accel = pref;
                let _ = self.config.save();
                Task::none()
            }
            Message::CustomFfmpegChanged(v) => {
                self.custom_ffmpeg_input = v;
                Task::none()
            }
            Message::CustomYtdlpChanged(v) => {
                self.custom_ytdlp_input = v;
                Task::none()
            }
            Message::SaveSettings => {
                let trimmed = self.custom_ffmpeg_input.trim();
                self.config.custom_ffmpeg_path = if trimmed.is_empty() {
                    None
                } else {
                    Some(PathBuf::from(trimmed))
                };
                let yt_trimmed = self.custom_ytdlp_input.trim();
                self.config.custom_ytdlp_path = if yt_trimmed.is_empty() {
                    None
                } else {
                    Some(PathBuf::from(yt_trimmed))
                };
                let _ = self.config.save();
                self.ffmpeg_bins = locate_ffmpeg(&self.config);
                self.hw_encoders = self
                    .ffmpeg_bins
                    .as_ref()
                    .map(detect_hw_encoders)
                    .unwrap_or_else(|| vec![HwEncoder::Cpu]);
                self.ytdlp_bin = locate_ytdlp(&self.config);
                Task::none()
            }
            Message::RedetectFfmpeg => {
                self.ffmpeg_bins = locate_ffmpeg(&self.config);
                self.hw_encoders = self
                    .ffmpeg_bins
                    .as_ref()
                    .map(detect_hw_encoders)
                    .unwrap_or_else(|| vec![HwEncoder::Cpu]);
                Task::none()
            }
            Message::StartFfmpegDownload => {
                if self.ffmpeg_downloading {
                    return Task::none();
                }
                self.ffmpeg_downloading = true;
                self.ffmpeg_download_status = "Starting download…".to_string();
                Task::run(download_ffmpeg_stream(), Message::FfmpegDownload)
            }
            Message::FfmpegDownload(ev) => {
                match ev {
                    FfmpegDownloadEvent::Progress(p) => {
                        self.ffmpeg_download_status = if let Some(total) = p.total_bytes {
                            let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                            format!("{} — {:.0}%", p.stage, pct)
                        } else {
                            p.stage
                        };
                    }
                    FfmpegDownloadEvent::Done(res) => {
                        self.ffmpeg_downloading = false;
                        match res {
                            Ok(bins) => {
                                self.ffmpeg_download_status =
                                    format!("FFmpeg {} ready", bins.version);
                                self.hw_encoders = detect_hw_encoders(&bins);
                                self.ffmpeg_bins = Some(bins);
                            }
                            Err(err) => {
                                self.ffmpeg_download_status = format!("Error: {err}");
                            }
                        }
                    }
                }
                Task::none()
            }
            Message::RedetectYtdlp => {
                self.ytdlp_bin = locate_ytdlp(&self.config);
                Task::none()
            }
            Message::StartYtdlpDownload => {
                if self.ytdlp_downloading {
                    return Task::none();
                }
                self.ytdlp_downloading = true;
                self.ytdlp_download_status = "Starting download…".to_string();
                Task::run(download_ytdlp_stream(), Message::YtdlpDownload)
            }
            Message::YtdlpDownload(ev) => {
                match ev {
                    YtdlpDownloadEvent::Progress(p) => {
                        self.ytdlp_download_status = if let Some(total) = p.total_bytes {
                            let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                            format!("{} — {:.0}%", p.stage, pct)
                        } else {
                            p.stage
                        };
                    }
                    YtdlpDownloadEvent::Done(res) => {
                        self.ytdlp_downloading = false;
                        match res {
                            Ok(bin) => {
                                self.ytdlp_download_status =
                                    format!("yt-dlp {} ready", bin.version);
                                self.ytdlp_bin = Some(bin);
                            }
                            Err(err) => {
                                self.ytdlp_download_status = format!("Error: {err}");
                            }
                        }
                    }
                }
                Task::none()
            }
            Message::ToggleDebugLog(enabled) => {
                self.config.debug_log_to_file = enabled;
                let _ = self.config.save();
                logging::set_file_logging(enabled);
                Task::none()
            }
            Message::OpenLogsFolder => {
                if let Ok(dir) = AppConfig::log_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    let _ = open::that(dir);
                }
                Task::none()
            }
            Message::ClearLogFile => {
                if let Ok(path) = AppConfig::log_file_path() {
                    let _ = std::fs::write(&path, b"");
                }
                Task::none()
            }

            // YouTube import
            Message::YtUrlChanged(v) => {
                self.yt_url_input = v;
                Task::none()
            }
            Message::YtCookieSelected(opt) => {
                self.yt_cookie_opt = opt;
                Task::none()
            }
            Message::AnalyzeYoutube => {
                if self.yt_analyzing {
                    return Task::none();
                }
                let Some(ytdlp) = self.ytdlp_bin.clone() else {
                    self.yt_error = Some("yt-dlp not found".to_string());
                    return Task::none();
                };
                let url = self.yt_url_input.trim().to_string();
                if url.is_empty() {
                    return Task::none();
                }
                let cookies = self.yt_cookie_opt.to_cookie_source();
                self.yt_analyzing = true;
                self.yt_error = None;
                self.yt_catalog = None;
                self.yt_selected_ids.clear();

                Task::perform(
                    async move {
                        let history = YoutubeHistory::load().unwrap_or_default();
                        fetch_youtube_catalog(&ytdlp, &url, &cookies, &history)
                            .await
                            .map_err(|e| e.to_string())
                    },
                    Message::YoutubeCatalogLoaded,
                )
            }
            Message::YoutubeCatalogLoaded(res) => {
                self.yt_analyzing = false;
                match res {
                    Ok(cat) => {
                        self.yt_selected_ids.clear();
                        // Auto-select single video if not yet imported; keep multi-video lists unselected
                        if cat.items.len() == 1 && !cat.items[0].already_imported {
                            self.yt_selected_ids.insert(cat.items[0].id.clone());
                        }
                        self.yt_catalog = Some(cat);
                    }
                    Err(err) => {
                        self.yt_error = Some(err);
                    }
                }
                Task::none()
            }
            Message::ToggleYoutubeSelection(id, checked) => {
                if checked {
                    self.yt_selected_ids.insert(id);
                } else {
                    self.yt_selected_ids.remove(&id);
                }
                Task::none()
            }
            Message::SelectAllYoutube => {
                if let Some(cat) = &self.yt_catalog {
                    self.yt_selected_ids = cat
                        .items
                        .iter()
                        .filter(|i| !i.already_imported)
                        .map(|i| i.id.clone())
                        .collect();
                }
                Task::none()
            }
            Message::SelectNoneYoutube => {
                self.yt_selected_ids.clear();
                Task::none()
            }
            Message::ImportSelectedYoutube => {
                let Some(inst_name) = self.config.active_instance_config().map(|i| i.name.clone())
                else {
                    return Task::none();
                };
                let Some(cat) = &self.yt_catalog else {
                    return Task::none();
                };
                let cookies = self.yt_cookie_opt.to_cookie_source();
                let mut added = 0;

                for item in &cat.items {
                    if !self.yt_selected_ids.contains(&item.id) {
                        continue;
                    }
                    let was_unlisted = item
                        .availability
                        .as_deref()
                        .is_some_and(|a| a.eq_ignore_ascii_case("unlisted"));
                    if let Ok(job) = PublishQueue::new_youtube_job(
                        YoutubeJobSource {
                            video_id: item.id.clone(),
                            url: item.url.clone(),
                            title_hint: item.title.clone(),
                            cookies: cookies.clone(),
                            was_unlisted,
                        },
                        inst_name.clone(),
                        self.config.default_preset,
                    ) {
                        self.queue.jobs.push(job);
                        added += 1;
                    }
                }
                if added > 0 {
                    let _ = self.queue.save();
                    self.yt_selected_ids.clear();
                    self.tab = Tab::Publish;
                    return self.launch_next_pending_job();
                }
                Task::none()
            }
        }
    }

    fn view(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        let nav_bar = container(
            row![
                svg(svg::Handle::from_memory(NAVBAR_LOGO_SVG))
                    .width(22)
                    .height(20),
                text("Skali")
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                Space::new().width(18),
                tab_btn(s.tab_publish, self.tab == Tab::Publish, Tab::Publish),
                tab_btn(s.tab_youtube, self.tab == Tab::YouTube, Tab::YouTube),
                tab_btn(s.tab_instances, self.tab == Tab::Instances, Tab::Instances),
                tab_btn(s.tab_settings, self.tab == Tab::Settings, Tab::Settings),
                Space::new().width(Length::Fill),
                button(
                    text(match self.config.language {
                        Language::Fr => "FR",
                        Language::En => "EN",
                    })
                    .size(11)
                )
                .on_press(Message::ToggleLanguage)
                .padding([5, 10])
                .style(secondary_btn),
            ]
            .spacing(6)
            .align_y(Alignment::Center),
        )
        .padding([10, 20])
        .width(Length::Fill)
        .style(navbar_box);

        let body: Element<'_, Message> = match self.tab {
            Tab::Publish => self.view_publish(),
            Tab::YouTube => self.view_youtube(),
            Tab::Instances => self.view_instances(),
            Tab::Settings => self.view_settings(),
        };

        column![
            nav_bar,
            rule::horizontal(1),
            container(body)
                .padding([18, 22])
                .width(Length::Fill)
                .height(Length::Fill)
        ]
        .into()
    }

    fn view_publish(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);
        let lang = self.config.language;

        let mut content = column![].spacing(14);

        if self.config.instances.is_empty() {
            content = content.push(action_banner(
                s.tab_instances,
                s.no_instance_warn,
                s.no_instance_cta,
                "",
                Some(Message::SwitchTab(Tab::Instances)),
            ));
        }
        if self.ffmpeg_bins.is_none() {
            content = content.push(action_banner(
                s.no_ffmpeg_title,
                s.no_ffmpeg_warn,
                s.no_ffmpeg_cta,
                &self.ffmpeg_download_status,
                (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload),
            ));
        }
        if self.ytdlp_bin.is_none() {
            content = content.push(action_banner(
                s.no_ytdlp_title,
                s.no_ytdlp_warn,
                s.no_ytdlp_cta,
                &self.ytdlp_download_status,
                (!self.ytdlp_downloading).then_some(Message::StartYtdlpDownload),
            ));
        }

        let instance_names: Vec<String> = self
            .config
            .instances
            .iter()
            .map(|i| i.name.clone())
            .collect();
        let active_instance = self.config.active_instance_config();
        let active_name = active_instance.map(|i| i.name.clone());
        let target_tip = match active_instance {
            Some(inst) => format!("{} ({})", s.target_tooltip, inst.base_url),
            None => s.target_tooltip.to_string(),
        };

        let presets = vec![
            PresetOption(EncodePreset::Auto4k, lang),
            PresetOption(EncodePreset::Archive4k, lang),
            PresetOption(EncodePreset::Max1080p, lang),
            PresetOption(EncodePreset::Eco, lang),
        ];

        let has_runnable = self.queue.jobs.iter().any(|j| {
            matches!(
                j.status,
                JobStatus::Pending | JobStatus::Downloading | JobStatus::Uploading
            )
        });
        let has_completed = self
            .queue
            .jobs
            .iter()
            .any(|j| j.status == JobStatus::Completed);
        let can_start = self.running_job_id.is_none()
            && self.ffmpeg_bins.is_some()
            && !self.config.instances.is_empty()
            && has_runnable;

        let toolbar = row![
            button(text(s.add_videos).size(12))
                .on_press(Message::PickFiles)
                .padding([7, 13])
                .style(if has_runnable {
                    secondary_btn
                } else {
                    primary_btn
                }),
            button(text(s.start_queue).size(12))
                .on_press_maybe(can_start.then_some(Message::StartQueue))
                .padding([7, 13])
                .style(if can_start {
                    primary_btn
                } else {
                    secondary_btn
                }),
            button(text(s.clear_completed).size(12))
                .on_press_maybe(has_completed.then_some(Message::ClearCompleted))
                .padding([7, 12])
                .style(secondary_btn),
            Space::new().width(Length::Fill),
            text(format!("{}:", s.preset))
                .size(11)
                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            tooltip(
                pick_list(
                    presets,
                    Some(PresetOption(self.config.default_preset, lang)),
                    Message::SelectDefaultPreset
                )
                .text_size(12)
                .padding([6, 10])
                .style(clean_pick_list),
                container(
                    text(s.preset_tooltip)
                        .size(11)
                        .color(Color::from_rgb8(0xEC, 0xEE, 0xF2))
                )
                .padding([6, 10])
                .style(tooltip_box),
                tooltip::Position::Bottom,
            )
            .gap(6),
            Space::new().width(6),
            text(format!("{}:", s.target))
                .size(11)
                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            tooltip(
                pick_list(instance_names, active_name, Message::SelectActiveInstance)
                    .text_size(12)
                    .padding([6, 10])
                    .style(clean_pick_list),
                container(
                    text(target_tip)
                        .size(11)
                        .color(Color::from_rgb8(0xEC, 0xEE, 0xF2))
                )
                .padding([6, 10])
                .style(tooltip_box),
                tooltip::Position::Bottom,
            )
            .gap(6),
        ]
        .spacing(8)
        .align_y(Alignment::Center);

        content = content.push(toolbar);

        let hovering = self.hovering_file;
        let drop_zone = button(
            container(
                text(if hovering { s.drop_active } else { s.drop_hint })
                    .size(12)
                    .color(if hovering {
                        Color::from_rgb8(0xEC, 0xEE, 0xF2)
                    } else {
                        Color::from_rgb8(0x8C, 0x93, 0xA3)
                    }),
            )
            .width(Length::Fill)
            .padding([22, 16])
            .center_x(Length::Fill),
        )
        .on_press(Message::PickFiles)
        .width(Length::Fill)
        .padding(0)
        .style(move |_theme, status| {
            let hovered = hovering || matches!(status, button::Status::Hovered);
            button::Style {
                background: Some(Background::Color(if hovered {
                    Color::from_rgb8(0x18, 0x1B, 0x23)
                } else {
                    Color::from_rgb8(0x12, 0x14, 0x1A)
                })),
                text_color: Color::from_rgb8(0x9A, 0xA0, 0xAD),
                border: Border {
                    color: if hovering {
                        Color::from_rgb8(0xEC, 0xEE, 0xF2)
                    } else if hovered {
                        Color::from_rgb8(0x3A, 0x41, 0x52)
                    } else {
                        Color::from_rgb8(0x25, 0x29, 0x34)
                    },
                    width: 1.0,
                    radius: 8.0.into(),
                },
                ..Default::default()
            }
        });

        content = content.push(drop_zone);

        let mut list = column![].spacing(8);
        for job in &self.queue.jobs {
            let file_name = job.display_name();
            let prog = self.progress.get(&job.id);

            let (status_text, badge_fg, badge_bg) = match job.status {
                JobStatus::Pending => (
                    s.status_pending.to_string(),
                    Color::from_rgb8(0xA1, 0xA8, 0xB8),
                    Color::from_rgb8(0x1E, 0x22, 0x2C),
                ),
                JobStatus::Downloading | JobStatus::Encoding | JobStatus::Uploading => (
                    prog.map(|p| p.detail.clone())
                        .unwrap_or_else(|| "…".to_string()),
                    Color::from_rgb8(0x93, 0xC5, 0xFD),
                    Color::from_rgb8(0x17, 0x25, 0x3A),
                ),
                JobStatus::Completed => (
                    s.status_completed.to_string(),
                    Color::from_rgb8(0x6E, 0xE7, 0xB7),
                    Color::from_rgb8(0x12, 0x2B, 0x22),
                ),
                JobStatus::Failed => (
                    format!(
                        "{}: {}",
                        s.status_failed,
                        job.last_error.as_deref().unwrap_or("")
                    ),
                    Color::from_rgb8(0xFC, 0xA5, 0xA5),
                    Color::from_rgb8(0x30, 0x16, 0x19),
                ),
            };

            let pct = match job.status {
                JobStatus::Completed => 100.0,
                JobStatus::Downloading | JobStatus::Encoding | JobStatus::Uploading => {
                    prog.map(|p| p.percent).unwrap_or(5.0)
                }
                _ => 0.0,
            };

            let mut actions = row![].spacing(6).align_y(Alignment::Center);
            if let Some(url) = &job.admin_edit_url {
                actions = actions.push(
                    button(text(s.open_in_browser).size(11))
                        .on_press(Message::OpenUrl(url.clone()))
                        .padding([5, 10])
                        .style(primary_btn),
                );
            }
            if job.status == JobStatus::Failed {
                actions = actions.push(
                    button(text(s.retry).size(11))
                        .on_press(Message::RetryJob(job.id.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                );
            }
            if self.running_job_id.as_deref() == Some(&job.id) {
                actions = actions.push(
                    button(text(s.cancel).size(11))
                        .on_press(Message::CancelJob(job.id.clone()))
                        .padding([5, 10])
                        .style(danger_btn),
                );
            } else {
                actions = actions.push(
                    button(text(s.remove).size(11))
                        .on_press(Message::RemoveJob(job.id.clone()))
                        .padding([5, 10])
                        .style(danger_btn),
                );
            }

            let status_pill = container(text(status_text).size(11).color(badge_fg))
                .padding([2, 8])
                .style(move |_| container::Style {
                    background: Some(Background::Color(badge_bg)),
                    border: Border {
                        color: Color::TRANSPARENT,
                        width: 0.0,
                        radius: 99.0.into(),
                    },
                    ..Default::default()
                });

            let mut card_col = column![
                row![
                    column![
                        text(file_name)
                            .size(13)
                            .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
                        row![
                            text(&job.instance_name)
                                .size(11)
                                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                            status_pill,
                        ]
                        .spacing(8)
                        .align_y(Alignment::Center),
                    ]
                    .spacing(5),
                    Space::new().width(Length::Fill),
                    actions,
                ]
                .align_y(Alignment::Center),
                progress_bar(0.0..=100.0, pct).girth(4),
            ]
            .spacing(9);

            if job.status == JobStatus::Completed
                && let Some(yt) = &job.youtube_source
                && yt.was_unlisted
            {
                let studio_url = format!("https://studio.youtube.com/video/{}/edit", yt.video_id);
                card_col = card_col.push(
                    container(
                        row![
                            text(s.yt_unlisted_reminder)
                                .size(11)
                                .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                            Space::new().width(Length::Fill),
                            button(text(s.yt_open_studio).size(11))
                                .on_press(Message::OpenUrl(studio_url))
                                .padding([4, 10])
                                .style(secondary_btn),
                        ]
                        .spacing(8)
                        .align_y(Alignment::Center),
                    )
                    .padding([7, 10])
                    .width(Length::Fill)
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x24, 0x1E, 0x12))),
                        border: Border {
                            color: Color::from_rgb8(0x5A, 0x45, 0x1A),
                            width: 1.0,
                            radius: 6.0.into(),
                        },
                        ..Default::default()
                    }),
                );
            }

            let card = container(card_col)
                .padding([12, 14])
                .width(Length::Fill)
                .style(surface_box);

            list = list.push(card);
        }

        content = content.push(scrollable(list).height(Length::Fill));
        content.into()
    }

    fn view_youtube(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);
        let mut content = column![].spacing(12);

        if self.config.instances.is_empty() {
            content = content.push(action_banner(
                s.tab_instances,
                s.no_instance_warn,
                s.no_instance_cta,
                "",
                Some(Message::SwitchTab(Tab::Instances)),
            ));
        }
        if self.ffmpeg_bins.is_none() {
            content = content.push(action_banner(
                s.no_ffmpeg_title,
                s.no_ffmpeg_warn,
                s.no_ffmpeg_cta,
                &self.ffmpeg_download_status,
                (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload),
            ));
        }
        if self.ytdlp_bin.is_none() {
            content = content.push(action_banner(
                s.no_ytdlp_title,
                s.no_ytdlp_warn,
                s.no_ytdlp_cta,
                &self.ytdlp_download_status,
                (!self.ytdlp_downloading).then_some(Message::StartYtdlpDownload),
            ));
        }

        let can_analyze =
            !self.yt_analyzing && self.ytdlp_bin.is_some() && !self.yt_url_input.trim().is_empty();

        let search_card = container(
            column![
                row![
                    text_input(s.yt_url_placeholder, &self.yt_url_input)
                        .on_input(Message::YtUrlChanged)
                        .on_submit(Message::AnalyzeYoutube)
                        .size(12)
                        .padding([8, 10])
                        .style(clean_input),
                    button(
                        text(if self.yt_analyzing {
                            s.yt_analyzing
                        } else {
                            s.yt_analyze
                        })
                        .size(12)
                    )
                    .on_press_maybe(can_analyze.then_some(Message::AnalyzeYoutube))
                    .padding([8, 14])
                    .style(primary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
                row![
                    text(format!("{}:", s.yt_cookies_label))
                        .size(11)
                        .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    pick_list(
                        BrowserCookieOption::ALL,
                        Some(self.yt_cookie_opt),
                        Message::YtCookieSelected
                    )
                    .text_size(12)
                    .padding([5, 10])
                    .style(clean_pick_list),
                    text(s.yt_cookies_hint)
                        .size(11)
                        .color(Color::from_rgb8(0x7C, 0x83, 0x94)),
                ]
                .spacing(10)
                .align_y(Alignment::Center),
            ]
            .spacing(10),
        )
        .padding(14)
        .width(Length::Fill)
        .style(surface_box);

        content = content.push(search_card);

        if let Some(err) = &self.yt_error {
            content = content.push(
                container(text(err).size(12).color(Color::from_rgb8(0xFC, 0xA5, 0xA5)))
                    .padding([10, 14])
                    .width(Length::Fill)
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x2B, 0x14, 0x17))),
                        border: Border {
                            color: Color::from_rgb8(0x6B, 0x24, 0x2C),
                            width: 1.0,
                            radius: 6.0.into(),
                        },
                        ..Default::default()
                    }),
            );
        }

        if let Some(cat) = &self.yt_catalog
            && !cat.items.is_empty()
        {
            let selected_count = self.yt_selected_ids.len();
            let count_summary = match self.config.language {
                Language::Fr => format!(
                    "{} vidéo(s) · {} sélectionnée(s)",
                    cat.items.len(),
                    selected_count
                ),
                Language::En => {
                    format!("{} video(s) · {} selected", cat.items.len(), selected_count)
                }
            };
            let header_label = match &cat.source_title {
                Some(t) => format!("{t} — {count_summary}"),
                None => count_summary,
            };
            let can_import = selected_count > 0
                && !self.config.instances.is_empty()
                && self.ffmpeg_bins.is_some();

            let bar = row![
                text(header_label)
                    .size(12)
                    .color(Color::from_rgb8(0xD4, 0xD8, 0xE2)),
                Space::new().width(Length::Fill),
                button(text(s.yt_select_all).size(11))
                    .on_press(Message::SelectAllYoutube)
                    .padding([5, 10])
                    .style(secondary_btn),
                button(text(s.yt_select_none).size(11))
                    .on_press(Message::SelectNoneYoutube)
                    .padding([5, 10])
                    .style(secondary_btn),
                button(text(format!("{} ({})", s.yt_import_selected, selected_count)).size(12))
                    .on_press_maybe(can_import.then_some(Message::ImportSelectedYoutube))
                    .padding([6, 12])
                    .style(if can_import {
                        primary_btn
                    } else {
                        secondary_btn
                    }),
            ]
            .spacing(8)
            .align_y(Alignment::Center);

            content = content.push(bar);

            let mut list = column![].spacing(6);
            for item in &cat.items {
                let checked = self.yt_selected_ids.contains(&item.id);
                let item_id = item.id.clone();

                let mut meta_parts = Vec::new();
                if let Some(dur) = item.duration_sec {
                    let secs = dur.round() as u64;
                    meta_parts.push(format!("{}:{:02}", secs / 60, secs % 60));
                }
                if let Some(date) = &item.upload_date {
                    meta_parts.push(date.clone());
                }
                if let Some(avail) = &item.availability {
                    meta_parts.push(avail.clone());
                }
                meta_parts.push(item.id.clone());

                let mut row_content = row![
                    checkbox(checked)
                        .on_toggle(move |v| Message::ToggleYoutubeSelection(item_id.clone(), v))
                        .size(16),
                    column![
                        text(&item.title)
                            .size(13)
                            .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
                        text(meta_parts.join(" · "))
                            .size(11)
                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    ]
                    .spacing(3),
                    Space::new().width(Length::Fill),
                ]
                .spacing(10)
                .align_y(Alignment::Center);

                if item.already_imported {
                    row_content = row_content.push(
                        container(
                            text(s.yt_already_imported)
                                .size(10)
                                .color(Color::from_rgb8(0x6E, 0xE7, 0xB7)),
                        )
                        .padding([2, 8])
                        .style(|_| container::Style {
                            background: Some(Background::Color(Color::from_rgb8(0x12, 0x2B, 0x22))),
                            border: Border {
                                color: Color::from_rgb8(0x1E, 0x4D, 0x3B),
                                width: 1.0,
                                radius: 99.0.into(),
                            },
                            ..Default::default()
                        }),
                    );
                }

                let card = container(row_content)
                    .padding([10, 12])
                    .width(Length::Fill)
                    .style(surface_box);
                list = list.push(card);
            }

            content = content.push(scrollable(list).height(Length::Fill));
        } else if !self.yt_analyzing {
            content = content.push(
                container(
                    text(s.yt_empty_hint)
                        .size(12)
                        .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                )
                .padding(20)
                .width(Length::Fill)
                .style(surface_box),
            );
        }

        content.into()
    }

    fn view_instances(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        let form = container(
            column![
                text_input(s.instance_name, &self.inst_name)
                    .on_input(Message::InstNameChanged)
                    .size(12)
                    .padding([8, 10])
                    .style(clean_input),
                text_input(s.instance_url, &self.inst_url)
                    .on_input(Message::InstUrlChanged)
                    .size(12)
                    .padding([8, 10])
                    .style(clean_input),
                text_input(s.instance_key, &self.inst_key)
                    .on_input(Message::InstKeyChanged)
                    .secure(true)
                    .size(12)
                    .padding([8, 10])
                    .style(clean_input),
                row![
                    button(text(s.save_instance).size(12))
                        .on_press(Message::SaveInstance)
                        .padding([7, 14])
                        .style(primary_btn),
                    Space::new().width(10),
                    text(self.inst_feedback.as_deref().unwrap_or(""))
                        .size(11)
                        .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                ]
                .align_y(Alignment::Center),
            ]
            .spacing(10),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let mut list = column![].spacing(8);
        for inst in &self.config.instances {
            let is_active = self.config.active_instance.as_deref() == Some(&inst.name);
            let mut title_row = row![
                text(&inst.name)
                    .size(13)
                    .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
            ]
            .spacing(8)
            .align_y(Alignment::Center);

            if is_active {
                title_row = title_row.push(
                    container(
                        text(s.active_badge)
                            .size(10)
                            .color(Color::from_rgb8(0x6E, 0xE7, 0xB7)),
                    )
                    .padding([2, 7])
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x12, 0x2B, 0x22))),
                        border: Border {
                            color: Color::from_rgb8(0x1E, 0x4D, 0x3B),
                            width: 1.0,
                            radius: 99.0.into(),
                        },
                        ..Default::default()
                    }),
                );
            }

            let mut actions = row![
                button(text(s.test_conn).size(11))
                    .on_press(Message::TestInstance(inst.name.clone()))
                    .padding([5, 10])
                    .style(secondary_btn),
            ]
            .spacing(6)
            .align_y(Alignment::Center);

            if !is_active {
                actions = actions.push(
                    button(text(s.set_active).size(11))
                        .on_press(Message::ActivateInstance(inst.name.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                );
            }

            actions = actions.push(
                button(text(s.remove).size(11))
                    .on_press(Message::RemoveInstance(inst.name.clone()))
                    .padding([5, 10])
                    .style(danger_btn),
            );

            let card = container(
                row![
                    column![
                        title_row,
                        text(&inst.base_url)
                            .size(11)
                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    ]
                    .spacing(4),
                    Space::new().width(Length::Fill),
                    actions,
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            )
            .padding([12, 14])
            .width(Length::Fill)
            .style(surface_box);
            list = list.push(card);
        }

        column![form, scrollable(list).height(Length::Fill)]
            .spacing(14)
            .into()
    }

    fn view_settings(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        let ffmpeg_summary = match &self.ffmpeg_bins {
            Some(b) => format!("{} ({:?}) — {}", b.version, b.source, b.ffmpeg.display()),
            None => s.ffmpeg_missing.to_string(),
        };

        let enc_list: String = self
            .hw_encoders
            .iter()
            .map(|e| e.label())
            .collect::<Vec<_>>()
            .join(", ");

        let ffmpeg_card = container(
            column![
                text(s.ffmpeg_section)
                    .size(14)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                text(ffmpeg_summary)
                    .size(11)
                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                text(format!("Encoders: {enc_list}"))
                    .size(11)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                row![
                    button(text(s.ffmpeg_download).size(12))
                        .on_press_maybe(
                            (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload)
                        )
                        .padding([6, 12])
                        .style(if self.ffmpeg_bins.is_none() {
                            primary_btn
                        } else {
                            secondary_btn
                        }),
                    button(text(s.ffmpeg_redetect).size(12))
                        .on_press(Message::RedetectFfmpeg)
                        .padding([6, 12])
                        .style(secondary_btn),
                    text(&self.ffmpeg_download_status)
                        .size(11)
                        .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
                text(s.custom_ffmpeg_label)
                    .size(11)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                row![
                    text_input("/usr/bin/ffmpeg", &self.custom_ffmpeg_input)
                        .on_input(Message::CustomFfmpegChanged)
                        .size(12)
                        .padding([7, 10])
                        .style(clean_input),
                    button(text(s.save_settings).size(12))
                        .on_press(Message::SaveSettings)
                        .padding([7, 12])
                        .style(secondary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            ]
            .spacing(9),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let ytdlp_summary = match &self.ytdlp_bin {
            Some(b) => format!("{} ({:?}) — {}", b.version, b.source, b.path.display()),
            None => s.ytdlp_missing.to_string(),
        };

        let ytdlp_card = container(
            column![
                text(s.ytdlp_section)
                    .size(14)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                text(ytdlp_summary)
                    .size(11)
                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                row![
                    button(text(s.ytdlp_download).size(12))
                        .on_press_maybe(
                            (!self.ytdlp_downloading).then_some(Message::StartYtdlpDownload)
                        )
                        .padding([6, 12])
                        .style(if self.ytdlp_bin.is_none() {
                            primary_btn
                        } else {
                            secondary_btn
                        }),
                    button(text(s.ffmpeg_redetect).size(12))
                        .on_press(Message::RedetectYtdlp)
                        .padding([6, 12])
                        .style(secondary_btn),
                    text(&self.ytdlp_download_status)
                        .size(11)
                        .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
                text(s.custom_ytdlp_label)
                    .size(11)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                row![
                    text_input("/usr/bin/yt-dlp", &self.custom_ytdlp_input)
                        .on_input(Message::CustomYtdlpChanged)
                        .size(12)
                        .padding([7, 10])
                        .style(clean_input),
                    button(text(s.save_settings).size(12))
                        .on_press(Message::SaveSettings)
                        .padding([7, 12])
                        .style(secondary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            ]
            .spacing(9),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let is_auto = self.config.hw_accel == HwAccelPreference::Auto;
        let hw_card = container(
            column![
                text(s.hw_section)
                    .size(14)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                row![
                    button(text(s.hw_auto).size(12))
                        .on_press(Message::SelectHwPref(HwAccelPreference::Auto))
                        .padding([6, 12])
                        .style(if is_auto { primary_btn } else { secondary_btn }),
                    button(text(s.hw_cpu_only).size(12))
                        .on_press(Message::SelectHwPref(HwAccelPreference::CpuOnly))
                        .padding([6, 12])
                        .style(if !is_auto { primary_btn } else { secondary_btn }),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            ]
            .spacing(10),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let lang_card = container(
            row![
                text(s.language_section)
                    .size(14)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                Space::new().width(Length::Fill),
                button(
                    text(match self.config.language {
                        Language::Fr => "Français → English",
                        Language::En => "English → Français",
                    })
                    .size(12)
                )
                .on_press(Message::ToggleLanguage)
                .padding([6, 12])
                .style(secondary_btn),
            ]
            .align_y(Alignment::Center),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let log_path_display = AppConfig::log_file_path()
            .map(|p| p.display().to_string())
            .unwrap_or_default();

        let debug_card = container(
            column![
                text(s.debug_section)
                    .size(14)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                checkbox(self.config.debug_log_to_file)
                    .label(s.debug_toggle_label)
                    .on_toggle(Message::ToggleDebugLog)
                    .size(16)
                    .text_size(12),
                text(s.debug_hint)
                    .size(11)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                text(log_path_display)
                    .size(11)
                    .color(Color::from_rgb8(0x7C, 0x83, 0x94)),
                row![
                    button(text(s.debug_open_folder).size(12))
                        .on_press(Message::OpenLogsFolder)
                        .padding([6, 12])
                        .style(secondary_btn),
                    button(text(s.debug_clear_log).size(12))
                        .on_press(Message::ClearLogFile)
                        .padding([6, 12])
                        .style(secondary_btn),
                ]
                .spacing(8),
            ]
            .spacing(8),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        scrollable(column![ffmpeg_card, ytdlp_card, hw_card, debug_card, lang_card].spacing(12))
            .height(Length::Fill)
            .into()
    }
}

fn tab_btn(label: &str, active: bool, target: Tab) -> Element<'_, Message> {
    button(text(label).size(12))
        .on_press(Message::SwitchTab(target))
        .padding([6, 12])
        .style(move |_theme, status| {
            let hovered = matches!(status, button::Status::Hovered);
            button::Style {
                background: Some(Background::Color(if active {
                    Color::from_rgb8(0x23, 0x27, 0x33)
                } else if hovered {
                    Color::from_rgb8(0x19, 0x1C, 0x24)
                } else {
                    Color::TRANSPARENT
                })),
                text_color: if active {
                    Color::from_rgb8(0xF3, 0xF4, 0xF6)
                } else if hovered {
                    Color::from_rgb8(0xD4, 0xD8, 0xE2)
                } else {
                    Color::from_rgb8(0x8C, 0x93, 0xA3)
                },
                border: Border {
                    color: if active {
                        Color::from_rgb8(0x32, 0x38, 0x48)
                    } else {
                        Color::TRANSPARENT
                    },
                    width: 1.0,
                    radius: 6.0.into(),
                },
                ..Default::default()
            }
        })
        .into()
}

fn primary_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let (bg, fg) = match status {
        button::Status::Hovered => (
            Color::from_rgb8(0xFF, 0xFF, 0xFF),
            Color::from_rgb8(0x0B, 0x0C, 0x0F),
        ),
        button::Status::Pressed => (
            Color::from_rgb8(0xD8, 0xDC, 0xE3),
            Color::from_rgb8(0x0B, 0x0C, 0x0F),
        ),
        button::Status::Disabled => (
            Color::from_rgb8(0x23, 0x27, 0x32),
            Color::from_rgb8(0x5E, 0x65, 0x75),
        ),
        button::Status::Active => (
            Color::from_rgb8(0xEC, 0xEE, 0xF2),
            Color::from_rgb8(0x0B, 0x0C, 0x0F),
        ),
    };
    button::Style {
        background: Some(Background::Color(bg)),
        text_color: fg,
        border: Border {
            color: Color::TRANSPARENT,
            width: 0.0,
            radius: 6.0.into(),
        },
        ..Default::default()
    }
}

fn secondary_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let (bg, fg, border) = match status {
        button::Status::Hovered => (
            Color::from_rgb8(0x23, 0x27, 0x34),
            Color::from_rgb8(0xF3, 0xF4, 0xF6),
            Color::from_rgb8(0x38, 0x3F, 0x52),
        ),
        button::Status::Pressed => (
            Color::from_rgb8(0x1C, 0x20, 0x2B),
            Color::from_rgb8(0xEC, 0xEE, 0xF2),
            Color::from_rgb8(0x32, 0x38, 0x48),
        ),
        button::Status::Disabled => (
            Color::from_rgb8(0x13, 0x15, 0x1B),
            Color::from_rgb8(0x52, 0x58, 0x66),
            Color::from_rgb8(0x1F, 0x23, 0x2E),
        ),
        button::Status::Active => (
            Color::from_rgb8(0x19, 0x1C, 0x24),
            Color::from_rgb8(0xDC, 0xE0, 0xE8),
            Color::from_rgb8(0x2B, 0x30, 0x3E),
        ),
    };
    button::Style {
        background: Some(Background::Color(bg)),
        text_color: fg,
        border: Border {
            color: border,
            width: 1.0,
            radius: 6.0.into(),
        },
        ..Default::default()
    }
}

fn danger_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let (bg, border) = match status {
        button::Status::Hovered | button::Status::Pressed => (
            Color::from_rgb8(0x31, 0x16, 0x19),
            Color::from_rgb8(0x7F, 0x2A, 0x32),
        ),
        _ => (
            Color::from_rgb8(0x19, 0x14, 0x17),
            Color::from_rgb8(0x4D, 0x22, 0x27),
        ),
    };
    button::Style {
        background: Some(Background::Color(bg)),
        text_color: Color::from_rgb8(0xF8, 0x71, 0x71),
        border: Border {
            color: border,
            width: 1.0,
            radius: 6.0.into(),
        },
        ..Default::default()
    }
}

fn clean_input(_theme: &Theme, status: text_input::Status) -> text_input::Style {
    let border_color = match status {
        text_input::Status::Focused { .. } => Color::from_rgb8(0x5B, 0x65, 0x7E),
        text_input::Status::Hovered => Color::from_rgb8(0x38, 0x3F, 0x52),
        _ => Color::from_rgb8(0x25, 0x29, 0x34),
    };
    text_input::Style {
        background: Background::Color(Color::from_rgb8(0x0D, 0x0F, 0x14)),
        border: Border {
            color: border_color,
            width: 1.0,
            radius: 6.0.into(),
        },
        icon: Color::from_rgb8(0x8C, 0x93, 0xA3),
        placeholder: Color::from_rgb8(0x63, 0x6A, 0x7A),
        value: Color::from_rgb8(0xEC, 0xEE, 0xF2),
        selection: Color::from_rgb8(0x2E, 0x3A, 0x52),
    }
}

fn clean_pick_list(_theme: &Theme, status: pick_list::Status) -> pick_list::Style {
    let (bg, border) = match status {
        pick_list::Status::Hovered | pick_list::Status::Opened { .. } => (
            Color::from_rgb8(0x1E, 0x22, 0x2D),
            Color::from_rgb8(0x3C, 0x44, 0x58),
        ),
        pick_list::Status::Active => (
            Color::from_rgb8(0x16, 0x19, 0x21),
            Color::from_rgb8(0x29, 0x2E, 0x3C),
        ),
    };
    pick_list::Style {
        text_color: Color::from_rgb8(0xEC, 0xEE, 0xF2),
        placeholder_color: Color::from_rgb8(0x8C, 0x93, 0xA3),
        handle_color: Color::from_rgb8(0x8C, 0x93, 0xA3),
        background: Background::Color(bg),
        border: Border {
            color: border,
            width: 1.0,
            radius: 6.0.into(),
        },
    }
}

fn navbar_box(_theme: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(Color::from_rgb8(0x10, 0x12, 0x17))),
        ..Default::default()
    }
}

fn action_banner<'a>(
    title: &'a str,
    body: &'a str,
    cta_label: &'a str,
    status: &'a str,
    action: Option<Message>,
) -> Element<'a, Message> {
    let mut left = column![
        text(title)
            .size(12)
            .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
        text(body)
            .size(11)
            .color(Color::from_rgb8(0xE5, 0xD3, 0xA8)),
    ]
    .spacing(3)
    .width(Length::Fill);

    if !status.is_empty() {
        left = left.push(
            text(status)
                .size(11)
                .color(Color::from_rgb8(0xF5, 0x9E, 0x0B)),
        );
    }

    let cta = button(text(cta_label).size(11))
        .on_press_maybe(action)
        .padding([6, 12])
        .style(primary_btn);

    container(row![left, cta].spacing(14).align_y(Alignment::Center))
        .padding([10, 14])
        .width(Length::Fill)
        .style(|_| container::Style {
            background: Some(Background::Color(Color::from_rgb8(0x24, 0x1E, 0x12))),
            border: Border {
                color: Color::from_rgb8(0x5A, 0x45, 0x1A),
                width: 1.0,
                radius: 6.0.into(),
            },
            ..Default::default()
        })
        .into()
}

fn surface_box(_theme: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(Color::from_rgb8(0x14, 0x16, 0x1B))),
        border: Border {
            color: Color::from_rgb8(0x25, 0x29, 0x34),
            width: 1.0,
            radius: 8.0.into(),
        },
        ..Default::default()
    }
}

fn tooltip_box(_theme: &Theme) -> container::Style {
    container::Style {
        background: Some(Background::Color(Color::from_rgb8(0x1D, 0x21, 0x2B))),
        border: Border {
            color: Color::from_rgb8(0x36, 0x3D, 0x4E),
            width: 1.0,
            radius: 6.0.into(),
        },
        ..Default::default()
    }
}
