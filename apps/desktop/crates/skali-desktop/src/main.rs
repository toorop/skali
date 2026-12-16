#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

mod i18n;
mod logging;
mod worker;

use iced::widget::{
    Space, button, center, checkbox, column, container, mouse_area, opaque, pick_list,
    progress_bar, row, rule, scrollable, stack, svg, text, text_input, tooltip,
};
use iced::{
    Alignment, Background, Border, Color, Element, Font, Length, Subscription, Task, Theme,
    clipboard, keyboard, mouse, window,
};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use skali_core::config::{AppConfig, InstanceConfig, Language, clamp_ui_scale};
use skali_core::deploy::{
    BundleSource, CF_API_TOKEN_CREATE_URL, CfAccount, CfRegion, CfZone, CloudflareApi, DeployEvent,
    DeployNewParams, DiscoveredSkaliInstance, detect_default_region, discover_skali_instances,
    normalize_instance_url,
};
use skali_core::encode::{EncodePreset, HwAccelPreference, estimate_encoded_storage};
use skali_core::ffmpeg::{
    FfmpegBins, FfmpegSource, FfmpegUpdateInfo, HwEncoder, MediaProbe, check_ffmpeg_update,
    detect_hw_encoders, locate_ffmpeg, probe_media,
};
use skali_core::import::{
    ImportMetadata, YoutubeCatalog, YoutubeCookieSource, YoutubeHistory, YoutubeJobSource,
    YtdlpBin, YtdlpSource, YtdlpUpdateInfo, check_ytdlp_update, fetch_youtube_catalog,
    locate_ytdlp,
};
use skali_core::updates::{
    APP_VERSION, AppUpdateKind, DiagnosticReportInput, LatestReleaseInfo,
    build_github_bug_report_url, fetch_latest_release, format_diagnostic_report, is_version_newer,
    sanitize_diagnostics,
};
use skali_core::upload::{JobStatus, PublishEvent, PublishQueue, SkaliClient, StreamHealthCheck};

use crate::i18n::strings;
use crate::worker::{
    AdoptStreamEvent, AppUpdateStreamEvent, DeployStreamEvent, DestroyStreamEvent,
    FfmpegDownloadEvent, RollbackStreamEvent, WorkerEvent, YtdlpDownloadEvent,
    adopt_instance_stream, deploy_new_stream, destroy_instance_stream, download_app_update_stream,
    download_ffmpeg_stream, download_ytdlp_stream, rollback_instance_stream, run_job_stream,
    update_instance_stream,
};

const WINDOW_ICON_PNG: &[u8] = include_bytes!("../assets/icon.png");
const NAVBAR_LOGO_SVG: &[u8] = include_bytes!("../assets/skali-mark.svg");
const UI_SCALE_PRESETS: &[f32] = &[0.9, 1.0, 1.1, 1.25, 1.4];
const USE_CUSTOM_TITLEBAR: bool = cfg!(target_os = "windows");
const SUPPORTED_VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "m4v", "avi", "mxf", "mts", "m2ts", "ts", "mpg", "mpeg", "flv",
    "wmv", "ogv", "3gp", "3g2", "vob", "f4v",
];

fn is_supported_video_file(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            SUPPORTED_VIDEO_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

const WIN_MIN_SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><line x1="1.5" y1="6" x2="10.5" y2="6" stroke="#C7CCD6" stroke-width="1.2" stroke-linecap="round"/></svg>"##;
const WIN_MAX_SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><rect x="2" y="2" width="8" height="8" rx="1" fill="none" stroke="#C7CCD6" stroke-width="1.2"/></svg>"##;
const WIN_RESTORE_SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><rect x="2" y="3.8" width="6.2" height="6.2" rx="0.8" fill="none" stroke="#C7CCD6" stroke-width="1.15"/><path d="M4.2 3.8V2.5a0.7 0.7 0 0 1 0.7-0.7h4.6a0.7 0.7 0 0 1 0.7 0.7v4.6a0.7 0.7 0 0 1-0.7 0.7H8.2" fill="none" stroke="#C7CCD6" stroke-width="1.15"/></svg>"##;
const WIN_CLOSE_SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6" stroke="#E5E7EB" stroke-width="1.3" stroke-linecap="round"/></svg>"##;

pub fn main() -> iced::Result {
    let initial_cfg = AppConfig::load().unwrap_or_default();
    logging::init(
        initial_cfg.debug_log_to_file,
        AppConfig::log_file_path().ok(),
    );
    tracing::info!("Starting Skali v{APP_VERSION}");

    let window_icon = window::icon::from_file_data(WINDOW_ICON_PNG, None).ok();

    #[allow(unused_mut)]
    let mut win_settings = window::Settings {
        size: iced::Size::new(1060.0, 720.0),
        min_size: Some(iced::Size::new(760.0, 540.0)),
        decorations: !USE_CUSTOM_TITLEBAR,
        icon: window_icon,
        ..Default::default()
    };
    #[cfg(target_os = "windows")]
    {
        win_settings.platform_specific.undecorated_shadow = true;
    }

    iced::application(App::boot, App::update, App::view)
        .title(App::title)
        .theme(App::theme)
        .scale_factor(App::scale_factor)
        .subscription(App::subscription)
        .settings(iced::Settings {
            default_text_size: iced::Pixels(15.0),
            ..Default::default()
        })
        .window(win_settings)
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InstanceViewMode {
    Deploy,
    Connect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CfWizardStep {
    AskAccount,
    CreateAccount,
    Token,
    EnableR2,
    Configure,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RegionOption(CfRegion, Language);

impl std::fmt::Display for RegionOption {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.1 {
            Language::Fr => f.write_str(self.0.label_fr()),
            Language::En => f.write_str(self.0.label_en()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CfAccountOption {
    id: String,
    name: String,
}

impl std::fmt::Display for CfAccountOption {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CfZoneOption {
    id: String,
    name: String,
}

impl std::fmt::Display for CfZoneOption {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.name)
    }
}

struct App {
    tab: Tab,
    config: AppConfig,
    queue: PublishQueue,
    progress: HashMap<String, JobProgressUi>,
    upload_speed: HashMap<String, (Instant, u64, f64)>,
    running_job_id: Option<String>,
    running_job_handle: Option<iced::task::Handle>,
    picking_files: bool,
    hovering_file: bool,
    publish_notice: Option<String>,

    // Frameless window state (Windows custom titlebar)
    window_maximized: bool,
    last_titlebar_click: Option<Instant>,

    // Contextual pre-publish media probes (used only for Pending job storage estimates)
    pending_probes: HashMap<String, MediaProbe>,
    probing_jobs: HashSet<String>,

    // Updates & bug report
    latest_release: Option<LatestReleaseInfo>,
    instance_web_versions: HashMap<String, String>,
    update_banner_dismissed: bool,
    checking_updates: bool,
    app_updating: bool,
    app_update_status: String,
    /// Shell command shown under the update banner once an Arch `PKGBUILD` was downloaded
    /// (`cd '<dir>' && makepkg -si`), with its "copied" feedback flag.
    app_update_install_cmd: Option<String>,
    app_update_cmd_copied: bool,
    show_bug_report: bool,
    bug_copied: bool,
    show_about: bool,

    // FFmpeg & yt-dlp state
    ffmpeg_bins: Option<FfmpegBins>,
    hw_encoders: Vec<HwEncoder>,
    ffmpeg_detecting: bool,
    ffmpeg_downloading: bool,
    ffmpeg_download_status: String,
    ffmpeg_detect_feedback: Option<(bool, String)>,
    ffmpeg_checking_update: bool,
    ffmpeg_update_info: Option<Result<FfmpegUpdateInfo, String>>,
    show_custom_ffmpeg: bool,
    custom_ffmpeg_input: String,

    ytdlp_bin: Option<YtdlpBin>,
    ytdlp_detecting: bool,
    ytdlp_downloading: bool,
    ytdlp_download_status: String,
    ytdlp_detect_feedback: Option<(bool, String)>,
    ytdlp_checking_update: bool,
    ytdlp_update_info: Option<Result<YtdlpUpdateInfo, String>>,
    show_custom_ytdlp: bool,
    custom_ytdlp_input: String,

    // YouTube import state
    yt_url_input: String,
    yt_cookie_opt: BrowserCookieOption,
    yt_analyzing: bool,
    yt_error: Option<String>,
    yt_catalog: Option<YoutubeCatalog>,
    yt_selected_ids: HashSet<String>,
    yt_allow_download: bool,

    // Instance manual form & mode
    inst_mode: Option<InstanceViewMode>,
    inst_show_manual_connect: bool,
    inst_name: String,
    inst_url: String,
    inst_key: String,
    inst_feedback: Option<String>,
    inst_remove_target: Option<String>,
    inst_remove_confirm_input: String,

    // Cloudflare recovery / adoption state
    cf_recover_scanning: bool,
    cf_recover_scanned: bool,
    cf_recover_results: Vec<DiscoveredSkaliInstance>,
    cf_recover_error: Option<String>,

    // Cloudflare deploy / update / rollback state
    cf_step: CfWizardStep,
    cf_token_input: String,
    cf_verifying: bool,
    cf_accounts: Vec<CfAccountOption>,
    cf_selected_account: Option<CfAccountOption>,
    cf_zones: Vec<CfZoneOption>,
    cf_selected_zone: Option<CfZoneOption>,
    cf_workers_subdomain: Option<String>,
    cf_site_name: String,
    cf_admin_email: String,
    cf_use_custom_domain: bool,
    cf_subdomain_prefix: String,
    cf_region: CfRegion,
    cf_show_advanced: bool,
    cf_script_name: String,
    cf_script_name_edited: bool,
    cf_local_bundle_input: String,
    cf_deploying: bool,
    cf_op_is_update: bool,
    cf_deploy_step: String,
    cf_deploy_progress: f32,
    cf_deploy_logs: Vec<String>,
    cf_deploy_logs_copied: bool,
    cf_deploy_error: Option<String>,
    cf_last_deployed: Option<(String, String, String)>,
}

#[derive(Debug, Clone)]
struct CfDiscoveryPayload {
    accounts: Vec<CfAccount>,
    zones: Vec<CfZone>,
    subdomain: Option<String>,
    r2_enabled: bool,
}

#[derive(Debug, Clone)]
enum Message {
    SwitchTab(Tab),
    ToggleLanguage,
    WindowTitlebarPress,
    WindowMinimize,
    WindowToggleMaximize,
    WindowClose,
    WindowDragResize(window::Direction),
    WindowResized,
    WindowMaximizedState(bool),
    PickFiles,
    FilesPicked(Vec<PathBuf>),
    FileHovered,
    FileHoverLeft,
    FileDropped(PathBuf),
    PasteFilesShortcut,
    ClipboardFilesRead(Option<String>),
    DismissPublishNotice,
    SelectActiveInstance(String),
    SelectDefaultPreset(PresetOption),
    ToggleDefaultAllowDownload(bool),
    ToggleJobAllowDownload(String, bool),
    JobProbeLoaded(String, Option<MediaProbe>),
    ToggleYoutubeAllowDownload(bool),
    StartQueue,
    CancelJob(String),
    RetryJob(String),
    RemoveJob(String),
    ClearCompleted,
    OpenUrl(String),
    Worker(WorkerEvent),

    // Instances
    SetInstanceMode(InstanceViewMode),
    CloseInstancePanel,
    ToggleManualConnect,
    LinkManualInstanceToCloudflare,
    InstNameChanged(String),
    InstUrlChanged(String),
    InstKeyChanged(String),
    SaveInstance,
    ActivateInstance(String),
    PromptRemoveInstance(String),
    CancelRemoveInstance,
    RemoveConfirmInputChanged(String),
    RemoveInstance(String),
    TestInstance(String),
    InstanceTestResult(Result<String, String>),
    OpenAdminMagicLogin(String),
    AdminMagicLoginReady(Result<String, String>),

    // Updates & Bug report
    CheckUpdates,
    LatestReleaseLoaded(Result<LatestReleaseInfo, String>),
    InstanceHealthLoaded(String, Option<String>),
    StartAppUpdate,
    AppUpdateEvent(AppUpdateStreamEvent),
    DismissUpdateBanner,
    ToggleBugReport,
    ToggleAbout,
    CloseAbout,
    OpenGithubBugReport,
    CopyDiagnosticReport,
    CopyDeployLogs,
    CopyAppUpdateCommand,
    ClearDeployLogs,

    // Cloudflare Deploy / Update / Rollback
    CfSetStep(CfWizardStep),
    CfTokenChanged(String),
    CfVerifyToken,
    CfAccountsLoaded(Result<CfDiscoveryPayload, String>),
    CfAccountSelected(CfAccountOption),
    CfAccountResourcesLoaded(Result<(Vec<CfZone>, Option<String>, bool), String>),
    CfSiteNameChanged(String),
    CfAdminEmailChanged(String),
    CfUseCustomDomain(bool),
    CfZoneSelected(CfZoneOption),
    CfSubdomainPrefixChanged(String),
    CfRegionSelected(RegionOption),
    CfToggleAdvanced,
    CfScriptNameChanged(String),
    CfLocalBundleChanged(String),
    CfStartDeploy,
    CfStartUpdate(String),
    CfStartRollback(String),
    CfStartDestroy(String),
    CfDeployEvent(DeployStreamEvent),
    CfRollbackEvent(RollbackStreamEvent),
    CfDestroyEvent(DestroyStreamEvent),
    CfScanExisting,
    CfExistingScanned(Result<Vec<DiscoveredSkaliInstance>, String>),
    CfAdoptInstance(usize),
    CfAdoptEvent(AdoptStreamEvent),

    // Settings / FFmpeg / yt-dlp
    SelectHwPref(HwAccelPreference),
    CustomFfmpegChanged(String),
    CustomYtdlpChanged(String),
    SaveSettings,
    ToggleCustomFfmpeg,
    ToggleCustomYtdlp,
    RedetectFfmpeg,
    FfmpegDetected(Option<FfmpegBins>, Vec<HwEncoder>, bool),
    HwEncodersDetected(Vec<HwEncoder>),
    CheckFfmpegUpdate,
    FfmpegUpdateChecked(Result<FfmpegUpdateInfo, String>),
    StartFfmpegDownload,
    FfmpegDownload(FfmpegDownloadEvent),
    RedetectYtdlp,
    YtdlpDetected(Option<YtdlpBin>, bool),
    CheckYtdlpUpdate,
    YtdlpUpdateChecked(Result<YtdlpUpdateInfo, String>),
    StartYtdlpDownload,
    YtdlpDownload(YtdlpDownloadEvent),
    ToggleDebugLog(bool),
    SetUiScale(f32),
    ZoomIn,
    ZoomOut,
    ZoomReset,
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
        let known_instances: HashSet<&str> =
            config.instances.iter().map(|i| i.name.as_str()).collect();
        let before_len = queue.jobs.len();
        queue
            .jobs
            .retain(|j| known_instances.contains(j.instance_name.as_str()));
        if queue.jobs.len() != before_len {
            queue_dirty = true;
        }
        for job in &mut queue.jobs {
            if matches!(job.status, JobStatus::Downloading | JobStatus::Encoding) {
                job.status = JobStatus::Pending;
                queue_dirty = true;
            }
        }
        if queue_dirty {
            let _ = queue.save();
        }
        cleanup_orphan_job_dirs(&queue);
        let custom_ffmpeg_input = config
            .custom_ffmpeg_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let custom_ytdlp_input = config
            .custom_ytdlp_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        let startup_config = config.clone();

        let cf_token_input = config.cloudflare_api_token.clone().unwrap_or_default();
        let cf_step = if cf_token_input.trim().is_empty() {
            CfWizardStep::AskAccount
        } else {
            CfWizardStep::Token
        };
        let inst_mode = if config.instances.is_empty() {
            Some(InstanceViewMode::Deploy)
        } else {
            None
        };
        let active_inst_for_health = config.active_instance_config().cloned();

        let yt_allow_download = config.default_allow_download;
        let mut app = Self {
            tab: Tab::Publish,
            config,
            queue,
            progress: HashMap::new(),
            upload_speed: HashMap::new(),
            running_job_id: None,
            running_job_handle: None,
            picking_files: false,
            hovering_file: false,
            publish_notice: None,
            window_maximized: false,
            last_titlebar_click: None,
            pending_probes: HashMap::new(),
            probing_jobs: HashSet::new(),
            latest_release: None,
            instance_web_versions: HashMap::new(),
            update_banner_dismissed: false,
            checking_updates: true,
            app_updating: false,
            app_update_status: String::new(),
            app_update_install_cmd: None,
            app_update_cmd_copied: false,
            show_bug_report: false,
            bug_copied: false,
            show_about: false,
            ffmpeg_bins: None,
            hw_encoders: vec![HwEncoder::Cpu],
            ffmpeg_detecting: true,
            ffmpeg_downloading: false,
            ffmpeg_download_status: String::new(),
            ffmpeg_detect_feedback: None,
            ffmpeg_checking_update: false,
            ffmpeg_update_info: None,
            show_custom_ffmpeg: !custom_ffmpeg_input.is_empty(),
            custom_ffmpeg_input,
            ytdlp_bin: None,
            ytdlp_detecting: true,
            ytdlp_downloading: false,
            ytdlp_download_status: String::new(),
            ytdlp_detect_feedback: None,
            ytdlp_checking_update: false,
            ytdlp_update_info: None,
            show_custom_ytdlp: !custom_ytdlp_input.is_empty(),
            custom_ytdlp_input,
            yt_url_input: String::new(),
            yt_cookie_opt: BrowserCookieOption::None,
            yt_analyzing: false,
            yt_error: None,
            yt_catalog: None,
            yt_selected_ids: HashSet::new(),
            yt_allow_download,
            inst_mode,
            inst_show_manual_connect: false,
            inst_name: String::new(),
            inst_url: String::new(),
            inst_key: String::new(),
            inst_feedback: None,
            inst_remove_target: None,
            inst_remove_confirm_input: String::new(),
            cf_recover_scanning: false,
            cf_recover_scanned: false,
            cf_recover_results: Vec::new(),
            cf_recover_error: None,
            cf_step,
            cf_token_input,
            cf_verifying: false,
            cf_accounts: Vec::new(),
            cf_selected_account: None,
            cf_zones: Vec::new(),
            cf_selected_zone: None,
            cf_workers_subdomain: None,
            cf_site_name: "Skali".to_string(),
            cf_admin_email: String::new(),
            cf_use_custom_domain: false,
            cf_subdomain_prefix: "video".to_string(),
            cf_region: detect_default_region(),
            cf_show_advanced: false,
            cf_script_name: "skali".to_string(),
            cf_script_name_edited: false,
            cf_local_bundle_input: std::env::var("SKALI_WEB_BUNDLE").unwrap_or_default(),
            cf_deploying: false,
            cf_op_is_update: false,
            cf_deploy_step: String::new(),
            cf_deploy_progress: 0.0,
            cf_deploy_logs: Vec::new(),
            cf_deploy_logs_copied: false,
            cf_deploy_error: None,
            cf_last_deployed: None,
        };

        // Support "Open With Skali" / passing video file paths as CLI arguments
        let cli_files: Vec<PathBuf> = std::env::args_os()
            .skip(1)
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .collect();
        if !cli_files.is_empty() {
            app.enqueue_paths(cli_files);
        }

        let mut startup_tasks = vec![
            detect_ffmpeg_task(startup_config.clone(), false),
            detect_ytdlp_task(startup_config, false),
            Task::perform(
                async { fetch_latest_release().await.map_err(|e| e.to_string()) },
                Message::LatestReleaseLoaded,
            ),
        ];
        if let Some(inst) = active_inst_for_health {
            let inst_name = inst.name.clone();
            startup_tasks.push(Task::perform(
                async move {
                    let ver = SkaliClient::from_instance(&inst)
                        .ok()
                        .map(|c| async move { c.health().await.ok().and_then(|h| h.version) });
                    match ver {
                        Some(fut) => fut.await,
                        None => None,
                    }
                },
                move |v| Message::InstanceHealthLoaded(inst_name.clone(), v),
            ));
        }

        (app, Task::batch(startup_tasks))
    }

    fn title(&self) -> String {
        "Skali".to_string()
    }

    fn scale_factor(&self) -> f32 {
        clamp_ui_scale(self.config.ui_scale)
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
        let win_sub = window::events().filter_map(|(_id, event)| match event {
            window::Event::FileHovered(_) => Some(Message::FileHovered),
            window::Event::FilesHoveredLeft => Some(Message::FileHoverLeft),
            window::Event::FileDropped(path) => Some(Message::FileDropped(path)),
            window::Event::Resized(_) if USE_CUSTOM_TITLEBAR => Some(Message::WindowResized),
            _ => None,
        });

        let zoom_sub = keyboard::listen().filter_map(|event| match event {
            keyboard::Event::KeyPressed { key, modifiers, .. } if modifiers.command() => {
                match key {
                    keyboard::Key::Character(ref c) if c == "+" || c == "=" => {
                        Some(Message::ZoomIn)
                    }
                    keyboard::Key::Character(ref c) if c == "-" || c == "_" => {
                        Some(Message::ZoomOut)
                    }
                    keyboard::Key::Character(ref c) if c == "0" => Some(Message::ZoomReset),
                    _ => None,
                }
            }
            _ => None,
        });

        let key_sub = if self.tab == Tab::Publish {
            keyboard::listen().filter_map(|event| match event {
                keyboard::Event::KeyPressed { key, modifiers, .. }
                    if modifiers.command()
                        && matches!(
                            key,
                            keyboard::Key::Character(ref c) if c.eq_ignore_ascii_case("v")
                        ) =>
                {
                    Some(Message::PasteFilesShortcut)
                }
                _ => None,
            })
        } else {
            Subscription::none()
        };

        let esc_sub = if self.show_about {
            keyboard::listen().filter_map(|event| match event {
                keyboard::Event::KeyPressed {
                    key: keyboard::Key::Named(keyboard::key::Named::Escape),
                    ..
                } => Some(Message::CloseAbout),
                _ => None,
            })
        } else {
            Subscription::none()
        };

        Subscription::batch([win_sub, zoom_sub, key_sub, esc_sub])
    }

    fn probe_pending_jobs_task(&mut self) -> Task<Message> {
        let Some(bins) = self.ffmpeg_bins.clone() else {
            return Task::none();
        };
        let mut tasks = Vec::new();
        for job in &self.queue.jobs {
            if job.status != JobStatus::Pending
                || self.running_job_id.as_deref() == Some(&job.id)
                || self.pending_probes.contains_key(&job.id)
                || self.probing_jobs.contains(&job.id)
                || !job.source_path.is_file()
            {
                continue;
            }
            let job_id = job.id.clone();
            let path = job.source_path.clone();
            let bins_cl = bins.clone();
            self.probing_jobs.insert(job_id.clone());
            tasks.push(Task::perform(
                async move {
                    let probe =
                        tokio::task::spawn_blocking(move || probe_media(&bins_cl, &path).ok())
                            .await
                            .ok()
                            .flatten();
                    (job_id, probe)
                },
                |(id, probe)| Message::JobProbeLoaded(id, probe),
            ));
        }
        if tasks.is_empty() {
            Task::none()
        } else {
            Task::batch(tasks)
        }
    }

    fn enqueue_paths(&mut self, paths: Vec<PathBuf>) {
        if self.ffmpeg_bins.is_none() {
            return;
        }
        let Some(inst_name) = self.config.active_instance_config().map(|i| i.name.clone()) else {
            return;
        };

        let mut added = 0usize;
        let mut rejected = Vec::new();
        for path in paths {
            if !path.is_file() {
                continue;
            }
            if !is_supported_video_file(&path) {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file")
                    .to_string();
                rejected.push(name);
                continue;
            }
            let already_queued = self.queue.jobs.iter().any(|j| {
                j.status != JobStatus::Completed
                    && j.instance_name == inst_name
                    && j.source_path == path
            });
            if already_queued {
                tracing::info!(
                    path = %path.display(),
                    instance = %inst_name,
                    "Skipping duplicate video already active in queue"
                );
                continue;
            }
            if let Ok(job) = PublishQueue::new_job(
                path,
                inst_name.clone(),
                self.config.default_preset,
                ImportMetadata {
                    allow_download: self.config.default_allow_download,
                    ..Default::default()
                },
            ) {
                tracing::info!(
                    job_id = %job.id,
                    source = %job.source_path.display(),
                    instance = %job.instance_name,
                    preset = ?job.preset,
                    allow_download = job.metadata.allow_download,
                    "Enqueued video publish job"
                );
                self.queue.jobs.push(job);
                added += 1;
            }
        }
        if added > 0 {
            let _ = self.queue.save();
        }
        if !rejected.is_empty() {
            let preview = if rejected.len() <= 3 {
                rejected.join(", ")
            } else {
                format!("{} (+{})", rejected[..3].join(", "), rejected.len() - 3)
            };
            self.publish_notice = Some(match self.config.language {
                Language::Fr => format!(
                    "Format vidéo non pris en charge : {preview} (formats acceptés : MP4, MOV, MKV, WebM, MXF, AVI, MTS…)"
                ),
                Language::En => format!(
                    "Unsupported video format: {preview} (supported formats: MP4, MOV, MKV, WebM, MXF, AVI, MTS…)"
                ),
            });
        } else if added > 0 {
            self.publish_notice = None;
        }
    }

    fn launch_next_pending_job(&mut self) -> Task<Message> {
        if self.running_job_id.is_some() {
            return Task::none();
        }
        let Some(bins) = self.ffmpeg_bins.clone() else {
            return Task::none();
        };

        let has_ytdlp = self.ytdlp_bin.is_some();
        let next_idx = self.queue.jobs.iter().position(|j| {
            let runnable_status = matches!(
                j.status,
                JobStatus::Pending | JobStatus::Downloading | JobStatus::Uploading
            );
            let needs_ytdlp = j.youtube_source.is_some()
                && (j.source_path.as_os_str().is_empty() || !j.source_path.exists());
            runnable_status && (!needs_ytdlp || has_ytdlp)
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
        self.upload_speed.remove(&job.id);
        self.pending_probes.remove(&job.id);
        self.probing_jobs.remove(&job.id);
        self.queue.jobs[idx].status = if job.youtube_source.is_some()
            && (job.source_path.as_os_str().is_empty() || !job.source_path.exists())
        {
            JobStatus::Downloading
        } else if job.work_dir.join("hls").join("master.m3u8").exists() {
            JobStatus::Uploading
        } else {
            JobStatus::Encoding
        };
        tracing::info!(
            job_id = %job.id,
            status = ?self.queue.jobs[idx].status,
            instance = %job.instance_name,
            "Launching queued publish job"
        );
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
            Message::WindowTitlebarPress => {
                let now = Instant::now();
                if self
                    .last_titlebar_click
                    .is_some_and(|prev| now.duration_since(prev) <= Duration::from_millis(350))
                {
                    self.last_titlebar_click = None;
                    Task::batch([
                        window::oldest().and_then(window::toggle_maximize),
                        window::oldest()
                            .and_then(window::is_maximized)
                            .map(Message::WindowMaximizedState),
                    ])
                } else {
                    self.last_titlebar_click = Some(now);
                    window::oldest().and_then(window::drag)
                }
            }
            Message::WindowMinimize => window::oldest().and_then(|id| window::minimize(id, true)),
            Message::WindowToggleMaximize => Task::batch([
                window::oldest().and_then(window::toggle_maximize),
                window::oldest()
                    .and_then(window::is_maximized)
                    .map(Message::WindowMaximizedState),
            ]),
            Message::WindowClose => window::oldest().and_then(window::close),
            Message::WindowDragResize(dir) => {
                window::oldest().and_then(move |id| window::drag_resize(id, dir))
            }
            Message::WindowResized => window::oldest()
                .and_then(window::is_maximized)
                .map(Message::WindowMaximizedState),
            Message::WindowMaximizedState(max) => {
                self.window_maximized = max;
                Task::none()
            }
            Message::PickFiles => {
                if self.ffmpeg_bins.is_none() || self.picking_files {
                    return Task::none();
                }
                self.picking_files = true;
                Task::perform(
                    async {
                        let files = rfd::AsyncFileDialog::new()
                            .add_filter("Video", SUPPORTED_VIDEO_EXTENSIONS)
                            .pick_files()
                            .await;
                        files
                            .unwrap_or_default()
                            .into_iter()
                            .map(|h| h.path().to_path_buf())
                            .collect()
                    },
                    Message::FilesPicked,
                )
            }
            Message::FilesPicked(paths) => {
                self.picking_files = false;
                self.enqueue_paths(paths);
                self.probe_pending_jobs_task()
            }
            Message::FileHovered => {
                if self.ffmpeg_bins.is_some() && self.tab == Tab::Publish {
                    self.hovering_file = true;
                }
                Task::none()
            }
            Message::FileHoverLeft => {
                self.hovering_file = false;
                Task::none()
            }
            Message::FileDropped(path) => {
                self.hovering_file = false;
                if self.ffmpeg_bins.is_some() {
                    self.enqueue_paths(vec![path]);
                    return self.probe_pending_jobs_task();
                }
                Task::none()
            }
            Message::PasteFilesShortcut => {
                if self.ffmpeg_bins.is_none() {
                    return Task::none();
                }
                // On Linux Wayland, file managers place copied file paths in `text/uri-list`
                // (or `x-special/gnome-copied-files`). Try `wl-paste` first, then fall back to Iced clipboard.
                #[cfg(target_os = "linux")]
                if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                    return Task::perform(
                        async {
                            if let Some(paths) = read_wayland_clipboard_files().await {
                                return paths;
                            }
                            Vec::new()
                        },
                        |paths| {
                            if paths.is_empty() {
                                Message::ClipboardFilesRead(None)
                            } else {
                                Message::FilesPicked(paths)
                            }
                        },
                    );
                }
                clipboard::read().map(Message::ClipboardFilesRead)
            }
            Message::ClipboardFilesRead(text_opt) => {
                if self.ffmpeg_bins.is_none() {
                    return Task::none();
                }
                if let Some(raw) = text_opt {
                    let paths = parse_clipboard_file_paths(&raw);
                    if !paths.is_empty() {
                        self.enqueue_paths(paths);
                        return self.probe_pending_jobs_task();
                    }
                } else {
                    // Fallback to standard clipboard text if wl-paste found no URI list
                    #[cfg(target_os = "linux")]
                    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                        return clipboard::read().map(|opt| {
                            let paths = opt
                                .as_deref()
                                .map(parse_clipboard_file_paths)
                                .unwrap_or_default();
                            Message::FilesPicked(paths)
                        });
                    }
                }
                Task::none()
            }
            Message::DismissPublishNotice => {
                self.publish_notice = None;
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
                let mut queue_changed = false;
                for job in &mut self.queue.jobs {
                    if job.status == JobStatus::Pending
                        && self.running_job_id.as_deref() != Some(&job.id)
                        && !job.work_dir.join("hls").join("master.m3u8").exists()
                    {
                        job.preset = opt.0;
                        queue_changed = true;
                    }
                }
                if queue_changed {
                    let _ = self.queue.save();
                }
                Task::none()
            }
            Message::ToggleDefaultAllowDownload(enabled) => {
                self.config.default_allow_download = enabled;
                self.yt_allow_download = enabled;
                let _ = self.config.save();
                Task::none()
            }
            Message::ToggleJobAllowDownload(job_id, enabled) => {
                if self.running_job_id.as_deref() != Some(&job_id)
                    && let Some(job) = self.queue.jobs.iter_mut().find(|j| j.id == job_id)
                {
                    job.metadata.allow_download = enabled;
                    let _ = self.queue.save();
                }
                Task::none()
            }
            Message::JobProbeLoaded(job_id, probe) => {
                self.probing_jobs.remove(&job_id);
                if let Some(p) = probe
                    && self
                        .queue
                        .jobs
                        .iter()
                        .any(|j| j.id == job_id && j.status == JobStatus::Pending)
                {
                    self.pending_probes.insert(job_id, p);
                }
                Task::none()
            }
            Message::ToggleYoutubeAllowDownload(enabled) => {
                self.yt_allow_download = enabled;
                Task::none()
            }
            Message::StartQueue => self.launch_next_pending_job(),
            Message::CancelJob(job_id) => {
                tracing::info!(job_id = %job_id, "Cancelling publish job");
                if self.running_job_id.as_deref() == Some(&job_id) {
                    if let Some(handle) = self.running_job_handle.take() {
                        handle.abort();
                    }
                    self.running_job_id = None;
                }
                self.progress.remove(&job_id);
                self.upload_speed.remove(&job_id);
                self.pending_probes.remove(&job_id);
                self.probing_jobs.remove(&job_id);
                if let Some(job) = self.queue.jobs.iter().find(|j| j.id == job_id) {
                    let _ = std::fs::remove_dir_all(&job.work_dir);
                }
                self.queue.jobs.retain(|j| j.id != job_id);
                let _ = self.queue.save();
                Task::none()
            }
            Message::RetryJob(job_id) => {
                tracing::info!(job_id = %job_id, "Retrying publish job");
                if let Some(j) = self.queue.jobs.iter_mut().find(|j| j.id == job_id) {
                    j.status = JobStatus::Pending;
                    j.last_error = None;
                }
                let _ = self.queue.save();
                self.launch_next_pending_job()
            }
            Message::RemoveJob(job_id) => {
                if self.running_job_id.as_deref() != Some(&job_id) {
                    tracing::info!(job_id = %job_id, "Removing job from queue");
                    self.upload_speed.remove(&job_id);
                    self.pending_probes.remove(&job_id);
                    self.probing_jobs.remove(&job_id);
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
                open_external_detached(url);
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
                            uploaded_bytes,
                            total_bytes,
                        } => {
                            let is_yt = self
                                .queue
                                .jobs
                                .iter()
                                .find(|j| j.id == job_id)
                                .is_some_and(|j| j.youtube_source.is_some());
                            let step = if is_yt { "[3/3]" } else { "[2/2]" };
                            let ratio = if total_bytes > 0 {
                                (uploaded_bytes as f64 / total_bytes as f64) as f32
                            } else if total_files > 0 {
                                uploaded_files as f32 / total_files as f32
                            } else {
                                1.0
                            };
                            let pct = (ratio * 100.0).clamp(0.0, 100.0);

                            // Smooth live throughput (EMA updated at most every 400 ms)
                            let now = Instant::now();
                            let speed_bps = match self.upload_speed.get_mut(&job_id) {
                                Some((last_t, last_b, ema)) => {
                                    let dt = now.duration_since(*last_t).as_secs_f64();
                                    if dt >= 0.4 && uploaded_bytes >= *last_b {
                                        let inst = (uploaded_bytes - *last_b) as f64 / dt;
                                        *ema = if *ema <= 0.0 {
                                            inst
                                        } else {
                                            *ema * 0.65 + inst * 0.35
                                        };
                                        *last_t = now;
                                        *last_b = uploaded_bytes;
                                    }
                                    *ema
                                }
                                None => {
                                    self.upload_speed
                                        .insert(job_id.clone(), (now, uploaded_bytes, 0.0));
                                    0.0
                                }
                            };

                            let lang = self.config.language;
                            let detail = if total_bytes > 0 {
                                let up_str = format_bytes_human(uploaded_bytes, lang);
                                let tot_str = format_bytes_human(total_bytes, lang);
                                let sp_str = if speed_bps >= 1024.0 {
                                    format!(" · {}", format_speed_human(speed_bps, lang))
                                } else {
                                    String::new()
                                };
                                match lang {
                                    Language::Fr => {
                                        format!(
                                            "{step} Upload {up_str} / {tot_str} ({pct:.0} %){sp_str}"
                                        )
                                    }
                                    Language::En => {
                                        format!(
                                            "{step} Upload {up_str} / {tot_str} ({pct:.0}%){sp_str}"
                                        )
                                    }
                                }
                            } else {
                                format!("{step} Upload {uploaded_files}/{total_files} ({pct:.0}%)")
                            };

                            self.progress.insert(
                                job_id,
                                JobProgressUi {
                                    percent: pct,
                                    detail,
                                },
                            );
                        }
                        PublishEvent::JobCheckpointed(snapshot) => {
                            if let Some(slot) =
                                self.queue.jobs.iter_mut().find(|j| j.id == snapshot.id)
                            {
                                *slot = *snapshot;
                                let _ = self.queue.save();
                            }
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
                    self.upload_speed.remove(&updated_job.id);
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
            Message::SetInstanceMode(mode) => {
                if self.inst_mode == Some(mode) {
                    self.inst_mode = None;
                    return Task::none();
                }
                self.inst_mode = Some(mode);
                if mode == InstanceViewMode::Deploy
                    && !self.cf_token_input.trim().is_empty()
                    && self.cf_accounts.is_empty()
                    && !self.cf_verifying
                {
                    return Task::done(Message::CfVerifyToken);
                }
                if mode == InstanceViewMode::Connect
                    && !self.cf_token_input.trim().is_empty()
                    && !self.cf_recover_scanned
                    && !self.cf_recover_scanning
                {
                    return Task::done(Message::CfScanExisting);
                }
                Task::none()
            }
            Message::CloseInstancePanel => {
                self.inst_mode = None;
                Task::none()
            }
            Message::ToggleManualConnect => {
                self.inst_show_manual_connect = !self.inst_show_manual_connect;
                Task::none()
            }
            Message::LinkManualInstanceToCloudflare => {
                self.inst_mode = Some(InstanceViewMode::Connect);
                self.inst_show_manual_connect = false;
                if !self.cf_token_input.trim().is_empty() && !self.cf_recover_scanning {
                    return Task::done(Message::CfScanExisting);
                }
                Task::none()
            }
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
                    let existing_cf = self
                        .config
                        .instances
                        .iter()
                        .find(|i| i.name == self.inst_name.trim())
                        .and_then(|i| i.cloudflare.clone());
                    self.config.upsert_instance(InstanceConfig {
                        name: self.inst_name.trim().to_string(),
                        base_url: self.inst_url.trim().to_string(),
                        api_key: self.inst_key.trim().to_string(),
                        cloudflare: existing_cf,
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
                self.config.active_instance = Some(name.clone());
                let _ = self.config.save();
                if let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == name)
                    .cloned()
                {
                    return Task::perform(
                        async move {
                            match SkaliClient::from_instance(&inst) {
                                Ok(c) => c.health().await.ok().and_then(|h| h.version),
                                Err(_) => None,
                            }
                        },
                        move |v| Message::InstanceHealthLoaded(name.clone(), v),
                    );
                }
                Task::none()
            }
            Message::PromptRemoveInstance(name) => {
                if self.inst_remove_target.as_deref() == Some(name.as_str()) {
                    self.inst_remove_target = None;
                } else {
                    self.inst_remove_target = Some(name);
                }
                self.inst_remove_confirm_input.clear();
                Task::none()
            }
            Message::CancelRemoveInstance => {
                self.inst_remove_target = None;
                self.inst_remove_confirm_input.clear();
                Task::none()
            }
            Message::RemoveConfirmInputChanged(v) => {
                self.inst_remove_confirm_input = v;
                Task::none()
            }
            Message::RemoveInstance(name) => {
                self.config.remove_instance(&name);
                self.instance_web_versions.remove(&name);
                self.queue.jobs.retain(|j| j.instance_name != name);
                let _ = self.queue.save();
                if self.inst_remove_target.as_deref() == Some(name.as_str()) {
                    self.inst_remove_target = None;
                    self.inst_remove_confirm_input.clear();
                }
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
                    let lang = self.config.language;
                    self.inst_feedback = Some(match lang {
                        Language::Fr => "Test en cours…".to_string(),
                        Language::En => "Testing…".to_string(),
                    });
                    return Task::perform(
                        async move {
                            let client =
                                SkaliClient::from_instance(&inst).map_err(|e| e.to_string())?;
                            let me = client.test_connection().await.map_err(|e| e.to_string())?;
                            let ver = client
                                .health()
                                .await
                                .ok()
                                .and_then(|h| h.version)
                                .map(|v| format!(" v{v}"))
                                .unwrap_or_default();
                            let stream_note = match client.check_stream_health().await {
                                Ok(StreamHealthCheck::Healthy { .. }) => match lang {
                                    Language::Fr => " · Flux vidéo OK".to_string(),
                                    Language::En => " · Stream OK".to_string(),
                                },
                                Ok(StreamHealthCheck::NoVideos) => String::new(),
                                Ok(StreamHealthCheck::Restricted {
                                    http_status,
                                    content_type,
                                    ..
                                }) => {
                                    let ct = if content_type.is_empty() {
                                        "unknown"
                                    } else {
                                        &content_type
                                    };
                                    return Err(match lang {
                                        Language::Fr => format!(
                                            "Restriction Cloudflare détectée sur le flux vidéo (HTTP {http_status}, {ct}) — voir skali.dppst.com/docs/cloudflare-terms/"
                                        ),
                                        Language::En => format!(
                                            "Cloudflare video stream restriction detected (HTTP {http_status}, {ct}) — see skali.dppst.com/docs/cloudflare-terms/"
                                        ),
                                    });
                                }
                                Err(_) => String::new(),
                            };
                            Ok(format!(
                                "{}{ver} ({}){stream_note}",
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
            Message::OpenAdminMagicLogin(name) => {
                if let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == name)
                    .cloned()
                {
                    self.inst_feedback = Some("Opening admin…".to_string());
                    return Task::perform(
                        async move {
                            let client =
                                SkaliClient::from_instance(&inst).map_err(|e| e.to_string())?;
                            match client.create_admin_magic_login().await {
                                Ok(url) => Ok(url),
                                Err(_) => Ok(format!("{}/admin", inst.base_url)),
                            }
                        },
                        Message::AdminMagicLoginReady,
                    );
                }
                Task::none()
            }
            Message::AdminMagicLoginReady(res) => {
                match res {
                    Ok(url) => {
                        open_external_detached(url);
                        self.inst_feedback = None;
                    }
                    Err(err) => {
                        self.inst_feedback = Some(format!("Error: {err}"));
                    }
                }
                Task::none()
            }

            // Updates & Bug Report
            Message::CheckUpdates => {
                if self.checking_updates {
                    return Task::none();
                }
                self.checking_updates = true;
                self.update_banner_dismissed = false;
                let mut tasks = vec![Task::perform(
                    async { fetch_latest_release().await.map_err(|e| e.to_string()) },
                    Message::LatestReleaseLoaded,
                )];
                if let Some(inst) = self.config.active_instance_config().cloned() {
                    let inst_name = inst.name.clone();
                    tasks.push(Task::perform(
                        async move {
                            match SkaliClient::from_instance(&inst) {
                                Ok(c) => c.health().await.ok().and_then(|h| h.version),
                                Err(_) => None,
                            }
                        },
                        move |v| Message::InstanceHealthLoaded(inst_name.clone(), v),
                    ));
                }
                Task::batch(tasks)
            }
            Message::LatestReleaseLoaded(res) => {
                self.checking_updates = false;
                if let Ok(rel) = res {
                    self.latest_release = Some(rel);
                }
                Task::none()
            }
            Message::InstanceHealthLoaded(name, version) => {
                if let Some(v) = version {
                    self.instance_web_versions.insert(name, v);
                }
                Task::none()
            }
            Message::StartAppUpdate => {
                if self.app_updating {
                    return Task::none();
                }
                let Some(rel) = self.latest_release.clone() else {
                    return Task::none();
                };
                if rel.app_asset.is_none() {
                    open_external_detached(rel.html_url);
                    return Task::none();
                }
                self.app_updating = true;
                self.app_update_install_cmd = None;
                self.app_update_cmd_copied = false;
                self.app_update_status = match self.config.language {
                    Language::Fr => "Démarrage du téléchargement…".to_string(),
                    Language::En => "Starting download…".to_string(),
                };
                Task::run(download_app_update_stream(rel), Message::AppUpdateEvent)
            }
            Message::AppUpdateEvent(ev) => match ev {
                AppUpdateStreamEvent::Progress(p) => {
                    self.app_update_status = match p.total_bytes {
                        Some(total) if total > 0 => {
                            let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                            format!("{} — {:.0}%", p.stage, pct)
                        }
                        _ => p.stage,
                    };
                    Task::none()
                }
                AppUpdateStreamEvent::Done(res) => {
                    self.app_updating = false;
                    let lang = self.config.language;
                    match res {
                        Ok(upd) => {
                            let verified = if upd.sha256_verified {
                                match lang {
                                    Language::Fr => " (SHA-256 vérifié)",
                                    Language::En => " (SHA-256 verified)",
                                }
                            } else {
                                ""
                            };
                            match upd.kind {
                                AppUpdateKind::WindowsInstaller => {
                                    match std::process::Command::new(&upd.file_path).spawn() {
                                        Ok(_) => {
                                            self.app_update_status = match lang {
                                                Language::Fr => format!(
                                                    "Installeur lancé{verified} — fermeture de Skali…"
                                                ),
                                                Language::En => format!(
                                                    "Installer launched{verified} — closing Skali…"
                                                ),
                                            };
                                            return window::oldest().and_then(window::close);
                                        }
                                        Err(err) => {
                                            if let Some(dir) = upd.file_path.parent() {
                                                open_external_detached(dir.to_path_buf());
                                            }
                                            self.app_update_status = format!(
                                                "Downloaded{verified}, failed to launch installer: {err}"
                                            );
                                        }
                                    }
                                }
                                AppUpdateKind::MacosDmg => {
                                    open_external_detached(upd.file_path.clone());
                                    self.app_update_status = match lang {
                                        Language::Fr => format!(
                                            "Mise à jour téléchargée{verified} — DMG ouvert dans le Finder"
                                        ),
                                        Language::En => format!(
                                            "Update downloaded{verified} — DMG opened in Finder"
                                        ),
                                    };
                                }
                                AppUpdateKind::LinuxAppImage if upd.replaced_in_place => {
                                    match std::process::Command::new(&upd.file_path).spawn() {
                                        Ok(_) => {
                                            self.app_update_status = match lang {
                                                Language::Fr => format!(
                                                    "AppImage mise à jour{verified} — redémarrage…"
                                                ),
                                                Language::En => format!(
                                                    "AppImage updated{verified} — restarting…"
                                                ),
                                            };
                                            return window::oldest().and_then(window::close);
                                        }
                                        Err(err) => {
                                            self.app_update_status = format!(
                                                "AppImage updated{verified}, please relaunch manually: {err}"
                                            );
                                        }
                                    }
                                }
                                AppUpdateKind::ArchPkgbuild => {
                                    let dir = upd
                                        .file_path
                                        .parent()
                                        .map(Path::to_path_buf)
                                        .unwrap_or_default();
                                    // No file manager here: the command below already holds the
                                    // full path, and a new window would cover the Copy button.
                                    self.app_update_status = match lang {
                                        Language::Fr => format!(
                                            "PKGBUILD enregistré{verified} dans {} — pour installer la mise à jour, lancez dans un terminal :",
                                            dir.display()
                                        ),
                                        Language::En => format!(
                                            "PKGBUILD saved{verified} to {} — to install the update, run in a terminal:",
                                            dir.display()
                                        ),
                                    };
                                    self.app_update_install_cmd =
                                        Some(makepkg_install_command(&dir));
                                }
                                AppUpdateKind::LinuxAppImage
                                | AppUpdateKind::LinuxDeb
                                | AppUpdateKind::LinuxTarball => {
                                    if let Some(dir) = upd.file_path.parent() {
                                        open_external_detached(dir.to_path_buf());
                                    }
                                    let name = upd
                                        .file_path
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("Skali");
                                    self.app_update_status = match lang {
                                        Language::Fr => {
                                            format!(
                                                "{name} enregistré dans Téléchargements{verified}"
                                            )
                                        }
                                        Language::En => {
                                            format!("{name} saved to Downloads{verified}")
                                        }
                                    };
                                }
                            }
                        }
                        Err(err) => {
                            self.app_update_status = format!("Error: {err}");
                        }
                    }
                    Task::none()
                }
            },
            Message::DismissUpdateBanner => {
                self.update_banner_dismissed = true;
                Task::none()
            }
            Message::ToggleBugReport => {
                self.show_bug_report = !self.show_bug_report;
                self.bug_copied = false;
                Task::none()
            }
            Message::ToggleAbout => {
                self.show_about = !self.show_about;
                Task::none()
            }
            Message::CloseAbout => {
                self.show_about = false;
                Task::none()
            }
            Message::OpenGithubBugReport => {
                let report = self.build_diagnostic_report();
                let url = build_github_bug_report_url("[Skali App] ", &report);
                open_external_detached(url);
                Task::none()
            }
            Message::CopyDiagnosticReport => {
                let report = self.build_diagnostic_report();
                self.bug_copied = true;
                clipboard::write(report)
            }
            Message::CopyAppUpdateCommand => {
                let Some(cmd) = self.app_update_install_cmd.clone() else {
                    return Task::none();
                };
                self.app_update_cmd_copied = true;
                clipboard::write(cmd)
            }
            Message::CopyDeployLogs => {
                let text = self.cf_deploy_logs.join("\n");
                self.cf_deploy_logs_copied = true;
                clipboard::write(text)
            }
            Message::ClearDeployLogs => {
                self.cf_deploy_logs.clear();
                self.cf_deploy_error = None;
                self.cf_deploy_logs_copied = false;
                Task::none()
            }

            // Cloudflare Deploy / Update / Rollback
            Message::CfSetStep(step) => {
                self.cf_step = step;
                self.cf_deploy_error = None;
                Task::none()
            }
            Message::CfTokenChanged(v) => {
                self.cf_token_input = v;
                Task::none()
            }
            Message::CfVerifyToken => {
                let token = self.cf_token_input.trim().to_string();
                if token.is_empty() || self.cf_verifying {
                    return Task::none();
                }
                self.config.cloudflare_api_token = Some(token.clone());
                let _ = self.config.save();
                self.cf_verifying = true;
                self.cf_deploy_error = None;
                Task::perform(
                    async move {
                        let cf = CloudflareApi::new(&token).map_err(|e| e.to_string())?;
                        let accounts = cf.list_accounts().await.map_err(|e| e.to_string())?;
                        if accounts.is_empty() {
                            return Err("No Cloudflare account found for this token".to_string());
                        }
                        let acc_id = &accounts[0].id;
                        let zones = cf.list_zones(acc_id).await.unwrap_or_default();
                        let sub = cf.get_workers_subdomain(acc_id).await.ok().flatten();
                        let r2_enabled = cf
                            .check_r2_enabled(acc_id)
                            .await
                            .map_err(|e| e.to_string())?;
                        Ok(CfDiscoveryPayload {
                            accounts,
                            zones,
                            subdomain: sub,
                            r2_enabled,
                        })
                    },
                    Message::CfAccountsLoaded,
                )
            }
            Message::CfAccountsLoaded(res) => {
                self.cf_verifying = false;
                match res {
                    Ok(payload) => {
                        self.cf_accounts = payload
                            .accounts
                            .into_iter()
                            .map(|a| CfAccountOption {
                                id: a.id,
                                name: a.name,
                            })
                            .collect();
                        self.cf_selected_account = self.cf_accounts.first().cloned();
                        self.cf_zones = payload
                            .zones
                            .into_iter()
                            .map(|z| CfZoneOption {
                                id: z.id,
                                name: z.name,
                            })
                            .collect();
                        self.cf_selected_zone = self.cf_zones.first().cloned();
                        self.cf_workers_subdomain = payload.subdomain;
                        self.cf_deploy_error = None;
                        self.cf_step = if payload.r2_enabled {
                            CfWizardStep::Configure
                        } else {
                            CfWizardStep::EnableR2
                        };
                    }
                    Err(err) => {
                        self.cf_deploy_error = Some(sanitize_diagnostics(&err));
                    }
                }
                Task::none()
            }
            Message::CfAccountSelected(acc) => {
                let acc_id = acc.id.clone();
                self.cf_selected_account = Some(acc);
                let token = self.cf_token_input.trim().to_string();
                if token.is_empty() {
                    return Task::none();
                }
                Task::perform(
                    async move {
                        let cf = CloudflareApi::new(&token).map_err(|e| e.to_string())?;
                        let zones = cf.list_zones(&acc_id).await.unwrap_or_default();
                        let sub = cf.get_workers_subdomain(&acc_id).await.ok().flatten();
                        let r2_enabled = cf.check_r2_enabled(&acc_id).await.unwrap_or(true);
                        Ok((zones, sub, r2_enabled))
                    },
                    Message::CfAccountResourcesLoaded,
                )
            }
            Message::CfAccountResourcesLoaded(res) => {
                if let Ok((zones, sub, r2_enabled)) = res {
                    self.cf_zones = zones
                        .into_iter()
                        .map(|z| CfZoneOption {
                            id: z.id,
                            name: z.name,
                        })
                        .collect();
                    self.cf_selected_zone = self.cf_zones.first().cloned();
                    self.cf_workers_subdomain = sub;
                    self.cf_step = if r2_enabled {
                        CfWizardStep::Configure
                    } else {
                        CfWizardStep::EnableR2
                    };
                }
                Task::none()
            }
            Message::CfSiteNameChanged(v) => {
                if !self.cf_script_name_edited {
                    self.cf_script_name = slugify_worker_name(&v);
                }
                self.cf_site_name = v;
                Task::none()
            }
            Message::CfAdminEmailChanged(v) => {
                self.cf_admin_email = v;
                Task::none()
            }
            Message::CfUseCustomDomain(use_custom) => {
                self.cf_use_custom_domain = use_custom;
                Task::none()
            }
            Message::CfZoneSelected(zone) => {
                self.cf_selected_zone = Some(zone);
                Task::none()
            }
            Message::CfSubdomainPrefixChanged(v) => {
                self.cf_subdomain_prefix = v;
                Task::none()
            }
            Message::CfRegionSelected(opt) => {
                self.cf_region = opt.0;
                Task::none()
            }
            Message::CfToggleAdvanced => {
                self.cf_show_advanced = !self.cf_show_advanced;
                Task::none()
            }
            Message::CfScriptNameChanged(v) => {
                self.cf_script_name_edited = !v.trim().is_empty();
                self.cf_script_name = v;
                Task::none()
            }
            Message::CfLocalBundleChanged(v) => {
                self.cf_local_bundle_input = v;
                Task::none()
            }
            Message::CfStartDeploy => {
                if self.cf_deploying {
                    return Task::none();
                }
                let token = self.cf_token_input.trim().to_string();
                let Some(acc) = self.cf_selected_account.clone() else {
                    self.cf_deploy_error =
                        Some("Verify your Cloudflare API token first.".to_string());
                    return Task::none();
                };
                let email = self.cf_admin_email.trim().to_string();
                if email.is_empty() || !email.contains('@') {
                    self.cf_deploy_error =
                        Some("Please enter a valid administrator email.".to_string());
                    return Task::none();
                }
                let site_name = if self.cf_site_name.trim().is_empty() {
                    "Skali".to_string()
                } else {
                    self.cf_site_name.trim().to_string()
                };
                let raw_script = self.cf_script_name.trim().to_ascii_lowercase();
                let script_name = if raw_script.is_empty() {
                    "skali".to_string()
                } else {
                    raw_script
                };
                let custom_domain = if self.cf_use_custom_domain {
                    let Some(zone) = self.cf_selected_zone.clone() else {
                        self.cf_deploy_error = Some(
                            "Select a Cloudflare domain or use free *.workers.dev.".to_string(),
                        );
                        return Task::none();
                    };
                    let prefix = self.cf_subdomain_prefix.trim().trim_matches('.');
                    let host = if prefix.is_empty() {
                        zone.name.clone()
                    } else {
                        format!("{prefix}.{}", zone.name)
                    };
                    Some((host, zone.id))
                } else {
                    None
                };

                let bundle_source = if self.cf_local_bundle_input.trim().is_empty() {
                    BundleSource::LatestGitHubRelease
                } else {
                    BundleSource::LocalZip(PathBuf::from(self.cf_local_bundle_input.trim()))
                };

                self.config.cloudflare_api_token = Some(token.clone());
                let _ = self.config.save();

                self.cf_deploying = true;
                self.cf_op_is_update = false;
                self.cf_deploy_error = None;
                self.cf_deploy_progress = 0.05;
                self.cf_deploy_step = "Starting Cloudflare deployment…".to_string();
                self.cf_deploy_logs.clear();
                self.cf_deploy_logs_copied = false;

                let params = DeployNewParams {
                    api_token: token,
                    account_id: acc.id,
                    instance_name: site_name.clone(),
                    site_name,
                    admin_email: email,
                    default_locale: self.config.language,
                    region: self.cf_region,
                    d1_database_name: format!("{script_name}-db"),
                    r2_bucket_name: format!("{script_name}-media"),
                    script_name,
                    custom_domain,
                    enable_email_binding: false,
                };
                Task::run(
                    deploy_new_stream(params, bundle_source),
                    Message::CfDeployEvent,
                )
            }
            Message::CfStartUpdate(inst_name) => {
                if self.cf_deploying {
                    return Task::none();
                }
                let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == inst_name)
                    .cloned()
                else {
                    return Task::none();
                };
                let token = if !self.cf_token_input.trim().is_empty() {
                    self.cf_token_input.trim().to_string()
                } else if let Some(saved) = self.config.cloudflare_api_token.clone() {
                    saved
                } else {
                    self.tab = Tab::Instances;
                    self.inst_mode = Some(InstanceViewMode::Deploy);
                    self.cf_step = CfWizardStep::Token;
                    self.cf_deploy_error =
                        Some("Enter your Cloudflare API token to update.".to_string());
                    return Task::none();
                };
                let bundle_source = if self.cf_local_bundle_input.trim().is_empty() {
                    BundleSource::LatestGitHubRelease
                } else {
                    BundleSource::LocalZip(PathBuf::from(self.cf_local_bundle_input.trim()))
                };

                self.tab = Tab::Instances;
                self.cf_deploying = true;
                self.cf_op_is_update = true;
                self.cf_deploy_error = None;
                self.cf_deploy_progress = 0.1;
                self.cf_deploy_step = format!("Updating {}…", inst.name);
                self.cf_deploy_logs.clear();
                self.cf_deploy_logs_copied = false;
                Task::run(
                    update_instance_stream(token, inst, bundle_source),
                    Message::CfDeployEvent,
                )
            }
            Message::CfStartRollback(inst_name) => {
                if self.cf_deploying {
                    return Task::none();
                }
                let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == inst_name)
                    .cloned()
                else {
                    return Task::none();
                };
                let Some(token) = (!self.cf_token_input.trim().is_empty())
                    .then(|| self.cf_token_input.trim().to_string())
                    .or_else(|| self.config.cloudflare_api_token.clone())
                else {
                    self.cf_deploy_error =
                        Some("Enter your Cloudflare API token to roll back.".to_string());
                    return Task::none();
                };

                self.cf_deploying = true;
                self.cf_deploy_error = None;
                self.cf_deploy_progress = 0.5;
                self.cf_deploy_step = format!("Rolling back {}…", inst.name);
                self.cf_deploy_logs.clear();
                self.cf_deploy_logs_copied = false;
                Task::run(
                    rollback_instance_stream(token, inst),
                    Message::CfRollbackEvent,
                )
            }
            Message::CfStartDestroy(inst_name) => {
                if self.cf_deploying {
                    return Task::none();
                }
                if self.inst_remove_confirm_input.trim() != inst_name {
                    return Task::none();
                }
                let Some(inst) = self
                    .config
                    .instances
                    .iter()
                    .find(|i| i.name == inst_name)
                    .cloned()
                else {
                    return Task::none();
                };
                let Some(token) = (!self.cf_token_input.trim().is_empty())
                    .then(|| self.cf_token_input.trim().to_string())
                    .or_else(|| self.config.cloudflare_api_token.clone())
                else {
                    self.inst_mode = Some(InstanceViewMode::Deploy);
                    self.cf_step = CfWizardStep::Token;
                    self.cf_deploy_error = Some(
                        "Enter your Cloudflare API token to delete Cloudflare resources."
                            .to_string(),
                    );
                    return Task::none();
                };

                self.inst_remove_target = None;
                self.inst_remove_confirm_input.clear();
                self.cf_deploying = true;
                self.cf_deploy_error = None;
                self.cf_deploy_progress = 0.1;
                self.cf_deploy_step = format!("Deleting {} from Cloudflare…", inst.name);
                self.cf_deploy_logs.clear();
                self.cf_deploy_logs_copied = false;
                Task::run(
                    destroy_instance_stream(token, inst),
                    Message::CfDestroyEvent,
                )
            }
            Message::CfDeployEvent(ev) => {
                match ev {
                    DeployStreamEvent::Progress(DeployEvent::Step {
                        step,
                        total,
                        message,
                    }) => {
                        self.cf_deploy_progress = (step as f32 / total.max(1) as f32).min(0.95);
                        self.cf_deploy_step = format!("[{step}/{total}] {message}");
                        let log_line = format!("[{step}/{total}] {message}");
                        logging::push_diagnostic_line(&log_line);
                        self.cf_deploy_logs.push(log_line);
                    }
                    DeployStreamEvent::Progress(DeployEvent::Log(line)) => {
                        let clean = sanitize_diagnostics(&line).trim().to_string();
                        logging::push_diagnostic_line(&clean);
                        self.cf_deploy_logs.push(clean);
                    }
                    DeployStreamEvent::Done(res) => {
                        self.cf_deploying = false;
                        let was_update = self.cf_op_is_update;
                        self.cf_op_is_update = false;
                        match res {
                            Ok(deployed) => {
                                self.cf_deploy_progress = 1.0;
                                let name = deployed.instance.name.clone();
                                let url = deployed.instance.base_url.clone();
                                self.instance_web_versions
                                    .insert(name.clone(), deployed.web_version.clone());
                                self.config.upsert_instance(deployed.instance);
                                if !was_update || self.config.active_instance.is_none() {
                                    self.config.active_instance = Some(name.clone());
                                }
                                let _ = self.config.save();
                                let done_msg = format!(
                                    "Ready! Skali Web v{} live at {url}",
                                    deployed.web_version
                                );
                                self.cf_deploy_step = done_msg.clone();
                                self.cf_deploy_logs.push(done_msg);
                                self.cf_last_deployed =
                                    Some((name.clone(), url.clone(), deployed.web_version));
                                self.cf_step = CfWizardStep::Done;
                                self.inst_feedback = Some(format!("✓ {name} → {url}"));
                            }
                            Err(err) => {
                                let clean = sanitize_diagnostics(&err).trim().to_string();
                                logging::push_diagnostic_line(&format!("DEPLOY ERROR: {clean}"));
                                self.cf_deploy_logs.push(format!("ERROR: {clean}"));
                                self.cf_deploy_error = Some(clean);
                            }
                        }
                    }
                }
                Task::none()
            }
            Message::CfRollbackEvent(ev) => {
                match ev {
                    RollbackStreamEvent::Progress(DeployEvent::Step { message, .. })
                    | RollbackStreamEvent::Progress(DeployEvent::Log(message)) => {
                        let clean = sanitize_diagnostics(&message).trim().to_string();
                        logging::push_diagnostic_line(&clean);
                        self.cf_deploy_step = clean.clone();
                        self.cf_deploy_logs.push(clean);
                    }
                    RollbackStreamEvent::Done(res) => {
                        self.cf_deploying = false;
                        match res {
                            Ok((updated_inst, vid)) => {
                                self.cf_deploy_progress = 1.0;
                                if let Some(v) = updated_inst
                                    .cloudflare
                                    .as_ref()
                                    .and_then(|c| c.deployed_web_version.clone())
                                {
                                    self.instance_web_versions
                                        .insert(updated_inst.name.clone(), v);
                                }
                                let name = updated_inst.name.clone();
                                self.config.upsert_instance(*updated_inst);
                                let _ = self.config.save();
                                let msg = format!("Rolled back {name} (CF version {vid})");
                                self.cf_deploy_step = msg.clone();
                                self.cf_deploy_logs.push(msg);
                            }
                            Err(err) => {
                                let clean = sanitize_diagnostics(&err).trim().to_string();
                                logging::push_diagnostic_line(&format!("ROLLBACK ERROR: {clean}"));
                                self.cf_deploy_error = Some(clean);
                            }
                        }
                    }
                }
                Task::none()
            }
            Message::CfDestroyEvent(ev) => {
                match ev {
                    DestroyStreamEvent::Progress(DeployEvent::Step {
                        step,
                        total,
                        message,
                    }) => {
                        self.cf_deploy_progress = (step as f32 / total.max(1) as f32).min(0.95);
                        let line = format!("[{step}/{total}] {message}");
                        self.cf_deploy_step = line.clone();
                        logging::push_diagnostic_line(&line);
                        self.cf_deploy_logs.push(line);
                    }
                    DestroyStreamEvent::Progress(DeployEvent::Log(line)) => {
                        let clean = sanitize_diagnostics(&line).trim().to_string();
                        logging::push_diagnostic_line(&clean);
                        self.cf_deploy_logs.push(clean);
                    }
                    DestroyStreamEvent::Done(Ok(name)) => {
                        self.cf_deploying = false;
                        self.cf_deploy_progress = 1.0;
                        self.config.remove_instance(&name);
                        self.instance_web_versions.remove(&name);
                        self.queue.jobs.retain(|j| j.instance_name != name);
                        let _ = self.queue.save();
                        let _ = self.config.save();
                        let msg = format!("Deleted {name} from Cloudflare and removed from app");
                        self.cf_deploy_step = msg.clone();
                        self.cf_deploy_logs.push(msg.clone());
                        self.inst_feedback = Some(format!("✓ {msg}"));
                    }
                    DestroyStreamEvent::Done(Err(err)) => {
                        self.cf_deploying = false;
                        let clean = sanitize_diagnostics(&err).trim().to_string();
                        logging::push_diagnostic_line(&format!("DELETE ERROR: {clean}"));
                        self.cf_deploy_logs.push(format!("ERROR: {clean}"));
                        self.cf_deploy_error = Some(clean);
                    }
                }
                Task::none()
            }
            Message::CfScanExisting => {
                let token = self.cf_token_input.trim().to_string();
                if token.is_empty() || self.cf_recover_scanning {
                    return Task::none();
                }
                self.cf_recover_scanning = true;
                self.cf_recover_error = None;
                Task::perform(
                    async move {
                        discover_skali_instances(&token)
                            .await
                            .map_err(|e| sanitize_diagnostics(&e.to_string()))
                    },
                    Message::CfExistingScanned,
                )
            }
            Message::CfExistingScanned(res) => {
                self.cf_recover_scanning = false;
                match res {
                    Ok(found) => {
                        self.cf_recover_scanned = true;
                        self.cf_recover_results = found;
                        self.cf_recover_error = None;
                        let token = self.cf_token_input.trim().to_string();
                        if !token.is_empty() {
                            self.config.cloudflare_api_token = Some(token);
                            let _ = self.config.save();
                        }
                    }
                    Err(err) => {
                        self.cf_recover_error = Some(err);
                    }
                }
                Task::none()
            }
            Message::CfAdoptInstance(idx) => {
                if self.cf_deploying {
                    return Task::none();
                }
                let Some(discovered) = self.cf_recover_results.get(idx).cloned() else {
                    return Task::none();
                };
                let token = if !self.cf_token_input.trim().is_empty() {
                    self.cf_token_input.trim().to_string()
                } else if let Some(saved) = self.config.cloudflare_api_token.clone() {
                    saved
                } else {
                    return Task::none();
                };

                let target_norm = normalize_instance_url(&discovered.base_url);
                let existing = self.config.instances.iter().find(|i| {
                    normalize_instance_url(&i.base_url) == target_norm
                        || i.cloudflare.as_ref().is_some_and(|c| {
                            c.account_id == discovered.account_id
                                && c.script_name == discovered.script_name
                        })
                });
                let existing_name = existing.map(|e| e.name.clone());
                let existing_key = existing.map(|e| e.api_key.clone());

                self.cf_deploying = true;
                self.cf_deploy_error = None;
                self.cf_deploy_progress = 0.2;
                self.cf_deploy_step = format!("Recovering {}…", discovered.site_name);
                self.cf_deploy_logs.clear();
                self.cf_deploy_logs_copied = false;
                Task::run(
                    adopt_instance_stream(token, discovered, existing_name, existing_key),
                    Message::CfAdoptEvent,
                )
            }
            Message::CfAdoptEvent(ev) => match ev {
                AdoptStreamEvent::Progress(DeployEvent::Step {
                    step,
                    total,
                    message,
                }) => {
                    self.cf_deploy_progress = (step as f32 / total.max(1) as f32).min(0.95);
                    let line = format!("[{step}/{total}] {message}");
                    self.cf_deploy_step = line.clone();
                    logging::push_diagnostic_line(&line);
                    self.cf_deploy_logs.push(line);
                    Task::none()
                }
                AdoptStreamEvent::Progress(DeployEvent::Log(line)) => {
                    let clean = sanitize_diagnostics(&line).trim().to_string();
                    logging::push_diagnostic_line(&clean);
                    self.cf_deploy_logs.push(clean);
                    Task::none()
                }
                AdoptStreamEvent::Done(res) => {
                    self.cf_deploying = false;
                    match res {
                        Ok(adopted) => {
                            self.cf_deploy_progress = 1.0;
                            let name = adopted.name.clone();
                            let url = adopted.base_url.clone();
                            if let Some(ver) = adopted
                                .cloudflare
                                .as_ref()
                                .and_then(|c| c.deployed_web_version.clone())
                            {
                                self.instance_web_versions.insert(name.clone(), ver);
                            }
                            if !self.cf_token_input.trim().is_empty() {
                                self.config.cloudflare_api_token =
                                    Some(self.cf_token_input.trim().to_string());
                            }
                            self.config.upsert_instance(*adopted);
                            if self.config.active_instance.is_none() {
                                self.config.active_instance = Some(name.clone());
                            }
                            let _ = self.config.save();
                            self.cf_deploy_step = format!("Linked '{name}' ({url})");
                            self.inst_feedback = Some(format!("✓ {name} ({url})"));
                            if !self.cf_recover_results.is_empty()
                                && self.cf_recover_results.iter().all(|item| {
                                    let target_norm = normalize_instance_url(&item.base_url);
                                    self.config.instances.iter().any(|i| {
                                        i.cloudflare.is_some()
                                            && (normalize_instance_url(&i.base_url) == target_norm
                                                || i.cloudflare.as_ref().is_some_and(|c| {
                                                    c.account_id == item.account_id
                                                        && c.script_name == item.script_name
                                                }))
                                    })
                                })
                            {
                                self.inst_mode = None;
                            }
                        }
                        Err(err) => {
                            let clean = sanitize_diagnostics(&err).trim().to_string();
                            logging::push_diagnostic_line(&format!("ADOPT ERROR: {clean}"));
                            self.cf_deploy_logs.push(format!("ERROR: {clean}"));
                            self.cf_deploy_error = Some(clean);
                        }
                    }
                    Task::none()
                }
            },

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
                self.ffmpeg_detecting = true;
                self.ffmpeg_detect_feedback = None;
                self.ffmpeg_update_info = None;
                self.ytdlp_detecting = true;
                self.ytdlp_detect_feedback = None;
                self.ytdlp_update_info = None;
                Task::batch([
                    detect_ffmpeg_task(self.config.clone(), true),
                    detect_ytdlp_task(self.config.clone(), true),
                ])
            }
            Message::ToggleCustomFfmpeg => {
                self.show_custom_ffmpeg = !self.show_custom_ffmpeg;
                Task::none()
            }
            Message::ToggleCustomYtdlp => {
                self.show_custom_ytdlp = !self.show_custom_ytdlp;
                Task::none()
            }
            Message::RedetectFfmpeg => {
                if self.ffmpeg_detecting {
                    return Task::none();
                }
                self.ffmpeg_detecting = true;
                self.ffmpeg_detect_feedback = None;
                self.ffmpeg_update_info = None;
                detect_ffmpeg_task(self.config.clone(), true)
            }
            Message::FfmpegDetected(bins, hw, manual) => {
                self.ffmpeg_detecting = false;
                if manual {
                    let s = strings(self.config.language);
                    self.ffmpeg_detect_feedback = Some(match &bins {
                        Some(b) => (true, format!("✓ {} : {}", s.bin_detected_ok, b.version)),
                        None => (false, format!("✗ {}", s.bin_detected_missing)),
                    });
                }
                self.ffmpeg_bins = bins;
                self.hw_encoders = hw;
                self.probe_pending_jobs_task()
            }
            Message::HwEncodersDetected(hw) => {
                self.hw_encoders = hw;
                Task::none()
            }
            Message::CheckFfmpegUpdate => {
                if self.ffmpeg_checking_update {
                    return Task::none();
                }
                let Some(bins) = self.ffmpeg_bins.clone() else {
                    return Task::none();
                };
                self.ffmpeg_checking_update = true;
                self.ffmpeg_update_info = None;
                Task::perform(
                    async move { check_ffmpeg_update(&bins).await.map_err(|e| e.to_string()) },
                    Message::FfmpegUpdateChecked,
                )
            }
            Message::FfmpegUpdateChecked(res) => {
                self.ffmpeg_checking_update = false;
                self.ffmpeg_update_info = Some(res);
                Task::none()
            }
            Message::StartFfmpegDownload => {
                if self.ffmpeg_downloading {
                    return Task::none();
                }
                self.ffmpeg_downloading = true;
                self.ffmpeg_detect_feedback = None;
                self.ffmpeg_download_status = "Starting download…".to_string();
                Task::run(download_ffmpeg_stream(), Message::FfmpegDownload)
            }
            Message::FfmpegDownload(ev) => match ev {
                FfmpegDownloadEvent::Progress(p) => {
                    self.ffmpeg_download_status = if let Some(total) = p.total_bytes {
                        let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                        format!("{} — {:.0}%", p.stage, pct)
                    } else {
                        p.stage
                    };
                    Task::none()
                }
                FfmpegDownloadEvent::Done(res) => {
                    self.ffmpeg_downloading = false;
                    match res {
                        Ok(bins) => {
                            self.ffmpeg_download_status = format!("FFmpeg {} ready", bins.version);
                            self.ffmpeg_update_info = None;
                            self.ffmpeg_detect_feedback = None;
                            let hw_task = detect_hw_task(bins.clone());
                            self.ffmpeg_bins = Some(bins);
                            hw_task
                        }
                        Err(err) => {
                            self.ffmpeg_download_status = format!("Error: {err}");
                            Task::none()
                        }
                    }
                }
            },
            Message::RedetectYtdlp => {
                if self.ytdlp_detecting {
                    return Task::none();
                }
                self.ytdlp_detecting = true;
                self.ytdlp_detect_feedback = None;
                self.ytdlp_update_info = None;
                detect_ytdlp_task(self.config.clone(), true)
            }
            Message::YtdlpDetected(bin, manual) => {
                self.ytdlp_detecting = false;
                if manual {
                    let s = strings(self.config.language);
                    self.ytdlp_detect_feedback = Some(match &bin {
                        Some(b) => (true, format!("✓ {} : {}", s.bin_detected_ok, b.version)),
                        None => (false, format!("✗ {}", s.bin_detected_missing)),
                    });
                }
                self.ytdlp_bin = bin;
                Task::none()
            }
            Message::CheckYtdlpUpdate => {
                if self.ytdlp_checking_update {
                    return Task::none();
                }
                let Some(bin) = self.ytdlp_bin.clone() else {
                    return Task::none();
                };
                self.ytdlp_checking_update = true;
                self.ytdlp_update_info = None;
                Task::perform(
                    async move { check_ytdlp_update(&bin).await.map_err(|e| e.to_string()) },
                    Message::YtdlpUpdateChecked,
                )
            }
            Message::YtdlpUpdateChecked(res) => {
                self.ytdlp_checking_update = false;
                self.ytdlp_update_info = Some(res);
                Task::none()
            }
            Message::StartYtdlpDownload => {
                if self.ytdlp_downloading {
                    return Task::none();
                }
                self.ytdlp_downloading = true;
                self.ytdlp_detect_feedback = None;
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
                                self.ytdlp_update_info = None;
                                self.ytdlp_detect_feedback = None;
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
            Message::SetUiScale(scale) => {
                self.config.ui_scale = clamp_ui_scale(scale);
                let _ = self.config.save();
                Task::none()
            }
            Message::ZoomIn => {
                let current = clamp_ui_scale(self.config.ui_scale);
                let next = UI_SCALE_PRESETS
                    .iter()
                    .copied()
                    .find(|&p| p > current + 0.01)
                    .unwrap_or(*UI_SCALE_PRESETS.last().unwrap_or(&1.4));
                self.config.ui_scale = clamp_ui_scale(next);
                let _ = self.config.save();
                Task::none()
            }
            Message::ZoomOut => {
                let current = clamp_ui_scale(self.config.ui_scale);
                let prev = UI_SCALE_PRESETS
                    .iter()
                    .rev()
                    .copied()
                    .find(|&p| p < current - 0.01)
                    .unwrap_or(*UI_SCALE_PRESETS.first().unwrap_or(&0.9));
                self.config.ui_scale = clamp_ui_scale(prev);
                let _ = self.config.save();
                Task::none()
            }
            Message::ZoomReset => {
                self.config.ui_scale = 1.0;
                let _ = self.config.save();
                Task::none()
            }
            Message::OpenLogsFolder => {
                if let Ok(dir) = AppConfig::log_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    open_external_detached(dir);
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
                if self.yt_analyzing || self.ffmpeg_bins.is_none() {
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
                if self.ytdlp_bin.is_none() || self.ffmpeg_bins.is_none() {
                    return Task::none();
                }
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
                        self.yt_allow_download,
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

    fn build_diagnostic_report(&self) -> String {
        let active_web_ver = self
            .config
            .active_instance_config()
            .and_then(|i| self.instance_web_versions.get(&i.name))
            .cloned();
        let ffmpeg_info = self
            .ffmpeg_bins
            .as_ref()
            .map(|b| format!("{} ({:?})", b.version, b.source))
            .unwrap_or_else(|| "missing".to_string());
        let hw_encoders = self
            .hw_encoders
            .iter()
            .map(|e| e.label())
            .collect::<Vec<_>>()
            .join(", ");
        let mut ctx_parts = Vec::new();
        if let Some(err) = &self.cf_deploy_error {
            ctx_parts.push(format!("deploy_error={err}"));
        }
        if let Some(err) = &self.yt_error {
            ctx_parts.push(format!("yt_error={err}"));
        }
        let mut logs = logging::recent_logs_sanitized();
        if !self.cf_deploy_logs.is_empty() {
            logs.push_str("\n--- Deploy logs ---\n");
            logs.push_str(&self.cf_deploy_logs.join("\n"));
        }
        format_diagnostic_report(&DiagnosticReportInput {
            app_version: APP_VERSION.to_string(),
            web_version: active_web_ver,
            ffmpeg_info,
            hw_encoders,
            context_summary: ctx_parts.join(" | "),
            recent_logs: logs,
        })
    }

    fn view(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        let brand: Element<'_, Message> = {
            let brand_row = row![
                svg(svg::Handle::from_memory(NAVBAR_LOGO_SVG))
                    .width(24)
                    .height(22),
                text("Skali")
                    .size(18)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
            ]
            .spacing(6)
            .align_y(Alignment::Center);
            if USE_CUSTOM_TITLEBAR {
                mouse_area(brand_row)
                    .on_press(Message::WindowTitlebarPress)
                    .into()
            } else {
                brand_row.into()
            }
        };

        let drag_spacer: Element<'_, Message> = if USE_CUSTOM_TITLEBAR {
            mouse_area(
                container(Space::new())
                    .width(Length::Fill)
                    .height(Length::Fixed(34.0)),
            )
            .on_press(Message::WindowTitlebarPress)
            .into()
        } else {
            Space::new().width(Length::Fill).into()
        };

        let mut nav_row = row![
            brand,
            Space::new().width(18),
            tab_btn(s.tab_publish, self.tab == Tab::Publish, Tab::Publish),
            tab_btn(s.tab_youtube, self.tab == Tab::YouTube, Tab::YouTube),
            tab_btn(s.tab_instances, self.tab == Tab::Instances, Tab::Instances),
            tab_btn(s.tab_settings, self.tab == Tab::Settings, Tab::Settings),
            drag_spacer,
            button(
                text(match self.config.language {
                    Language::Fr => "FR",
                    Language::En => "EN",
                })
                .size(12)
            )
            .on_press(Message::ToggleLanguage)
            .padding([5, 10])
            .style(secondary_btn),
        ]
        .spacing(6)
        .align_y(Alignment::Center);

        if USE_CUSTOM_TITLEBAR {
            let vsep = container(Space::new())
                .width(Length::Fixed(1.0))
                .height(Length::Fixed(18.0))
                .style(|_| container::Style {
                    background: Some(Background::Color(Color::from_rgb8(0x25, 0x29, 0x34))),
                    ..Default::default()
                });
            let max_svg = if self.window_maximized {
                WIN_RESTORE_SVG
            } else {
                WIN_MAX_SVG
            };
            nav_row = nav_row
                .push(Space::new().width(4))
                .push(vsep)
                .push(Space::new().width(4))
                .push(
                    button(
                        svg(svg::Handle::from_memory(WIN_MIN_SVG))
                            .width(12)
                            .height(12),
                    )
                    .on_press(Message::WindowMinimize)
                    .padding([8, 12])
                    .style(win_ctrl_btn),
                )
                .push(
                    button(svg(svg::Handle::from_memory(max_svg)).width(12).height(12))
                        .on_press(Message::WindowToggleMaximize)
                        .padding([8, 12])
                        .style(win_ctrl_btn),
                )
                .push(
                    button(
                        svg(svg::Handle::from_memory(WIN_CLOSE_SVG))
                            .width(12)
                            .height(12),
                    )
                    .on_press(Message::WindowClose)
                    .padding([8, 12])
                    .style(win_close_btn),
                );
        }

        let nav_bar = container(nav_row)
            .padding(if USE_CUSTOM_TITLEBAR {
                [6, 10]
            } else {
                [10, 20]
            })
            .width(Length::Fill)
            .style(navbar_box);

        let mut shell = column![nav_bar, rule::horizontal(1)];

        // Discreet update banner when App or active Web instance is behind latest GitHub release
        if !self.update_banner_dismissed
            && let Some(rel) = &self.latest_release
        {
            let app_has_update = is_version_newer(&rel.version, APP_VERSION);
            let active_inst = self.config.active_instance_config();
            let active_web_ver = active_inst
                .and_then(|i| self.instance_web_versions.get(&i.name))
                .map(String::as_str);
            let web_has_update = active_web_ver
                .map(|v| is_version_newer(&rel.version, v))
                .unwrap_or(false);

            if app_has_update || web_has_update {
                let mut msg_parts = Vec::new();
                if app_has_update {
                    msg_parts.push(format!("{}: v{}", s.update_app_badge, rel.version));
                }
                if web_has_update && let Some(inst) = active_inst {
                    msg_parts.push(format!(
                        "{} ({}): v{}",
                        s.update_web_badge, inst.name, rel.version
                    ));
                }
                let mut actions = row![].spacing(8).align_y(Alignment::Center);
                if web_has_update
                    && let Some(inst) = active_inst
                    && inst.cloudflare.is_some()
                {
                    actions = actions.push(
                        button(text(s.update_now).size(12))
                            .on_press_maybe(
                                (!self.cf_deploying)
                                    .then(|| Message::CfStartUpdate(inst.name.clone())),
                            )
                            .padding([5, 11])
                            .style(primary_btn),
                    );
                }
                if app_has_update {
                    if rel.app_asset.is_some() {
                        actions = actions.push(
                            button(
                                text(if self.app_updating {
                                    s.update_app_downloading
                                } else {
                                    s.update_app_now
                                })
                                .size(12),
                            )
                            .on_press_maybe((!self.app_updating).then_some(Message::StartAppUpdate))
                            .padding([5, 11])
                            .style(if self.app_updating {
                                secondary_btn
                            } else {
                                primary_btn
                            }),
                        );
                        actions = actions.push(
                            button(text(s.release_notes).size(12))
                                .on_press(Message::OpenUrl(rel.html_url.clone()))
                                .padding([5, 10])
                                .style(secondary_btn),
                        );
                    } else {
                        actions = actions.push(
                            button(text(s.download_release).size(12))
                                .on_press(Message::OpenUrl(rel.html_url.clone()))
                                .padding([5, 11])
                                .style(secondary_btn),
                        );
                    }
                }
                actions = actions.push(
                    button(text(s.close).size(12))
                        .on_press(Message::DismissUpdateBanner)
                        .padding([5, 9])
                        .style(secondary_btn),
                );

                let mut upd_col = column![
                    row![
                        text(msg_parts.join("  ·  "))
                            .size(14)
                            .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                        Space::new().width(Length::Fill),
                        actions,
                    ]
                    .spacing(10)
                    .align_y(Alignment::Center),
                ]
                .spacing(4);

                if !self.app_update_status.is_empty() {
                    let is_err = self.app_update_status.starts_with("Error:");
                    upd_col =
                        upd_col.push(text(&self.app_update_status).size(12).color(if is_err {
                            Color::from_rgb8(0xFC, 0xA5, 0xA5)
                        } else {
                            Color::from_rgb8(0xE5, 0xE7, 0xEB)
                        }));
                }
                if let Some(cmd) = &self.app_update_install_cmd {
                    upd_col = upd_col.push(
                        row![
                            text(cmd)
                                .size(12)
                                .font(Font::MONOSPACE)
                                .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                            button(
                                text(if self.app_update_cmd_copied {
                                    s.copied_short
                                } else {
                                    s.copy_command
                                })
                                .size(12),
                            )
                            .on_press(Message::CopyAppUpdateCommand)
                            .padding([3, 8])
                            .style(secondary_btn),
                        ]
                        .spacing(8)
                        .align_y(Alignment::Center),
                    );
                }

                let upd_bar = container(upd_col)
                    .padding([8, 20])
                    .width(Length::Fill)
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x22, 0x1B, 0x0B))),
                        border: Border {
                            color: Color::from_rgb8(0x52, 0x3D, 0x14),
                            width: 0.0,
                            radius: 0.0.into(),
                        },
                        ..Default::default()
                    });
                shell = shell.push(upd_bar).push(rule::horizontal(1));
            }
        }

        let body: Element<'_, Message> = match self.tab {
            Tab::Publish => self.view_publish(),
            Tab::YouTube => self.view_youtube(),
            Tab::Instances => self.view_instances(),
            Tab::Settings => self.view_settings(),
        };

        shell = shell.push(
            container(body)
                .padding([18, 22])
                .width(Length::Fill)
                .height(Length::Fill),
        );

        // Optional inline bug-report helper bar right above the footer
        if self.show_bug_report {
            let bug_panel = container(
                row![
                    column![
                        text(s.report_bug)
                            .size(14)
                            .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                        text(s.report_bug_hint)
                            .size(12)
                            .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                    ]
                    .spacing(3)
                    .width(Length::Fill),
                    button(text(s.open_github_issue).size(12))
                        .on_press(Message::OpenGithubBugReport)
                        .padding([6, 12])
                        .style(primary_btn),
                    button(
                        text(if self.bug_copied {
                            s.copied_diagnostics
                        } else {
                            s.copy_diagnostics
                        })
                        .size(12)
                    )
                    .on_press(Message::CopyDiagnosticReport)
                    .padding([6, 12])
                    .style(secondary_btn),
                    button(text(s.close).size(12))
                        .on_press(Message::ToggleBugReport)
                        .padding([6, 10])
                        .style(secondary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            )
            .padding([10, 20])
            .width(Length::Fill)
            .style(surface_box);
            shell = shell.push(rule::horizontal(1)).push(bug_panel);
        }

        // Discreet footer bar: copyright, version, website, GitHub, and bug report
        let site_label = match self.config.language {
            Language::Fr => "Site",
            Language::En => "Website",
        };
        let footer_bar = container(
            row![
                button(text(format!("© 2026 Skali  ·  v{APP_VERSION}  ·  MIT")).size(12))
                    .on_press(Message::ToggleAbout)
                    .padding([2, 4])
                    .style(footer_link_btn),
                Space::new().width(Length::Fill),
                button(text(s.about).size(12))
                    .on_press(Message::ToggleAbout)
                    .padding([2, 6])
                    .style(footer_link_btn),
                text("·").size(12).color(Color::from_rgb8(0x4B, 0x55, 0x63)),
                button(text(site_label).size(12))
                    .on_press(Message::OpenUrl("https://skali.dppst.com".to_string()))
                    .padding([2, 6])
                    .style(footer_link_btn),
                text("·").size(12).color(Color::from_rgb8(0x4B, 0x55, 0x63)),
                button(text("GitHub").size(12))
                    .on_press(Message::OpenUrl(
                        "https://github.com/toorop/skali".to_string()
                    ))
                    .padding([2, 6])
                    .style(footer_link_btn),
                text("·").size(12).color(Color::from_rgb8(0x4B, 0x55, 0x63)),
                with_tip(
                    button(text(s.report_bug).size(12))
                        .on_press(Message::ToggleBugReport)
                        .padding([2, 6])
                        .style(footer_link_btn),
                    s.report_bug_tip,
                    tooltip::Position::Top,
                ),
            ]
            .spacing(4)
            .align_y(Alignment::Center),
        )
        .padding([7, 20])
        .width(Length::Fill)
        .style(navbar_box);

        let base_shell: Element<'_, Message> =
            shell.push(rule::horizontal(1)).push(footer_bar).into();

        let full_shell: Element<'_, Message> = if self.show_about {
            stack![base_shell, self.view_about_modal()].into()
        } else {
            base_shell
        };

        if USE_CUSTOM_TITLEBAR && !self.window_maximized {
            wrap_with_frameless_resize(full_shell)
        } else {
            full_shell
        }
    }

    fn view_about_modal(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        let version_status: Element<'_, Message> = if let Some(rel) = &self.latest_release {
            if is_version_newer(&rel.version, APP_VERSION) {
                text(format!("{} (v{})", s.about_update_available, rel.version))
                    .size(12)
                    .color(Color::from_rgb8(0xF5, 0x9E, 0x0B))
                    .into()
            } else {
                text(s.about_up_to_date)
                    .size(12)
                    .color(Color::from_rgb8(0x34, 0xD3, 0x99))
                    .into()
            }
        } else {
            Space::new().into()
        };

        let ffmpeg_val = if self.ffmpeg_detecting {
            s.bin_status_detecting.to_string()
        } else if let Some(bins) = &self.ffmpeg_bins {
            if bins.version.trim().is_empty() {
                s.bin_status_installed.to_string()
            } else {
                bins.version.clone()
            }
        } else {
            s.bin_status_missing.to_string()
        };

        let ytdlp_val = if self.ytdlp_detecting {
            s.bin_status_detecting.to_string()
        } else if let Some(bin) = &self.ytdlp_bin {
            if bin.version.trim().is_empty() {
                s.bin_status_installed.to_string()
            } else {
                bin.version.clone()
            }
        } else {
            s.bin_status_missing.to_string()
        };

        let platform_val = format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH);

        let info_row = |label: &'static str, value: String| -> Element<'_, Message> {
            row![
                text(label)
                    .size(13)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3))
                    .width(Length::Fixed(110.0)),
                text(value)
                    .size(13)
                    .color(Color::from_rgb8(0xE5, 0xE7, 0xEB))
                    .width(Length::Fill),
            ]
            .spacing(10)
            .align_y(Alignment::Center)
            .into()
        };

        let header = row![
            svg(svg::Handle::from_memory(NAVBAR_LOGO_SVG))
                .width(34)
                .height(31),
            column![
                row![
                    text(s.about_title)
                        .size(18)
                        .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                    container(
                        text(format!("v{APP_VERSION}"))
                            .size(11)
                            .color(Color::from_rgb8(0xF5, 0x9E, 0x0B))
                    )
                    .padding([2, 7])
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgba8(
                            0xF5, 0x9E, 0x0B, 0.14
                        ))),
                        border: Border {
                            color: Color::from_rgba8(0xF5, 0x9E, 0x0B, 0.35),
                            width: 1.0,
                            radius: 999.0.into(),
                        },
                        ..Default::default()
                    }),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
                version_status,
            ]
            .spacing(2)
            .width(Length::Fill),
            button(text("×").size(16))
                .on_press(Message::CloseAbout)
                .padding([2, 8])
                .style(secondary_btn),
        ]
        .spacing(12)
        .align_y(Alignment::Center);

        let card = container(
            column![
                header,
                text(s.about_tagline)
                    .size(13)
                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                rule::horizontal(1),
                column![
                    info_row(s.about_version, format!("v{APP_VERSION}")),
                    info_row(s.about_license, "MIT (Open Source)".to_string()),
                    info_row(s.about_platform, platform_val),
                    info_row("FFmpeg", ffmpeg_val),
                    info_row("yt-dlp", ytdlp_val),
                ]
                .spacing(6),
                rule::horizontal(1),
                row![
                    button(text(s.about_website).size(12))
                        .on_press(Message::OpenUrl("https://skali.dppst.com".to_string()))
                        .padding([6, 10])
                        .style(secondary_btn),
                    button(text("GitHub").size(12))
                        .on_press(Message::OpenUrl(
                            "https://github.com/toorop/skali".to_string()
                        ))
                        .padding([6, 10])
                        .style(secondary_btn),
                    button(text(s.about_mit_license).size(12))
                        .on_press(Message::OpenUrl(
                            "https://github.com/toorop/skali/blob/main/LICENSE".to_string()
                        ))
                        .padding([6, 10])
                        .style(secondary_btn),
                    button(text(s.check_updates).size(12))
                        .on_press_maybe((!self.checking_updates).then_some(Message::CheckUpdates))
                        .padding([6, 10])
                        .style(secondary_btn),
                ]
                .spacing(6),
                row![
                    text("© 2026 Skali")
                        .size(12)
                        .color(Color::from_rgb8(0x6B, 0x72, 0x80)),
                    Space::new().width(Length::Fill),
                    button(text(s.close).size(13))
                        .on_press(Message::CloseAbout)
                        .padding([6, 14])
                        .style(primary_btn),
                ]
                .align_y(Alignment::Center),
            ]
            .spacing(12),
        )
        .padding(20)
        .width(Length::Fixed(520.0))
        .style(|_| container::Style {
            background: Some(Background::Color(Color::from_rgb8(0x14, 0x17, 0x1F))),
            border: Border {
                color: Color::from_rgb8(0x2A, 0x2F, 0x3D),
                width: 1.0,
                radius: 10.0.into(),
            },
            ..Default::default()
        });

        opaque(
            mouse_area(
                center(opaque(card))
                    .width(Length::Fill)
                    .height(Length::Fill)
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgba8(
                            0x06, 0x07, 0x0B, 0.72,
                        ))),
                        ..Default::default()
                    }),
            )
            .on_press(Message::CloseAbout),
        )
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
        if !self.ffmpeg_detecting && self.ffmpeg_bins.is_none() {
            content = content.push(action_banner(
                s.no_ffmpeg_title,
                s.no_ffmpeg_warn,
                s.no_ffmpeg_cta,
                &self.ffmpeg_download_status,
                (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload),
            ));
        }
        if !self.ytdlp_detecting && self.ytdlp_bin.is_none() {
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

        let ffmpeg_ready = self.ffmpeg_bins.is_some();
        let has_ytdlp = self.ytdlp_bin.is_some();
        let has_runnable = self.queue.jobs.iter().any(|j| {
            let runnable_status = matches!(
                j.status,
                JobStatus::Pending | JobStatus::Downloading | JobStatus::Uploading
            );
            let needs_ytdlp = j.youtube_source.is_some()
                && (j.source_path.as_os_str().is_empty() || !j.source_path.exists());
            runnable_status && (!needs_ytdlp || has_ytdlp)
        });
        let has_completed = self
            .queue
            .jobs
            .iter()
            .any(|j| j.status == JobStatus::Completed);
        let can_start = self.running_job_id.is_none()
            && ffmpeg_ready
            && !self.config.instances.is_empty()
            && has_runnable;

        let actions_group = row![
            button(text(s.add_videos).size(14))
                .on_press_maybe(ffmpeg_ready.then_some(Message::PickFiles))
                .padding([7, 13])
                .style(if ffmpeg_ready && !has_runnable {
                    primary_btn
                } else {
                    secondary_btn
                }),
            button(text(s.start_queue).size(14))
                .on_press_maybe(can_start.then_some(Message::StartQueue))
                .padding([7, 13])
                .style(if can_start {
                    primary_btn
                } else {
                    secondary_btn
                }),
            button(text(s.clear_completed).size(14))
                .on_press_maybe(has_completed.then_some(Message::ClearCompleted))
                .padding([7, 12])
                .style(secondary_btn),
        ]
        .spacing(8)
        .align_y(Alignment::Center);

        let selectors_group = row![
            text(format!("{}:", s.preset))
                .size(12)
                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            tooltip(
                pick_list(
                    presets,
                    Some(PresetOption(self.config.default_preset, lang)),
                    Message::SelectDefaultPreset
                )
                .width(Length::Fixed(176.0))
                .text_size(14)
                .padding([6, 10])
                .style(clean_pick_list),
                container(
                    text(s.preset_tooltip)
                        .size(12)
                        .color(Color::from_rgb8(0xEC, 0xEE, 0xF2))
                )
                .padding([6, 10])
                .style(tooltip_box),
                tooltip::Position::Bottom,
            )
            .gap(6),
            Space::new().width(6),
            text(format!("{}:", s.target))
                .size(12)
                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            tooltip(
                pick_list(instance_names, active_name, Message::SelectActiveInstance)
                    .width(Length::Fixed(152.0))
                    .text_size(14)
                    .padding([6, 10])
                    .style(clean_pick_list),
                container(
                    text(target_tip)
                        .size(12)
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

        let toolbar = row![actions_group, selectors_group]
            .spacing(16)
            .align_y(Alignment::Center)
            .wrap();

        content = content.push(toolbar);

        let hovering = ffmpeg_ready && self.hovering_file;
        let drop_label = if !ffmpeg_ready {
            if self.ffmpeg_detecting {
                s.bin_status_detecting
            } else {
                s.drop_disabled_no_ffmpeg
            }
        } else if hovering {
            s.drop_active
        } else {
            s.drop_hint
        };
        let drop_zone = button(
            container(text(drop_label).size(14).color(if !ffmpeg_ready {
                Color::from_rgb8(0x5E, 0x65, 0x75)
            } else if hovering {
                Color::from_rgb8(0xEC, 0xEE, 0xF2)
            } else {
                Color::from_rgb8(0x8C, 0x93, 0xA3)
            }))
            .width(Length::Fill)
            .padding([22, 16])
            .center_x(Length::Fill),
        )
        .on_press_maybe(ffmpeg_ready.then_some(Message::PickFiles))
        .width(Length::Fill)
        .padding(0)
        .style(move |_theme, status| {
            let hovered = ffmpeg_ready && (hovering || matches!(status, button::Status::Hovered));
            button::Style {
                background: Some(Background::Color(if !ffmpeg_ready {
                    Color::from_rgb8(0x0E, 0x10, 0x15)
                } else if hovered {
                    Color::from_rgb8(0x18, 0x1B, 0x23)
                } else {
                    Color::from_rgb8(0x12, 0x14, 0x1A)
                })),
                text_color: Color::from_rgb8(0x9A, 0xA0, 0xAD),
                border: Border {
                    color: if !ffmpeg_ready {
                        Color::from_rgb8(0x1D, 0x20, 0x29)
                    } else if hovering {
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

        if let Some(notice) = &self.publish_notice {
            content = content.push(
                container(
                    row![
                        text(notice)
                            .size(13)
                            .color(Color::from_rgb8(0xFD, 0xE6, 0x8A)),
                        Space::new().width(Length::Fill),
                        button(text(s.close).size(12))
                            .on_press(Message::DismissPublishNotice)
                            .padding([4, 9])
                            .style(secondary_btn),
                    ]
                    .spacing(10)
                    .align_y(Alignment::Center),
                )
                .padding([9, 14])
                .width(Length::Fill)
                .style(|_| container::Style {
                    background: Some(Background::Color(Color::from_rgb8(0x2A, 0x1F, 0x0B))),
                    border: Border {
                        color: Color::from_rgb8(0x6B, 0x4E, 0x16),
                        width: 1.0,
                        radius: 6.0.into(),
                    },
                    ..Default::default()
                }),
            );
        }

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
                    button(text(s.open_in_browser).size(12))
                        .on_press(Message::OpenUrl(url.clone()))
                        .padding([5, 10])
                        .style(primary_btn),
                );
            }
            if job.status == JobStatus::Failed {
                actions = actions.push(
                    button(text(s.retry).size(12))
                        .on_press(Message::RetryJob(job.id.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                );
            }
            if self.running_job_id.as_deref() == Some(&job.id) {
                actions = actions.push(
                    button(text(s.cancel).size(12))
                        .on_press(Message::CancelJob(job.id.clone()))
                        .padding([5, 10])
                        .style(danger_btn),
                );
            } else {
                actions = actions.push(
                    button(text(s.remove).size(12))
                        .on_press(Message::RemoveJob(job.id.clone()))
                        .padding([5, 10])
                        .style(danger_btn),
                );
            }

            let status_pill = container(text(status_text).size(12).color(badge_fg))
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

            let is_running = self.running_job_id.as_deref() == Some(&job.id);
            let can_toggle_download = !is_running
                && matches!(job.status, JobStatus::Pending | JobStatus::Failed)
                && !job.work_dir.join("hls").join("master.m3u8").exists();

            let mut meta_row = row![
                text(&job.instance_name)
                    .size(12)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                status_pill,
            ]
            .spacing(8)
            .align_y(Alignment::Center);

            if can_toggle_download {
                let job_id_dl = job.id.clone();
                meta_row = meta_row.push(
                    checkbox(job.metadata.allow_download)
                        .label(s.allow_download_job)
                        .on_toggle(move |v| Message::ToggleJobAllowDownload(job_id_dl.clone(), v))
                        .size(14)
                        .text_size(12),
                );
            } else if job.metadata.allow_download {
                meta_row = meta_row.push(
                    container(
                        text(s.allow_download_badge)
                            .size(11)
                            .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                    )
                    .padding([2, 7])
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x2A, 0x1F, 0x0B))),
                        border: Border {
                            color: Color::from_rgb8(0x6B, 0x4E, 0x16),
                            width: 1.0,
                            radius: 99.0.into(),
                        },
                        ..Default::default()
                    }),
                );
            }

            let mut card_col = column![
                row![
                    column![
                        text(file_name)
                            .size(15)
                            .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
                        meta_row,
                    ]
                    .spacing(5),
                    Space::new().width(Length::Fill),
                    actions,
                ]
                .align_y(Alignment::Center),
                progress_bar(0.0..=100.0, pct).girth(4),
            ]
            .spacing(9);

            // Contextual, ephemeral pre-publish storage & R2 cost hint (only while Pending)
            if can_toggle_download
                && job.status == JobStatus::Pending
                && let Some(probe) = self.pending_probes.get(&job.id)
            {
                let est = estimate_encoded_storage(probe, job.preset, job.metadata.allow_download);
                if est.total_bytes > 0 {
                    let size_str = format_decimal_size(est.total_bytes, self.config.language);
                    let cost_str =
                        format_marginal_r2_cost(est.marginal_monthly_usd, self.config.language);
                    let summary = format!("~{size_str} · {cost_str} {}", s.job_estimate_r2_note);
                    let mut est_row = row![
                        text(summary)
                            .size(11.5)
                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    ]
                    .spacing(10)
                    .align_y(Alignment::Center);

                    if let Some(inst) = self
                        .config
                        .instances
                        .iter()
                        .find(|i| i.name == job.instance_name)
                    {
                        let admin_url = format!("{}/admin", inst.base_url.trim_end_matches('/'));
                        est_row = est_row.push(Space::new().width(Length::Fill)).push(
                            button(text(s.job_estimate_storage_link).size(11.5))
                                .on_press(Message::OpenUrl(admin_url))
                                .padding([1, 4])
                                .style(footer_link_btn),
                        );
                    }
                    card_col = card_col.push(est_row);
                }
            }

            if job.status == JobStatus::Completed
                && let Some(yt) = &job.youtube_source
                && yt.was_unlisted
            {
                let studio_url = format!("https://studio.youtube.com/video/{}/edit", yt.video_id);
                card_col = card_col.push(
                    container(
                        row![
                            text(s.yt_unlisted_reminder)
                                .size(12)
                                .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                            Space::new().width(Length::Fill),
                            button(text(s.yt_open_studio).size(12))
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
        if !self.ffmpeg_detecting && self.ffmpeg_bins.is_none() {
            content = content.push(action_banner(
                s.no_ffmpeg_title,
                s.no_ffmpeg_warn,
                s.no_ffmpeg_cta,
                &self.ffmpeg_download_status,
                (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload),
            ));
        }
        if !self.ytdlp_detecting && self.ytdlp_bin.is_none() {
            content = content.push(action_banner(
                s.no_ytdlp_title,
                s.no_ytdlp_warn,
                s.no_ytdlp_cta,
                &self.ytdlp_download_status,
                (!self.ytdlp_downloading).then_some(Message::StartYtdlpDownload),
            ));
        }

        let yt_ready = self.ytdlp_bin.is_some() && self.ffmpeg_bins.is_some();
        if !yt_ready {
            if self.ffmpeg_detecting || self.ytdlp_detecting {
                content = content.push(
                    container(
                        text(s.bin_status_detecting)
                            .size(14)
                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    )
                    .padding(20)
                    .width(Length::Fill)
                    .style(surface_box),
                );
            }
            return content.into();
        }

        let can_analyze = !self.yt_analyzing && !self.yt_url_input.trim().is_empty();

        let search_card = container(
            column![
                row![
                    text_input(s.yt_url_placeholder, &self.yt_url_input)
                        .on_input(Message::YtUrlChanged)
                        .on_submit(Message::AnalyzeYoutube)
                        .size(14)
                        .padding([8, 10])
                        .style(clean_input),
                    button(
                        text(if self.yt_analyzing {
                            s.yt_analyzing
                        } else {
                            s.yt_analyze
                        })
                        .size(14)
                    )
                    .on_press_maybe(can_analyze.then_some(Message::AnalyzeYoutube))
                    .padding([8, 14])
                    .style(primary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
                row![
                    text(format!("{}:", s.yt_cookies_label))
                        .size(12)
                        .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    pick_list(
                        BrowserCookieOption::ALL,
                        Some(self.yt_cookie_opt),
                        Message::YtCookieSelected
                    )
                    .text_size(14)
                    .padding([5, 10])
                    .style(clean_pick_list),
                    text(s.yt_cookies_hint)
                        .size(12)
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
                container(text(err).size(14).color(Color::from_rgb8(0xFC, 0xA5, 0xA5)))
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
                    .size(14)
                    .color(Color::from_rgb8(0xD4, 0xD8, 0xE2)),
                Space::new().width(Length::Fill),
                checkbox(self.yt_allow_download)
                    .label(s.allow_download_job)
                    .on_toggle(Message::ToggleYoutubeAllowDownload)
                    .size(15)
                    .text_size(12),
                button(text(s.yt_select_all).size(12))
                    .on_press(Message::SelectAllYoutube)
                    .padding([5, 10])
                    .style(secondary_btn),
                button(text(s.yt_select_none).size(12))
                    .on_press(Message::SelectNoneYoutube)
                    .padding([5, 10])
                    .style(secondary_btn),
                button(text(format!("{} ({})", s.yt_import_selected, selected_count)).size(14))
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
                            .size(15)
                            .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
                        text(meta_parts.join(" · "))
                            .size(12)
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
                                .size(12)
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
                        .size(14)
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
        let lang = self.config.language;

        let mode_bar = row![
            with_tip(
                button(text(s.inst_mode_deploy).size(14))
                    .on_press(Message::SetInstanceMode(InstanceViewMode::Deploy))
                    .padding([7, 14])
                    .style(if self.inst_mode == Some(InstanceViewMode::Deploy) {
                        primary_btn
                    } else {
                        secondary_btn
                    }),
                s.inst_mode_deploy_tip,
                tooltip::Position::Bottom,
            ),
            with_tip(
                button(text(s.inst_mode_connect).size(14))
                    .on_press(Message::SetInstanceMode(InstanceViewMode::Connect))
                    .padding([7, 14])
                    .style(if self.inst_mode == Some(InstanceViewMode::Connect) {
                        primary_btn
                    } else {
                        secondary_btn
                    }),
                s.inst_mode_connect_tip,
                tooltip::Position::Bottom,
            ),
            Space::new().width(Length::Fill),
            text(self.inst_feedback.as_deref().unwrap_or(""))
                .size(12)
                .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
        ]
        .spacing(8)
        .align_y(Alignment::Center);

        let setup_panel: Option<Element<'_, Message>> = match self.inst_mode {
            None => None,
            Some(InstanceViewMode::Connect) => {
                let mut connect_col = column![
                    row![
                        text(s.inst_mode_connect)
                            .size(16)
                            .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                        Space::new().width(Length::Fill),
                        button(text("✕").size(12))
                            .on_press(Message::CloseInstancePanel)
                            .padding([3, 8])
                            .style(secondary_btn),
                    ]
                    .align_y(Alignment::Center),
                    text(s.cf_recover_title)
                        .size(14)
                        .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                    text(s.cf_recover_hint)
                        .size(12)
                        .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                    row![
                        button(text(s.cf_create_token).size(14))
                            .on_press(Message::OpenUrl(CF_API_TOKEN_CREATE_URL.to_string()))
                            .padding([7, 12])
                            .style(secondary_btn),
                    ]
                    .spacing(8)
                    .align_y(Alignment::Center),
                    row![
                        text_input(s.cf_token_placeholder, &self.cf_token_input)
                            .on_input(Message::CfTokenChanged)
                            .on_submit(Message::CfScanExisting)
                            .secure(true)
                            .size(14)
                            .padding([8, 10])
                            .style(clean_input),
                        button(
                            text(if self.cf_recover_scanning {
                                s.cf_recover_scanning
                            } else {
                                s.cf_recover_scan_btn
                            })
                            .size(14)
                        )
                        .on_press_maybe(
                            (!self.cf_recover_scanning && !self.cf_token_input.trim().is_empty())
                                .then_some(Message::CfScanExisting)
                        )
                        .padding([8, 14])
                        .style(primary_btn),
                    ]
                    .spacing(8)
                    .align_y(Alignment::Center),
                ]
                .spacing(10);

                if let Some(err) = &self.cf_recover_error {
                    connect_col = connect_col
                        .push(text(err).size(12).color(Color::from_rgb8(0xF8, 0x71, 0x71)));
                }

                if self.cf_recover_scanned {
                    if self.cf_recover_results.is_empty() {
                        connect_col = connect_col.push(
                            text(s.cf_recover_none_found)
                                .size(12)
                                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                        );
                    } else {
                        let mut results_col = column![].spacing(6);
                        for (idx, item) in self.cf_recover_results.iter().enumerate() {
                            let target_norm = normalize_instance_url(&item.base_url);
                            let existing_match = self.config.instances.iter().find(|i| {
                                normalize_instance_url(&i.base_url) == target_norm
                                    || i.cloudflare.as_ref().is_some_and(|c| {
                                        c.account_id == item.account_id
                                            && c.script_name == item.script_name
                                    })
                            });
                            let already_managed =
                                existing_match.is_some_and(|e| e.cloudflare.is_some());
                            let is_manual_upgrade =
                                existing_match.is_some_and(|e| e.cloudflare.is_none());

                            let ver_suffix = item
                                .deployed_web_version
                                .as_deref()
                                .map(|v| format!(" · v{v}"))
                                .unwrap_or_default();
                            let details = format!(
                                "{} · Worker: {} · D1: {} · R2: {}{}",
                                item.base_url,
                                item.script_name,
                                item.d1_database_name,
                                item.r2_bucket_name,
                                ver_suffix
                            );

                            let action_el: Element<'_, Message> = if already_managed {
                                container(
                                    text(s.cf_recover_already_managed)
                                        .size(12)
                                        .color(Color::from_rgb8(0x6E, 0xE7, 0xB7)),
                                )
                                .padding([4, 10])
                                .style(|_| container::Style {
                                    background: Some(Background::Color(Color::from_rgb8(
                                        0x12, 0x2B, 0x22,
                                    ))),
                                    border: Border {
                                        color: Color::from_rgb8(0x1E, 0x4D, 0x3B),
                                        width: 1.0,
                                        radius: 99.0.into(),
                                    },
                                    ..Default::default()
                                })
                                .into()
                            } else {
                                let label = if is_manual_upgrade {
                                    s.cf_recover_link_btn
                                } else {
                                    s.cf_recover_adopt_btn
                                };
                                button(text(label).size(12))
                                    .on_press_maybe(
                                        (!self.cf_deploying)
                                            .then_some(Message::CfAdoptInstance(idx)),
                                    )
                                    .padding([6, 12])
                                    .style(primary_btn)
                                    .into()
                            };

                            results_col = results_col.push(
                                container(
                                    row![
                                        column![
                                            text(&item.site_name)
                                                .size(14)
                                                .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
                                            text(details)
                                                .size(12)
                                                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                                        ]
                                        .spacing(3),
                                        Space::new().width(Length::Fill),
                                        action_el,
                                    ]
                                    .spacing(10)
                                    .align_y(Alignment::Center),
                                )
                                .padding([10, 12])
                                .width(Length::Fill)
                                .style(|_| container::Style {
                                    background: Some(Background::Color(Color::from_rgb8(
                                        0x0E, 0x10, 0x15,
                                    ))),
                                    border: Border {
                                        color: Color::from_rgb8(0x23, 0x27, 0x33),
                                        width: 1.0,
                                        radius: 6.0.into(),
                                    },
                                    ..Default::default()
                                }),
                            );
                        }
                        connect_col = connect_col.push(results_col);
                    }
                }

                connect_col = connect_col.push(rule::horizontal(1)).push(
                    button(
                        text(if self.inst_show_manual_connect {
                            s.inst_manual_hide
                        } else {
                            s.inst_manual_show
                        })
                        .size(12),
                    )
                    .on_press(Message::ToggleManualConnect)
                    .padding([4, 8])
                    .style(secondary_btn),
                );

                if self.inst_show_manual_connect {
                    connect_col = connect_col.push(
                        column![
                            text_input(s.instance_name, &self.inst_name)
                                .on_input(Message::InstNameChanged)
                                .size(14)
                                .padding([8, 10])
                                .style(clean_input),
                            text_input(s.instance_url, &self.inst_url)
                                .on_input(Message::InstUrlChanged)
                                .size(14)
                                .padding([8, 10])
                                .style(clean_input),
                            text_input(s.instance_key, &self.inst_key)
                                .on_input(Message::InstKeyChanged)
                                .secure(true)
                                .size(14)
                                .padding([8, 10])
                                .style(clean_input),
                            row![
                                button(text(s.save_instance).size(14))
                                    .on_press(Message::SaveInstance)
                                    .padding([7, 14])
                                    .style(primary_btn),
                            ]
                            .align_y(Alignment::Center),
                        ]
                        .spacing(8),
                    );
                }

                Some(
                    container(connect_col)
                        .padding(16)
                        .width(Length::Fill)
                        .style(surface_box)
                        .into(),
                )
            }

            Some(InstanceViewMode::Deploy) => {
                let mut cf_col = column![].spacing(10);

                match self.cf_step {
                    CfWizardStep::AskAccount => {
                        cf_col = cf_col
                            .push(
                                row![
                                    text(s.cf_have_account_q)
                                        .size(16)
                                        .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                                    Space::new().width(Length::Fill),
                                    button(text("✕").size(12))
                                        .on_press(Message::CloseInstancePanel)
                                        .padding([3, 8])
                                        .style(secondary_btn),
                                ]
                                .align_y(Alignment::Center),
                            )
                            .push(
                                text(s.cf_no_account_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                            )
                            .push(
                                row![
                                    button(text(s.cf_have_account_yes).size(14))
                                        .on_press(Message::CfSetStep(CfWizardStep::Token))
                                        .padding([8, 16])
                                        .style(primary_btn),
                                    button(text(s.cf_have_account_no).size(14))
                                        .on_press(Message::CfSetStep(CfWizardStep::CreateAccount))
                                        .padding([8, 16])
                                        .style(secondary_btn),
                                ]
                                .spacing(10),
                            );
                    }
                    CfWizardStep::CreateAccount => {
                        cf_col = cf_col
                            .push(
                                row![
                                    text(s.cf_step_account_title)
                                        .size(16)
                                        .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                                    Space::new().width(Length::Fill),
                                    button(text("✕").size(12))
                                        .on_press(Message::CloseInstancePanel)
                                        .padding([3, 8])
                                        .style(secondary_btn),
                                ]
                                .align_y(Alignment::Center),
                            )
                            .push(
                                text(s.cf_no_account_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                            )
                            .push(
                                row![
                                    button(text(s.cf_create_account).size(14))
                                        .on_press(Message::OpenUrl(
                                            "https://dash.cloudflare.com/sign-up".to_string()
                                        ))
                                        .padding([8, 16])
                                        .style(primary_btn),
                                    button(text(s.cf_step_account_done).size(14))
                                        .on_press(Message::CfSetStep(CfWizardStep::Token))
                                        .padding([8, 16])
                                        .style(secondary_btn),
                                ]
                                .spacing(10),
                            );
                    }
                    CfWizardStep::Token if self.cf_verifying => {
                        cf_col = cf_col.push(
                            row![
                                text(format!("{}…", s.cf_step1_title))
                                    .size(15)
                                    .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                                Space::new().width(Length::Fill),
                                button(text("✕").size(12))
                                    .on_press(Message::CloseInstancePanel)
                                    .padding([3, 8])
                                    .style(secondary_btn),
                            ]
                            .align_y(Alignment::Center),
                        );
                    }
                    CfWizardStep::Token => {
                        cf_col = cf_col
                            .push(
                                row![
                                    text(s.cf_step1_title)
                                        .size(16)
                                        .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                                    Space::new().width(Length::Fill),
                                    button(text(s.cf_have_account_no).size(12))
                                        .on_press(Message::CfSetStep(CfWizardStep::CreateAccount))
                                        .padding([3, 8])
                                        .style(footer_link_btn),
                                    button(text("✕").size(12))
                                        .on_press(Message::CloseInstancePanel)
                                        .padding([3, 8])
                                        .style(secondary_btn),
                                ]
                                .spacing(8)
                                .align_y(Alignment::Center),
                            )
                            .push(
                                button(text(s.cf_create_token).size(14))
                                    .on_press(Message::OpenUrl(CF_API_TOKEN_CREATE_URL.to_string()))
                                    .padding([8, 14])
                                    .style(primary_btn),
                            )
                            .push(
                                text(s.cf_token_permissions_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                            )
                            .push(
                                row![
                                    text_input(s.cf_token_placeholder, &self.cf_token_input)
                                        .on_input(Message::CfTokenChanged)
                                        .secure(true)
                                        .size(14)
                                        .padding([8, 10])
                                        .style(clean_input),
                                    button(
                                        text(if self.cf_verifying {
                                            "…"
                                        } else {
                                            s.cf_verify_btn
                                        })
                                        .size(14)
                                    )
                                    .on_press_maybe(
                                        (!self.cf_verifying
                                            && !self.cf_token_input.trim().is_empty())
                                        .then_some(Message::CfVerifyToken),
                                    )
                                    .padding([8, 16])
                                    .style(primary_btn),
                                ]
                                .spacing(8)
                                .align_y(Alignment::Center),
                            );
                    }
                    CfWizardStep::EnableR2 => {
                        let r2_url = if let Some(acc) = &self.cf_selected_account {
                            format!("https://dash.cloudflare.com/{}/r2/overview", acc.id)
                        } else {
                            "https://dash.cloudflare.com/?to=/:account/r2/overview".to_string()
                        };
                        cf_col = cf_col
                            .push(
                                row![
                                    text(s.cf_step_r2_title)
                                        .size(16)
                                        .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                                    Space::new().width(Length::Fill),
                                    button(text("✕").size(12))
                                        .on_press(Message::CloseInstancePanel)
                                        .padding([3, 8])
                                        .style(secondary_btn),
                                ]
                                .align_y(Alignment::Center),
                            )
                            .push(
                                text(s.cf_step_r2_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
                            )
                            .push(
                                row![
                                    button(text(s.cf_open_r2).size(14))
                                        .on_press(Message::OpenUrl(r2_url))
                                        .padding([8, 14])
                                        .style(primary_btn),
                                    button(
                                        text(if self.cf_verifying {
                                            "…"
                                        } else {
                                            s.cf_step_r2_recheck
                                        })
                                        .size(14)
                                    )
                                    .on_press_maybe(
                                        (!self.cf_verifying).then_some(Message::CfVerifyToken),
                                    )
                                    .padding([8, 14])
                                    .style(secondary_btn),
                                ]
                                .spacing(10),
                            );
                    }
                    CfWizardStep::Configure => {
                        cf_col = cf_col.push(
                            row![
                                text(s.cf_step2_title)
                                    .size(16)
                                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                                Space::new().width(Length::Fill),
                                button(text(s.cf_change_token).size(12))
                                    .on_press(Message::CfSetStep(CfWizardStep::Token))
                                    .padding([3, 8])
                                    .style(footer_link_btn),
                                button(text("✕").size(12))
                                    .on_press(Message::CloseInstancePanel)
                                    .padding([3, 8])
                                    .style(secondary_btn),
                            ]
                            .spacing(8)
                            .align_y(Alignment::Center),
                        );

                        if self.cf_accounts.len() > 1 {
                            cf_col = cf_col.push(
                                pick_list(
                                    self.cf_accounts.clone(),
                                    self.cf_selected_account.clone(),
                                    Message::CfAccountSelected,
                                )
                                .text_size(14)
                                .padding([7, 10]),
                            );
                        }

                        cf_col = cf_col.push(
                            row![
                                text_input(s.cf_site_name, &self.cf_site_name)
                                    .on_input(Message::CfSiteNameChanged)
                                    .size(14)
                                    .padding([8, 10])
                                    .style(clean_input),
                                text_input(s.cf_admin_email, &self.cf_admin_email)
                                    .on_input(Message::CfAdminEmailChanged)
                                    .size(14)
                                    .padding([8, 10])
                                    .style(clean_input),
                            ]
                            .spacing(8),
                        );

                        let preview_url = if self.cf_use_custom_domain {
                            if let Some(z) = &self.cf_selected_zone {
                                let p = self.cf_subdomain_prefix.trim().trim_matches('.');
                                if p.is_empty() {
                                    format!("https://{}", z.name)
                                } else {
                                    format!("https://{p}.{}", z.name)
                                }
                            } else {
                                "https://…".to_string()
                            }
                        } else if let Some(sub) = &self.cf_workers_subdomain {
                            let script = if self.cf_script_name.trim().is_empty() {
                                "skali"
                            } else {
                                self.cf_script_name.trim()
                            };
                            format!("https://{script}.{sub}.workers.dev")
                        } else {
                            "https://<script>.<subdomain>.workers.dev".to_string()
                        };

                        let mut domain_row = row![
                            text(s.cf_domain_mode)
                                .size(12)
                                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                            button(text(s.cf_domain_free).size(12))
                                .on_press(Message::CfUseCustomDomain(false))
                                .padding([5, 10])
                                .style(if !self.cf_use_custom_domain {
                                    primary_btn
                                } else {
                                    secondary_btn
                                }),
                        ]
                        .spacing(8)
                        .align_y(Alignment::Center);

                        if !self.cf_zones.is_empty() {
                            domain_row = domain_row.push(
                                button(text(s.cf_domain_custom).size(12))
                                    .on_press(Message::CfUseCustomDomain(true))
                                    .padding([5, 10])
                                    .style(if self.cf_use_custom_domain {
                                        primary_btn
                                    } else {
                                        secondary_btn
                                    }),
                            );
                        }
                        domain_row = domain_row.push(
                            text(preview_url)
                                .size(12)
                                .color(Color::from_rgb8(0x6E, 0xE7, 0xB7)),
                        );
                        cf_col = cf_col.push(domain_row);

                        if self.cf_use_custom_domain && !self.cf_zones.is_empty() {
                            cf_col = cf_col.push(
                                row![
                                    text_input(
                                        s.cf_subdomain_placeholder,
                                        &self.cf_subdomain_prefix
                                    )
                                    .on_input(Message::CfSubdomainPrefixChanged)
                                    .size(14)
                                    .padding([7, 10])
                                    .width(Length::Fixed(180.0))
                                    .style(clean_input),
                                    text(".").size(16).color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                                    pick_list(
                                        self.cf_zones.clone(),
                                        self.cf_selected_zone.clone(),
                                        Message::CfZoneSelected,
                                    )
                                    .text_size(14)
                                    .padding([7, 10]),
                                ]
                                .spacing(6)
                                .align_y(Alignment::Center),
                            );
                        }

                        let regions: Vec<RegionOption> = CfRegion::ALL
                            .iter()
                            .map(|&r| RegionOption(r, lang))
                            .collect();
                        cf_col = cf_col.push(
                            row![
                                text(s.cf_region_label)
                                    .size(12)
                                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                                pick_list(
                                    regions,
                                    Some(RegionOption(self.cf_region, lang)),
                                    Message::CfRegionSelected,
                                )
                                .text_size(14)
                                .padding([6, 10]),
                                text(s.cf_region_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x7C, 0x83, 0x94)),
                            ]
                            .spacing(8)
                            .align_y(Alignment::Center),
                        );

                        // Collapsible Advanced options (Simplicity first!)
                        cf_col = cf_col.push(
                            button(
                                text(if self.cf_show_advanced {
                                    s.cf_advanced_hide
                                } else {
                                    s.cf_advanced_show
                                })
                                .size(12),
                            )
                            .on_press(Message::CfToggleAdvanced)
                            .padding([4, 8])
                            .style(secondary_btn),
                        );

                        if self.cf_show_advanced {
                            cf_col = cf_col.push(
                                container(
                                    column![
                                        row![
                                            text(s.cf_script_name)
                                                .size(12)
                                                .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                                            text_input("skali", &self.cf_script_name)
                                                .on_input(Message::CfScriptNameChanged)
                                                .size(14)
                                                .padding([6, 10])
                                                .width(Length::Fixed(200.0))
                                                .style(clean_input),
                                        ]
                                        .spacing(8)
                                        .align_y(Alignment::Center),
                                        text(s.cf_local_bundle_label)
                                            .size(12)
                                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                                        text_input(
                                            "/path/to/skali-web-v1.0.0.zip",
                                            &self.cf_local_bundle_input
                                        )
                                        .on_input(Message::CfLocalBundleChanged)
                                        .size(12)
                                        .padding([6, 10])
                                        .style(clean_input),
                                    ]
                                    .spacing(8),
                                )
                                .padding(12)
                                .width(Length::Fill)
                                .style(|_| container::Style {
                                    background: Some(Background::Color(Color::from_rgb8(
                                        0x0E, 0x10, 0x15,
                                    ))),
                                    border: Border {
                                        color: Color::from_rgb8(0x23, 0x27, 0x33),
                                        width: 1.0,
                                        radius: 6.0.into(),
                                    },
                                    ..Default::default()
                                }),
                            );
                        }

                        cf_col = cf_col.push(
                            row![
                                button(
                                    text(if self.cf_deploying {
                                        s.cf_deploying
                                    } else {
                                        s.cf_deploy_btn
                                    })
                                    .size(14)
                                )
                                .on_press_maybe(
                                    (!self.cf_deploying).then_some(Message::CfStartDeploy)
                                )
                                .padding([8, 16])
                                .style(primary_btn),
                            ]
                            .spacing(10)
                            .align_y(Alignment::Center),
                        );
                    }
                    CfWizardStep::Done => {
                        let (inst_name, site_url, ver) = self
                            .cf_last_deployed
                            .clone()
                            .unwrap_or_else(|| (String::new(), String::new(), String::new()));
                        cf_col =
                            cf_col
                                .push(
                                    row![
                                        text(format!("✓ {}", s.cf_done_title))
                                            .size(15)
                                            .color(Color::from_rgb8(0x34, 0xD3, 0x99)),
                                        Space::new().width(Length::Fill),
                                        button(text("✕").size(12))
                                            .on_press(Message::CloseInstancePanel)
                                            .padding([3, 8])
                                            .style(secondary_btn),
                                    ]
                                    .align_y(Alignment::Center),
                                )
                                .push(
                                    text(format!("{site_url}  (v{ver})"))
                                        .size(14)
                                        .color(Color::from_rgb8(0xD4, 0xD7, 0xDF)),
                                )
                                .push(
                                    row![
                                        with_tip(
                                            button(text(s.open_admin).size(14))
                                                .on_press_maybe((!inst_name.is_empty()).then_some(
                                                    Message::OpenAdminMagicLogin(inst_name)
                                                ))
                                                .padding([8, 16])
                                                .style(primary_btn),
                                            s.open_admin_tip,
                                            tooltip::Position::Top,
                                        ),
                                        button(text(s.cf_done_publish_btn).size(14))
                                            .on_press(Message::SwitchTab(Tab::Publish))
                                            .padding([8, 16])
                                            .style(secondary_btn),
                                        Space::new().width(Length::Fill),
                                        button(text(s.cf_done_another_btn).size(12))
                                            .on_press(Message::CfSetStep(CfWizardStep::Configure))
                                            .padding([6, 12])
                                            .style(footer_link_btn),
                                    ]
                                    .spacing(10)
                                    .align_y(Alignment::Center),
                                );
                    }
                }

                Some(
                    container(cf_col)
                        .padding(16)
                        .width(Length::Fill)
                        .style(surface_box)
                        .into(),
                )
            }
        };

        let ops_panel: Option<Element<'_, Message>> = if self.cf_deploying
            || !self.cf_deploy_logs.is_empty()
            || self.cf_deploy_error.is_some()
        {
            let mut ops_col = column![].spacing(10);
            if self.cf_deploying {
                ops_col = ops_col
                    .push(progress_bar(0.0..=1.0, self.cf_deploy_progress))
                    .push(
                        text(&self.cf_deploy_step)
                            .size(12)
                            .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                    );
            } else {
                let mut top_row = row![].spacing(8).align_y(Alignment::Center);
                if let Some(err) = &self.cf_deploy_error {
                    top_row = top_row
                        .push(
                            text(err)
                                .size(12)
                                .color(Color::from_rgb8(0xF8, 0x71, 0x71))
                                .width(Length::Fill),
                        )
                        .push(
                            button(text(s.report_bug).size(12))
                                .on_press(Message::ToggleBugReport)
                                .padding([5, 10])
                                .style(danger_btn),
                        );
                } else {
                    top_row = top_row.push(
                        text(&self.cf_deploy_step)
                            .size(12)
                            .color(Color::from_rgb8(0x6E, 0xE7, 0xB7))
                            .width(Length::Fill),
                    );
                }
                top_row = top_row.push(
                    button(text("✕").size(12))
                        .on_press(Message::ClearDeployLogs)
                        .padding([5, 9])
                        .style(secondary_btn),
                );
                ops_col = ops_col.push(top_row);
            }
            if !self.cf_deploy_logs.is_empty() {
                let log_text = self.cf_deploy_logs.join("\n");
                let copy_label = if self.cf_deploy_logs_copied {
                    s.copied_short
                } else {
                    s.copy_logs
                };
                let log_header = row![
                    text(s.deploy_logs)
                        .size(12)
                        .color(Color::from_rgb8(0x7C, 0x83, 0x94)),
                    Space::new().width(Length::Fill),
                    button(text(copy_label).size(12))
                        .on_press(Message::CopyDeployLogs)
                        .padding([3, 8])
                        .style(secondary_btn),
                ]
                .spacing(6)
                .align_y(Alignment::Center);

                ops_col = ops_col.push(
                    container(
                        column![
                            log_header,
                            text(log_text)
                                .size(12)
                                .color(Color::from_rgb8(0xB8, 0xBE, 0xCB)),
                        ]
                        .spacing(6),
                    )
                    .padding(10)
                    .width(Length::Fill)
                    .style(|_| container::Style {
                        background: Some(Background::Color(Color::from_rgb8(0x09, 0x0A, 0x0D))),
                        border: Border {
                            color: Color::from_rgb8(0x23, 0x27, 0x33),
                            width: 1.0,
                            radius: 6.0.into(),
                        },
                        ..Default::default()
                    }),
                );
            }

            Some(
                container(ops_col)
                    .padding(14)
                    .width(Length::Fill)
                    .style(surface_box)
                    .into(),
            )
        } else {
            None
        };

        let mut list = column![].spacing(8);
        for inst in &self.config.instances {
            let is_active = self.config.active_instance.as_deref() == Some(&inst.name);
            let web_ver = self
                .instance_web_versions
                .get(&inst.name)
                .cloned()
                .or_else(|| {
                    inst.cloudflare
                        .as_ref()
                        .and_then(|c| c.deployed_web_version.clone())
                });

            let mut title_row = row![
                text(&inst.name)
                    .size(15)
                    .color(Color::from_rgb8(0xEC, 0xEE, 0xF2)),
            ]
            .spacing(8)
            .align_y(Alignment::Center);

            if is_active {
                title_row = title_row.push(
                    container(
                        text(s.active_badge)
                            .size(12)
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
            if let Some(v) = &web_ver {
                title_row = title_row.push(
                    text(format!("v{v}"))
                        .size(12)
                        .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                );
            }
            if inst.cloudflare.is_some() {
                title_row = title_row.push(
                    text("Cloudflare")
                        .size(12)
                        .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
                );
            }

            let mut actions = row![
                with_tip(
                    button(text(s.open_admin).size(12))
                        .on_press(Message::OpenAdminMagicLogin(inst.name.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                    s.open_admin_tip,
                    tooltip::Position::Bottom,
                ),
                with_tip(
                    button(text(s.test_conn).size(12))
                        .on_press(Message::TestInstance(inst.name.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                    s.test_conn_tip,
                    tooltip::Position::Bottom,
                ),
            ]
            .spacing(6)
            .align_y(Alignment::Center);

            if let Some(cf_meta) = &inst.cloudflare {
                actions = actions.push(with_tip(
                    button(text(s.update_site_btn).size(12))
                        .on_press_maybe(
                            (!self.cf_deploying).then(|| Message::CfStartUpdate(inst.name.clone())),
                        )
                        .padding([5, 10])
                        .style(secondary_btn),
                    s.update_site_tip,
                    tooltip::Position::Bottom,
                ));
                if cf_meta.previous_cf_version_id.is_some() {
                    let rb_label = match &cf_meta.previous_web_version {
                        Some(v) => format!("{} (v{v})", s.rollback_btn),
                        None => s.rollback_btn.to_string(),
                    };
                    actions = actions.push(with_tip(
                        button(text(rb_label).size(12))
                            .on_press_maybe(
                                (!self.cf_deploying)
                                    .then(|| Message::CfStartRollback(inst.name.clone())),
                            )
                            .padding([5, 10])
                            .style(secondary_btn),
                        s.rollback_tip,
                        tooltip::Position::Bottom,
                    ));
                }
            } else {
                actions = actions.push(with_tip(
                    button(text(s.cf_link_card_btn).size(12))
                        .on_press_maybe(
                            (!self.cf_deploying).then_some(Message::LinkManualInstanceToCloudflare),
                        )
                        .padding([5, 10])
                        .style(secondary_btn),
                    s.cf_link_card_tip,
                    tooltip::Position::Bottom,
                ));
            }

            if !is_active {
                actions = actions.push(with_tip(
                    button(text(s.set_active).size(12))
                        .on_press(Message::ActivateInstance(inst.name.clone()))
                        .padding([5, 10])
                        .style(secondary_btn),
                    s.set_active_tip,
                    tooltip::Position::Bottom,
                ));
            }

            actions = actions.push(with_tip(
                button(text(s.remove).size(12))
                    .on_press_maybe(
                        (!self.cf_deploying)
                            .then(|| Message::PromptRemoveInstance(inst.name.clone())),
                    )
                    .padding([5, 10])
                    .style(danger_btn),
                s.remove_inst_tip,
                tooltip::Position::Bottom,
            ));

            let mut card_col = column![
                row![
                    column![
                        title_row,
                        text(&inst.base_url)
                            .size(12)
                            .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                    ]
                    .spacing(4),
                    Space::new().width(Length::Fill),
                    actions,
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            ]
            .spacing(10);

            if self.inst_remove_target.as_deref() == Some(inst.name.as_str()) {
                let mut confirm_col = column![].spacing(8);
                if let Some(cf_meta) = &inst.cloudflare {
                    let exact_match = self.inst_remove_confirm_input.trim() == inst.name;
                    confirm_col = confirm_col
                        .push(
                            row![
                                button(text(s.remove_local_only_btn).size(12))
                                    .on_press(Message::RemoveInstance(inst.name.clone()))
                                    .padding([6, 12])
                                    .style(secondary_btn),
                                text(s.remove_local_only_hint)
                                    .size(12)
                                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                            ]
                            .spacing(10)
                            .align_y(Alignment::Center),
                        )
                        .push(rule::horizontal(1))
                        .push(
                            text(s.remove_cf_danger_title)
                                .size(14)
                                .color(Color::from_rgb8(0xF8, 0x71, 0x71)),
                        )
                        .push(
                            text(format!(
                                "Worker: {} · D1: {} · R2: {}",
                                cf_meta.script_name,
                                cf_meta.d1_database_name,
                                cf_meta.r2_bucket_name
                            ))
                            .size(12)
                            .color(Color::from_rgb8(0xB8, 0xBE, 0xCB)),
                        )
                        .push(
                            text(s.remove_cf_type_name)
                                .size(12)
                                .color(Color::from_rgb8(0xD4, 0xD7, 0xDF)),
                        )
                        .push(
                            row![
                                text_input(&inst.name, &self.inst_remove_confirm_input)
                                    .on_input(Message::RemoveConfirmInputChanged)
                                    .size(14)
                                    .padding([6, 10])
                                    .width(Length::Fixed(220.0))
                                    .style(clean_input),
                                button(text(s.remove_cf_confirm_btn).size(12))
                                    .on_press_maybe(
                                        (exact_match && !self.cf_deploying)
                                            .then(|| Message::CfStartDestroy(inst.name.clone())),
                                    )
                                    .padding([6, 12])
                                    .style(danger_btn),
                                button(text(s.cancel_btn).size(12))
                                    .on_press(Message::CancelRemoveInstance)
                                    .padding([6, 12])
                                    .style(secondary_btn),
                            ]
                            .spacing(8)
                            .align_y(Alignment::Center),
                        );
                } else {
                    confirm_col = confirm_col
                        .push(
                            text(s.remove_manual_confirm)
                                .size(12)
                                .color(Color::from_rgb8(0xD4, 0xD7, 0xDF)),
                        )
                        .push(
                            row![
                                button(text(s.remove_local_only_btn).size(12))
                                    .on_press(Message::RemoveInstance(inst.name.clone()))
                                    .padding([6, 12])
                                    .style(danger_btn),
                                button(text(s.cancel_btn).size(12))
                                    .on_press(Message::CancelRemoveInstance)
                                    .padding([6, 12])
                                    .style(secondary_btn),
                            ]
                            .spacing(8)
                            .align_y(Alignment::Center),
                        );
                }

                card_col = card_col.push(
                    container(confirm_col)
                        .padding(12)
                        .width(Length::Fill)
                        .style(|_| container::Style {
                            background: Some(Background::Color(Color::from_rgb8(0x1A, 0x10, 0x12))),
                            border: Border {
                                color: Color::from_rgb8(0x5B, 0x21, 0x26),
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

        let mut page = column![list].spacing(14);
        if let Some(panel) = ops_panel {
            page = page.push(panel);
        }
        page = page.push(mode_bar);
        if let Some(panel) = setup_panel {
            page = page.push(panel);
        }

        scrollable(page).height(Length::Fill).into()
    }

    fn view_settings(&self) -> Element<'_, Message> {
        let s = strings(self.config.language);

        // --- FFmpeg status badge & details ---
        let ffmpeg_badge: Element<'_, Message> = if self.ffmpeg_detecting {
            status_badge(s.bin_status_detecting, BadgeTone::Amber)
        } else if let Some(b) = &self.ffmpeg_bins {
            let src = match b.source {
                FfmpegSource::Custom => s.bin_source_custom,
                FfmpegSource::Managed | FfmpegSource::System => s.bin_source_managed,
            };
            status_badge(
                format!("✓ {} — {} ({src})", s.bin_status_installed, b.version),
                BadgeTone::Green,
            )
        } else {
            status_badge(format!("✗ {}", s.bin_status_missing), BadgeTone::Red)
        };

        let enc_list: String = self
            .hw_encoders
            .iter()
            .map(|e| e.label())
            .collect::<Vec<_>>()
            .join(", ");

        let mut ffmpeg_actions = row![].spacing(8).align_y(Alignment::Center);
        if self.ffmpeg_bins.is_none() {
            ffmpeg_actions = ffmpeg_actions.push(
                button(text(s.ffmpeg_download).size(14))
                    .on_press_maybe(
                        (!self.ffmpeg_downloading && !self.ffmpeg_detecting)
                            .then_some(Message::StartFfmpegDownload),
                    )
                    .padding([6, 12])
                    .style(primary_btn),
            );
        } else {
            let ff_update_available = self
                .ffmpeg_update_info
                .as_ref()
                .and_then(|r| r.as_ref().ok())
                .filter(|info| info.update_available);
            if let Some(info) = ff_update_available {
                ffmpeg_actions = ffmpeg_actions.push(
                    button(text(format!("{} ({})", s.bin_update_to, info.latest_label)).size(14))
                        .on_press_maybe(
                            (!self.ffmpeg_downloading).then_some(Message::StartFfmpegDownload),
                        )
                        .padding([6, 12])
                        .style(primary_btn),
                );
            } else {
                let check_label = if self.ffmpeg_checking_update {
                    s.bin_checking_update
                } else {
                    s.bin_check_update
                };
                ffmpeg_actions = ffmpeg_actions.push(
                    button(text(check_label).size(14))
                        .on_press_maybe(
                            (!self.ffmpeg_checking_update && !self.ffmpeg_downloading)
                                .then_some(Message::CheckFfmpegUpdate),
                        )
                        .padding([6, 12])
                        .style(secondary_btn),
                );
            }
        }
        ffmpeg_actions = ffmpeg_actions.push(
            button(
                text(if self.ffmpeg_detecting {
                    s.bin_redetecting
                } else {
                    s.ffmpeg_redetect
                })
                .size(14),
            )
            .on_press_maybe((!self.ffmpeg_detecting).then_some(Message::RedetectFfmpeg))
            .padding([6, 12])
            .style(secondary_btn),
        );

        if !self.ffmpeg_download_status.is_empty() {
            ffmpeg_actions = ffmpeg_actions.push(
                text(&self.ffmpeg_download_status)
                    .size(12)
                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
            );
        } else if let Some(res) = &self.ffmpeg_update_info {
            match res {
                Ok(info) if !info.update_available => {
                    ffmpeg_actions = ffmpeg_actions.push(
                        text(format!("✓ {}", s.bin_up_to_date))
                            .size(12)
                            .color(Color::from_rgb8(0x34, 0xD3, 0x99)),
                    );
                }
                Err(err) => {
                    ffmpeg_actions = ffmpeg_actions
                        .push(text(err).size(12).color(Color::from_rgb8(0xF8, 0x71, 0x71)));
                }
                _ => {}
            }
        } else if let Some((ok, msg)) = &self.ffmpeg_detect_feedback {
            ffmpeg_actions = ffmpeg_actions.push(text(msg).size(12).color(if *ok {
                Color::from_rgb8(0x34, 0xD3, 0x99)
            } else {
                Color::from_rgb8(0xF8, 0x71, 0x71)
            }));
        }

        let mut ffmpeg_col = column![
            row![
                text(s.ffmpeg_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                Space::new().width(Length::Fill),
                ffmpeg_badge,
            ]
            .align_y(Alignment::Center),
        ]
        .spacing(9);
        if let Some(b) = &self.ffmpeg_bins {
            ffmpeg_col = ffmpeg_col.push(
                text(b.ffmpeg.display().to_string())
                    .size(12)
                    .color(Color::from_rgb8(0x6B, 0x72, 0x80)),
            );
            ffmpeg_col = ffmpeg_col.push(
                text(format!("Encoders: {enc_list}"))
                    .size(12)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            );
        }
        ffmpeg_col = ffmpeg_col.push(ffmpeg_actions);
        ffmpeg_col = ffmpeg_col.push(
            button(
                text(format!(
                    "{} {}",
                    if self.show_custom_ffmpeg {
                        "▾"
                    } else {
                        "▸"
                    },
                    s.bin_custom_path_toggle
                ))
                .size(12),
            )
            .on_press(Message::ToggleCustomFfmpeg)
            .padding([3, 6])
            .style(footer_link_btn),
        );
        if self.show_custom_ffmpeg {
            ffmpeg_col = ffmpeg_col.push(
                row![
                    text_input(s.ffmpeg_path_placeholder, &self.custom_ffmpeg_input)
                        .on_input(Message::CustomFfmpegChanged)
                        .on_submit(Message::SaveSettings)
                        .size(14)
                        .padding([7, 10])
                        .style(clean_input),
                    button(text(s.save_settings).size(14))
                        .on_press(Message::SaveSettings)
                        .padding([7, 12])
                        .style(secondary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            );
        }

        let ffmpeg_card = container(ffmpeg_col)
            .padding(16)
            .width(Length::Fill)
            .style(surface_box);

        // --- yt-dlp status badge & details ---
        let ytdlp_badge: Element<'_, Message> = if self.ytdlp_detecting {
            status_badge(s.bin_status_detecting, BadgeTone::Amber)
        } else if let Some(b) = &self.ytdlp_bin {
            let src = match b.source {
                YtdlpSource::Custom => s.bin_source_custom,
                YtdlpSource::Managed | YtdlpSource::System => s.bin_source_managed,
            };
            status_badge(
                format!("✓ {} — {} ({src})", s.bin_status_installed, b.version),
                BadgeTone::Green,
            )
        } else {
            status_badge(format!("✗ {}", s.bin_status_missing), BadgeTone::Red)
        };

        let mut ytdlp_actions = row![].spacing(8).align_y(Alignment::Center);
        if self.ytdlp_bin.is_none() {
            ytdlp_actions = ytdlp_actions.push(
                button(text(s.ytdlp_download).size(14))
                    .on_press_maybe(
                        (!self.ytdlp_downloading && !self.ytdlp_detecting)
                            .then_some(Message::StartYtdlpDownload),
                    )
                    .padding([6, 12])
                    .style(primary_btn),
            );
        } else {
            let yt_update_available = self
                .ytdlp_update_info
                .as_ref()
                .and_then(|r| r.as_ref().ok())
                .filter(|info| info.update_available);
            if let Some(info) = yt_update_available {
                ytdlp_actions = ytdlp_actions.push(
                    button(
                        text(format!("{} (v{})", s.bin_update_to, info.latest_version)).size(14),
                    )
                    .on_press_maybe(
                        (!self.ytdlp_downloading).then_some(Message::StartYtdlpDownload),
                    )
                    .padding([6, 12])
                    .style(primary_btn),
                );
            } else {
                let check_label = if self.ytdlp_checking_update {
                    s.bin_checking_update
                } else {
                    s.bin_check_update
                };
                ytdlp_actions = ytdlp_actions.push(
                    button(text(check_label).size(14))
                        .on_press_maybe(
                            (!self.ytdlp_checking_update && !self.ytdlp_downloading)
                                .then_some(Message::CheckYtdlpUpdate),
                        )
                        .padding([6, 12])
                        .style(secondary_btn),
                );
            }
        }
        ytdlp_actions = ytdlp_actions.push(
            button(
                text(if self.ytdlp_detecting {
                    s.bin_redetecting
                } else {
                    s.ffmpeg_redetect
                })
                .size(14),
            )
            .on_press_maybe((!self.ytdlp_detecting).then_some(Message::RedetectYtdlp))
            .padding([6, 12])
            .style(secondary_btn),
        );

        if !self.ytdlp_download_status.is_empty() {
            ytdlp_actions = ytdlp_actions.push(
                text(&self.ytdlp_download_status)
                    .size(12)
                    .color(Color::from_rgb8(0x9A, 0xA0, 0xAD)),
            );
        } else if let Some(res) = &self.ytdlp_update_info {
            match res {
                Ok(info) if !info.update_available => {
                    ytdlp_actions = ytdlp_actions.push(
                        text(format!("✓ {}", s.bin_up_to_date))
                            .size(12)
                            .color(Color::from_rgb8(0x34, 0xD3, 0x99)),
                    );
                }
                Err(err) => {
                    ytdlp_actions = ytdlp_actions
                        .push(text(err).size(12).color(Color::from_rgb8(0xF8, 0x71, 0x71)));
                }
                _ => {}
            }
        } else if let Some((ok, msg)) = &self.ytdlp_detect_feedback {
            ytdlp_actions = ytdlp_actions.push(text(msg).size(12).color(if *ok {
                Color::from_rgb8(0x34, 0xD3, 0x99)
            } else {
                Color::from_rgb8(0xF8, 0x71, 0x71)
            }));
        }

        let mut ytdlp_col = column![
            row![
                text(s.ytdlp_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                Space::new().width(Length::Fill),
                ytdlp_badge,
            ]
            .align_y(Alignment::Center),
        ]
        .spacing(9);
        if let Some(b) = &self.ytdlp_bin {
            ytdlp_col = ytdlp_col.push(
                text(b.path.display().to_string())
                    .size(12)
                    .color(Color::from_rgb8(0x6B, 0x72, 0x80)),
            );
        }
        ytdlp_col = ytdlp_col.push(ytdlp_actions);
        ytdlp_col = ytdlp_col.push(
            button(
                text(format!(
                    "{} {}",
                    if self.show_custom_ytdlp { "▾" } else { "▸" },
                    s.bin_custom_path_toggle
                ))
                .size(12),
            )
            .on_press(Message::ToggleCustomYtdlp)
            .padding([3, 6])
            .style(footer_link_btn),
        );
        if self.show_custom_ytdlp {
            ytdlp_col = ytdlp_col.push(
                row![
                    text_input(s.ytdlp_path_placeholder, &self.custom_ytdlp_input)
                        .on_input(Message::CustomYtdlpChanged)
                        .on_submit(Message::SaveSettings)
                        .size(14)
                        .padding([7, 10])
                        .style(clean_input),
                    button(text(s.save_settings).size(14))
                        .on_press(Message::SaveSettings)
                        .padding([7, 12])
                        .style(secondary_btn),
                ]
                .spacing(8)
                .align_y(Alignment::Center),
            );
        }

        let ytdlp_card = container(ytdlp_col)
            .padding(16)
            .width(Length::Fill)
            .style(surface_box);

        let download_card = container(
            column![
                text(s.download_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                checkbox(self.config.default_allow_download)
                    .label(s.download_default_label)
                    .on_toggle(Message::ToggleDefaultAllowDownload)
                    .size(16)
                    .text_size(14),
                text(s.download_default_hint)
                    .size(12)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            ]
            .spacing(8),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let is_auto = self.config.hw_accel == HwAccelPreference::Auto;
        let hw_card = container(
            column![
                text(s.hw_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                row![
                    button(text(s.hw_auto).size(14))
                        .on_press(Message::SelectHwPref(HwAccelPreference::Auto))
                        .padding([6, 12])
                        .style(if is_auto { primary_btn } else { secondary_btn }),
                    button(text(s.hw_cpu_only).size(14))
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

        let current_scale = clamp_ui_scale(self.config.ui_scale);
        let mut scale_btns = row![].spacing(6).align_y(Alignment::Center);
        for &preset in UI_SCALE_PRESETS {
            let pct = (preset * 100.0).round() as u32;
            let active = (current_scale - preset).abs() < 0.015;
            scale_btns = scale_btns.push(
                button(text(format!("{pct} %")).size(14))
                    .on_press(Message::SetUiScale(preset))
                    .padding([6, 12])
                    .style(if active { primary_btn } else { secondary_btn }),
            );
        }
        let scale_card = container(
            column![
                text(s.ui_scale_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                scale_btns,
                text(s.ui_scale_hint)
                    .size(12)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
            ]
            .spacing(8),
        )
        .padding(16)
        .width(Length::Fill)
        .style(surface_box);

        let lang_card = container(
            row![
                text(s.language_section)
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                Space::new().width(Length::Fill),
                button(
                    text(match self.config.language {
                        Language::Fr => "Français → English",
                        Language::En => "English → Français",
                    })
                    .size(14)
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
                    .size(16)
                    .color(Color::from_rgb8(0xF3, 0xF4, 0xF6)),
                checkbox(self.config.debug_log_to_file)
                    .label(s.debug_toggle_label)
                    .on_toggle(Message::ToggleDebugLog)
                    .size(16)
                    .text_size(14),
                text(s.debug_hint)
                    .size(12)
                    .color(Color::from_rgb8(0x8C, 0x93, 0xA3)),
                text(log_path_display)
                    .size(12)
                    .color(Color::from_rgb8(0x7C, 0x83, 0x94)),
                row![
                    button(text(s.debug_open_folder).size(14))
                        .on_press(Message::OpenLogsFolder)
                        .padding([6, 12])
                        .style(secondary_btn),
                    button(text(s.debug_clear_log).size(14))
                        .on_press(Message::ClearLogFile)
                        .padding([6, 12])
                        .style(secondary_btn),
                    button(text(s.check_updates).size(14))
                        .on_press_maybe((!self.checking_updates).then_some(Message::CheckUpdates))
                        .padding([6, 12])
                        .style(secondary_btn),
                    button(text(s.report_bug).size(14))
                        .on_press(Message::ToggleBugReport)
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

        scrollable(
            column![
                download_card,
                ffmpeg_card,
                ytdlp_card,
                hw_card,
                scale_card,
                debug_card,
                lang_card
            ]
            .spacing(12),
        )
        .height(Length::Fill)
        .into()
    }
}

fn tab_btn(label: &str, active: bool, target: Tab) -> Element<'_, Message> {
    button(text(label).size(14))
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
        placeholder: Color::from_rgb8(0x4B, 0x52, 0x63),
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
            .size(14)
            .color(Color::from_rgb8(0xFB, 0xBF, 0x24)),
        text(body)
            .size(12)
            .color(Color::from_rgb8(0xE5, 0xD3, 0xA8)),
    ]
    .spacing(3)
    .width(Length::Fill);

    if !status.is_empty() {
        left = left.push(
            text(status)
                .size(12)
                .color(Color::from_rgb8(0xF5, 0x9E, 0x0B)),
        );
    }

    let cta = button(text(cta_label).size(12))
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

fn with_tip<'a>(
    content: impl Into<Element<'a, Message>>,
    tip: &'a str,
    position: tooltip::Position,
) -> Element<'a, Message> {
    tooltip(
        content,
        container(text(tip).size(12).color(Color::from_rgb8(0xEC, 0xEE, 0xF2)))
            .padding([6, 10])
            .max_width(300)
            .style(tooltip_box),
        position,
    )
    .gap(6)
    .into()
}

fn footer_link_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let hovered = matches!(status, button::Status::Hovered | button::Status::Pressed);
    button::Style {
        background: None,
        text_color: if hovered {
            Color::from_rgb8(0xEC, 0xEE, 0xF2)
        } else {
            Color::from_rgb8(0x7C, 0x83, 0x94)
        },
        border: Border::default(),
        ..Default::default()
    }
}

#[cfg(target_os = "linux")]
async fn read_wayland_clipboard_files() -> Option<Vec<PathBuf>> {
    for mime in ["text/uri-list", "x-special/gnome-copied-files"] {
        if let Ok(out) = tokio::process::Command::new("wl-paste")
            .args(["--no-newline", "--type", mime])
            .output()
            .await
            && out.status.success()
            && let Ok(text) = String::from_utf8(out.stdout)
        {
            let paths = parse_clipboard_file_paths(&text);
            if !paths.is_empty() {
                return Some(paths);
            }
        }
    }
    None
}

fn parse_clipboard_file_paths(raw: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.eq_ignore_ascii_case("copy")
            || trimmed.eq_ignore_ascii_case("cut")
        {
            continue;
        }
        let candidate = if let Some(rest) = trimmed.strip_prefix("file://") {
            // Strip optional `localhost` authority (`file://localhost/home/...`)
            let path_part = if let Some(after_host) = rest.strip_prefix("localhost/") {
                format!("/{after_host}")
            } else {
                rest.to_string()
            };
            PathBuf::from(percent_decode_uri_path(&path_part))
        } else {
            PathBuf::from(trimmed.trim_matches('"').trim_matches('\''))
        };
        if candidate.is_file() {
            out.push(candidate);
        }
    }
    out
}

fn percent_decode_uri_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            )
        {
            out.push(((h << 4) | l) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn slugify_worker_name(input: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = true;
    for ch in input.trim().chars() {
        let mapped = match ch {
            'a'..='z' | '0'..='9' => Some(ch),
            'A'..='Z' => Some(ch.to_ascii_lowercase()),
            'à' | 'á' | 'â' | 'ä' | 'ã' | 'À' | 'Á' | 'Â' | 'Ä' => Some('a'),
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => Some('e'),
            'î' | 'ï' | 'í' | 'ì' | 'Î' | 'Ï' => Some('i'),
            'ô' | 'ö' | 'ó' | 'ò' | 'õ' | 'Ô' | 'Ö' => Some('o'),
            'ù' | 'û' | 'ü' | 'ú' | 'Ù' | 'Û' | 'Ü' => Some('u'),
            'ç' | 'Ç' => Some('c'),
            _ => None,
        };
        if let Some(c) = mapped {
            slug.push(c);
            prev_dash = false;
        } else if !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    let slug: String = slug.chars().take(48).collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "skali".to_string()
    } else {
        slug
    }
}

fn detect_ffmpeg_task(config: AppConfig, manual: bool) -> Task<Message> {
    Task::perform(
        async move {
            tokio::task::spawn_blocking(move || {
                let bins = locate_ffmpeg(&config);
                let hw = bins
                    .as_ref()
                    .map(detect_hw_encoders)
                    .unwrap_or_else(|| vec![HwEncoder::Cpu]);
                (bins, hw)
            })
            .await
            .unwrap_or_else(|_| (None, vec![HwEncoder::Cpu]))
        },
        move |(bins, hw)| Message::FfmpegDetected(bins, hw, manual),
    )
}

fn detect_hw_task(bins: FfmpegBins) -> Task<Message> {
    Task::perform(
        async move {
            tokio::task::spawn_blocking(move || detect_hw_encoders(&bins))
                .await
                .unwrap_or_else(|_| vec![HwEncoder::Cpu])
        },
        Message::HwEncodersDetected,
    )
}

fn detect_ytdlp_task(config: AppConfig, manual: bool) -> Task<Message> {
    Task::perform(
        async move {
            tokio::task::spawn_blocking(move || locate_ytdlp(&config))
                .await
                .unwrap_or(None)
        },
        move |bin| Message::YtdlpDetected(bin, manual),
    )
}

#[derive(Clone, Copy)]
enum BadgeTone {
    Green,
    Amber,
    Red,
}

fn status_badge<'a>(label: impl Into<String>, tone: BadgeTone) -> Element<'a, Message> {
    let (fg, bg, border) = match tone {
        BadgeTone::Green => (
            Color::from_rgb8(0x6E, 0xE7, 0xB7),
            Color::from_rgb8(0x12, 0x2B, 0x22),
            Color::from_rgb8(0x1E, 0x4D, 0x3B),
        ),
        BadgeTone::Amber => (
            Color::from_rgb8(0xFC, 0xD3, 0x4D),
            Color::from_rgb8(0x2B, 0x22, 0x10),
            Color::from_rgb8(0x52, 0x3E, 0x18),
        ),
        BadgeTone::Red => (
            Color::from_rgb8(0xFC, 0xA5, 0xA5),
            Color::from_rgb8(0x2B, 0x15, 0x18),
            Color::from_rgb8(0x52, 0x22, 0x28),
        ),
    };
    container(text(label.into()).size(12).color(fg))
        .padding([4, 10])
        .style(move |_| container::Style {
            background: Some(Background::Color(bg)),
            border: Border {
                color: border,
                width: 1.0,
                radius: 99.0.into(),
            },
            ..Default::default()
        })
        .into()
}

fn win_ctrl_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let bg = match status {
        button::Status::Hovered => Some(Background::Color(Color::from_rgb8(0x23, 0x28, 0x35))),
        button::Status::Pressed => Some(Background::Color(Color::from_rgb8(0x2E, 0x34, 0x45))),
        _ => None,
    };
    button::Style {
        background: bg,
        text_color: Color::from_rgb8(0xC7, 0xCC, 0xD6),
        border: Border {
            radius: 5.0.into(),
            ..Default::default()
        },
        ..Default::default()
    }
}

fn win_close_btn(_theme: &Theme, status: button::Status) -> button::Style {
    let bg = match status {
        button::Status::Hovered => Some(Background::Color(Color::from_rgb8(0xDC, 0x26, 0x26))),
        button::Status::Pressed => Some(Background::Color(Color::from_rgb8(0xB9, 0x1C, 0x1C))),
        _ => None,
    };
    button::Style {
        background: bg,
        text_color: Color::from_rgb8(0xE5, 0xE7, 0xEB),
        border: Border {
            radius: 5.0.into(),
            ..Default::default()
        },
        ..Default::default()
    }
}

fn resize_handle<'a>(
    w: Length,
    h: Length,
    dir: window::Direction,
    cursor: mouse::Interaction,
) -> Element<'a, Message> {
    mouse_area(Space::new().width(w).height(h))
        .on_press(Message::WindowDragResize(dir))
        .interaction(cursor)
        .into()
}

fn wrap_with_frameless_resize<'a>(content: Element<'a, Message>) -> Element<'a, Message> {
    let edge = 5.0;
    let corner = 8.0;

    let top = row![
        resize_handle(
            Length::Fixed(corner),
            Length::Fixed(edge),
            window::Direction::NorthWest,
            mouse::Interaction::ResizingDiagonallyDown,
        ),
        resize_handle(
            Length::Fill,
            Length::Fixed(edge),
            window::Direction::North,
            mouse::Interaction::ResizingVertically,
        ),
        resize_handle(
            Length::Fixed(corner),
            Length::Fixed(edge),
            window::Direction::NorthEast,
            mouse::Interaction::ResizingDiagonallyUp,
        ),
    ];

    let middle = row![
        resize_handle(
            Length::Fixed(edge),
            Length::Fill,
            window::Direction::West,
            mouse::Interaction::ResizingHorizontally,
        ),
        container(content).width(Length::Fill).height(Length::Fill),
        resize_handle(
            Length::Fixed(edge),
            Length::Fill,
            window::Direction::East,
            mouse::Interaction::ResizingHorizontally,
        ),
    ]
    .height(Length::Fill);

    let bottom = row![
        resize_handle(
            Length::Fixed(corner),
            Length::Fixed(edge),
            window::Direction::SouthWest,
            mouse::Interaction::ResizingDiagonallyUp,
        ),
        resize_handle(
            Length::Fill,
            Length::Fixed(edge),
            window::Direction::South,
            mouse::Interaction::ResizingVertically,
        ),
        resize_handle(
            Length::Fixed(corner),
            Length::Fixed(edge),
            window::Direction::SouthEast,
            mouse::Interaction::ResizingDiagonallyDown,
        ),
    ];

    container(column![top, middle, bottom].height(Length::Fill))
        .width(Length::Fill)
        .height(Length::Fill)
        .style(|_| container::Style {
            background: Some(Background::Color(Color::from_rgb8(0x0B, 0x0C, 0x0F))),
            border: Border {
                color: Color::from_rgb8(0x25, 0x29, 0x34),
                width: 1.0,
                ..Default::default()
            },
            ..Default::default()
        })
        .into()
}

fn format_bytes_human(bytes: u64, lang: Language) -> String {
    let units = match lang {
        Language::Fr => ["o", "Ko", "Mo", "Go", "To"],
        Language::En => ["B", "KB", "MB", "GB", "TB"],
    };
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < units.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    let formatted = if idx <= 1 || val >= 100.0 {
        format!("{val:.0}")
    } else {
        format!("{val:.1}")
    };
    let formatted = if lang == Language::Fr {
        formatted.replace('.', ",")
    } else {
        formatted
    };
    format!("{formatted} {}", units[idx])
}

fn format_speed_human(bytes_per_sec: f64, lang: Language) -> String {
    format!(
        "{}/s",
        format_bytes_human(bytes_per_sec.max(0.0) as u64, lang)
    )
}

/// Formats byte counts in decimal SI units (1 GB = 10^9 B) to match Cloudflare R2 billing.
fn format_decimal_size(bytes: u64, lang: Language) -> String {
    let units = match lang {
        Language::Fr => ["o", "Ko", "Mo", "Go", "To"],
        Language::En => ["B", "KB", "MB", "GB", "TB"],
    };
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1000.0 && idx < units.len() - 1 {
        val /= 1000.0;
        idx += 1;
    }
    let raw = if idx <= 1 || val >= 100.0 {
        format!("{:.0}", val)
    } else {
        format!("{:.1}", val)
    };
    let formatted = match lang {
        Language::Fr => raw.replace('.', ","),
        Language::En => raw,
    };
    format!("{formatted} {}", units[idx])
}

fn format_marginal_r2_cost(monthly_usd: f64, lang: Language) -> String {
    let unit = match lang {
        Language::Fr => "mois",
        Language::En => "mo",
    };
    if monthly_usd < 0.01 {
        match lang {
            Language::Fr => format!("< 0,01 $/{unit}"),
            Language::En => format!("< $0.01/{unit}"),
        }
    } else {
        let raw = format!("{monthly_usd:.2}");
        match lang {
            Language::Fr => format!("~{} $/{unit}", raw.replace('.', ",")),
            Language::En => format!("~${raw}/{unit}"),
        }
    }
}

/// Opens a URL or local folder/file without ever blocking the Iced UI thread
/// (fixes Linux Wayland/xdg-open freezes when a file manager stays open).
/// Builds the command that installs a downloaded Arch `PKGBUILD`, e.g.
/// `cd '/home/me/Downloads/skali-bin-0.9.11' && makepkg -si`. The folder is single-quoted
/// for the shell (an embedded `'` becomes `'\''`) so the user can paste it as is.
fn makepkg_install_command(dir: &Path) -> String {
    let quoted = dir.display().to_string().replace('\'', "'\\''");
    format!("cd '{quoted}' && makepkg -si")
}

fn open_external_detached(target: impl Into<std::ffi::OsString>) {
    let target = target.into();
    let _ = std::thread::Builder::new()
        .name("skali-open-external".into())
        .spawn(move || {
            let _ = open::that_detached(target);
        });
}

fn cleanup_orphan_job_dirs(queue: &PublishQueue) {
    let Ok(jobs_root) = AppConfig::data_dir().map(|d| d.join("jobs")) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(&jobs_root) else {
        return;
    };
    let active_ids: HashSet<&str> = queue.jobs.iter().map(|j| j.id.as_str()).collect();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str())
            && !active_ids.contains(name)
        {
            tracing::info!(orphan_job = %name, "Cleaning up orphan job working directory");
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_pasteable_makepkg_command() {
        assert_eq!(
            makepkg_install_command(Path::new("/home/me/Téléchargements/skali-bin-0.9.11")),
            "cd '/home/me/Téléchargements/skali-bin-0.9.11' && makepkg -si"
        );
        assert_eq!(
            makepkg_install_command(Path::new("/home/me/My Downloads/it's/skali-bin-0.9.11")),
            "cd '/home/me/My Downloads/it'\\''s/skali-bin-0.9.11' && makepkg -si"
        );
    }

    #[test]
    fn formats_bytes_human_bilingually() {
        assert_eq!(format_bytes_human(512, Language::Fr), "512 o");
        assert_eq!(format_bytes_human(512, Language::En), "512 B");
        assert_eq!(
            format_bytes_human(18 * 1024 * 1024 * 1024 + 430 * 1024 * 1024, Language::Fr),
            "18,4 Go"
        );
        assert_eq!(
            format_bytes_human(18 * 1024 * 1024 * 1024 + 430 * 1024 * 1024, Language::En),
            "18.4 GB"
        );
        assert_eq!(
            format_speed_human(10.5 * 1024.0 * 1024.0, Language::Fr),
            "10,5 Mo/s"
        );
    }

    #[test]
    fn formats_decimal_size_and_r2_cost_bilingually() {
        assert_eq!(format_decimal_size(1_850_000_000, Language::Fr), "1,9 Go");
        assert_eq!(format_decimal_size(1_850_000_000, Language::En), "1.9 GB");
        assert_eq!(format_decimal_size(130_000_000, Language::Fr), "130 Mo");
        assert_eq!(
            format_marginal_r2_cost(0.002, Language::Fr),
            "< 0,01 $/mois"
        );
        assert_eq!(format_marginal_r2_cost(0.002, Language::En), "< $0.01/mo");
        assert_eq!(format_marginal_r2_cost(0.04, Language::Fr), "~0,04 $/mois");
        assert_eq!(format_marginal_r2_cost(0.04, Language::En), "~$0.04/mo");
    }
}
