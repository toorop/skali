use anyhow::{Context, Result};
use clap::{Parser, Subcommand, ValueEnum};
use std::path::PathBuf;

use skali_core::config::{AppConfig, InstanceConfig, Language};
use skali_core::deploy::{
    BundleSource, CfRegion, CloudflareApi, DeployEvent, DeployNewParams, adopt_skali_instance,
    deploy_new_instance, detect_default_region, discover_skali_instances, normalize_instance_url,
    rollback_instance, update_instance,
};
use skali_core::encode::{EncodePlan, EncodePreset, HwAccelPreference, encode_video_package};
use skali_core::ffmpeg::{
    HwEncoder, detect_hw_encoders, download_managed_ffmpeg, locate_ffmpeg, probe_media,
};
use skali_core::import::{
    LocalFileSource, VideoSource, YoutubeCookieSource, YoutubeHistory, YoutubeJobSource,
    download_managed_ytdlp, fetch_youtube_catalog, locate_ytdlp,
};
use skali_core::updates::{APP_VERSION, fetch_latest_release, is_version_newer};
use skali_core::upload::{
    JobStatus, PublishEvent, PublishQueue, SkaliClient, StreamHealthCheck, run_publish_job,
};

#[derive(Parser)]
#[command(name = "skali", version, about = "Skali sovereign video publisher CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Clone, Copy, ValueEnum)]
enum CliPreset {
    Auto,
    Archive,
    #[value(name = "1080p")]
    Max1080p,
    Eco,
}

impl From<CliPreset> for EncodePreset {
    fn from(value: CliPreset) -> Self {
        match value {
            CliPreset::Auto => EncodePreset::Auto4k,
            CliPreset::Archive => EncodePreset::Archive4k,
            CliPreset::Max1080p => EncodePreset::Max1080p,
            CliPreset::Eco => EncodePreset::Eco,
        }
    }
}

#[derive(Subcommand)]
enum Commands {
    /// Manage Skali server instances (multi-instance support)
    Instance {
        #[command(subcommand)]
        action: InstanceCommands,
    },
    /// Check or download FFmpeg / FFprobe binaries
    Ffmpeg {
        #[command(subcommand)]
        action: FfmpegCommands,
    },
    /// Check or download yt-dlp binary (used for YouTube imports)
    Ytdlp {
        #[command(subcommand)]
        action: YtdlpCommands,
    },
    /// Import videos from external platforms (YouTube)
    Import {
        #[command(subcommand)]
        action: ImportCommands,
    },
    /// Inspect media metadata using FFprobe
    Probe { file: PathBuf },
    /// Encode a video locally into an HLS fMP4 (CMAF) package
    Encode {
        file: PathBuf,
        #[arg(long, default_value = "auto")]
        preset: CliPreset,
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        cpu_only: bool,
        /// Also remux a lossless faststart MP4 (`download/video.mp4`)
        #[arg(long)]
        allow_download: bool,
    },
    /// Encode and upload one or more videos directly to R2 via Skali
    Publish {
        files: Vec<PathBuf>,
        #[arg(long, default_value = "auto")]
        preset: CliPreset,
        #[arg(long)]
        instance: Option<String>,
        #[arg(long)]
        metadata: Option<PathBuf>,
        #[arg(long)]
        cpu_only: bool,
        /// Generate and upload a standard MP4 download and enable download on the video
        #[arg(long)]
        allow_download: bool,
    },
    /// Resume any unfinished jobs from the persistent queue
    Resume,
    /// Deploy a new Skali Web instance directly to Cloudflare via REST API
    Deploy {
        /// Cloudflare API token (or set CLOUDFLARE_API_TOKEN env var)
        #[arg(long)]
        cf_token: Option<String>,
        /// Admin email address for the new instance
        #[arg(long)]
        admin_email: String,
        /// Display name of your video site
        #[arg(long, default_value = "Skali")]
        site_name: String,
        /// Local instance label (e.g. Prod, Sandbox)
        #[arg(long, default_value = "Prod")]
        name: String,
        /// Cloudflare Worker script name (default: skali)
        #[arg(long, default_value = "skali")]
        script_name: String,
        /// Cloudflare region hint: weur, eeur, enam, wnam, apac, auto
        #[arg(long)]
        region: Option<String>,
        /// Optional custom hostname (e.g. video.example.com); omit to use free *.workers.dev
        #[arg(long)]
        domain: Option<String>,
        /// Optional local skali-web-*.zip bundle (defaults to latest GitHub Release)
        #[arg(long)]
        bundle: Option<PathBuf>,
    },
    /// Recover and link existing Cloudflare Skali instances (new computer or Wrangler deployment)
    Recover {
        /// Cloudflare API token (or set CLOUDFLARE_API_TOKEN env var)
        #[arg(long)]
        cf_token: Option<String>,
        /// Optional Worker script name to recover (defaults to all discovered Skali Workers)
        #[arg(long)]
        script: Option<String>,
        /// Optional local instance label (only applies when recovering a single instance)
        #[arg(long)]
        name: Option<String>,
        /// Only scan and print discovered instances without modifying local config or D1
        #[arg(long)]
        list_only: bool,
    },
    /// Update a Cloudflare-managed Skali Web instance to the latest release
    Update {
        #[arg(long)]
        instance: Option<String>,
        #[arg(long)]
        cf_token: Option<String>,
        #[arg(long)]
        bundle: Option<PathBuf>,
    },
    /// Roll back a Cloudflare-managed Skali Web instance to its previous Worker version
    Rollback {
        #[arg(long)]
        instance: Option<String>,
        #[arg(long)]
        cf_token: Option<String>,
    },
    /// Check for Skali App & Web updates from GitHub Releases
    CheckUpdates,
    /// Probe an HLS segment externally to detect Cloudflare CDN restriction pages (exit 0=ok, 2=restricted)
    CheckStream {
        /// Target instance name (defaults to the active instance)
        #[arg(long)]
        instance: Option<String>,
        /// Output machine-readable JSON (ideal for n8n / Uptime Kuma / cron alerts)
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum InstanceCommands {
    Add {
        name: String,
        url: String,
        #[arg(long)]
        api_key: String,
    },
    List,
    Use {
        name: String,
    },
    Test {
        name: Option<String>,
    },
    Remove {
        name: String,
    },
}

#[derive(Subcommand)]
enum FfmpegCommands {
    Status,
    Download,
}

#[derive(Subcommand)]
enum YtdlpCommands {
    Status,
    Download,
}

#[derive(Subcommand)]
enum ImportCommands {
    /// Import a YouTube video, playlist, or channel via yt-dlp (keeps thumbnail, description, tags, chapters)
    Youtube {
        /// YouTube video, playlist, or channel URL
        url: String,
        #[arg(long, default_value = "auto")]
        preset: CliPreset,
        #[arg(long)]
        instance: Option<String>,
        /// Browser to read cookies from for private/unlisted videos (e.g. chromium, firefox, brave)
        #[arg(long)]
        cookies_from_browser: Option<String>,
        /// Path to a Netscape cookies.txt file
        #[arg(long)]
        cookies: Option<PathBuf>,
        /// Only list discovered videos without downloading or uploading
        #[arg(long)]
        list_only: bool,
        /// Optional maximum number of videos to import in this run
        #[arg(long)]
        limit: Option<usize>,
        /// Re-import videos even if their YouTube ID is already in history
        #[arg(long)]
        force: bool,
        #[arg(long)]
        cpu_only: bool,
        /// Generate and upload a standard MP4 download and enable download on imported videos
        #[arg(long)]
        allow_download: bool,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let cli = Cli::parse();
    let mut cfg = AppConfig::load()?;

    match cli.command {
        Commands::Instance { action } => match action {
            InstanceCommands::Add { name, url, api_key } => {
                cfg.upsert_instance(InstanceConfig {
                    name: name.clone(),
                    base_url: url,
                    api_key,
                    cloudflare: None,
                });
                cfg.save()?;
                println!("Instance '{name}' saved.");
            }
            InstanceCommands::List => {
                if cfg.instances.is_empty() {
                    println!(
                        "No instances configured. Use `skali instance add <name> <url> --api-key <key>`."
                    );
                } else {
                    for inst in &cfg.instances {
                        let marker = if cfg.active_instance.as_deref() == Some(&inst.name) {
                            "*"
                        } else {
                            " "
                        };
                        println!("{marker} {} -> {}", inst.name, inst.base_url);
                    }
                }
            }
            InstanceCommands::Use { name } => {
                if !cfg.instances.iter().any(|i| i.name == name) {
                    anyhow::bail!("Instance '{name}' not found");
                }
                cfg.active_instance = Some(name.clone());
                cfg.save()?;
                println!("Active instance set to '{name}'.");
            }
            InstanceCommands::Test { name } => {
                let inst = resolve_instance(&cfg, name.as_deref())?;
                let client = SkaliClient::from_instance(inst)?;
                let me = client.test_connection().await?;
                println!(
                    "Connected to '{}' ({}) as {}",
                    me.site.name,
                    inst.base_url,
                    me.user.map(|u| u.email).unwrap_or_default()
                );
            }
            InstanceCommands::Remove { name } => {
                if cfg.remove_instance(&name) {
                    cfg.save()?;
                    println!("Removed instance '{name}'.");
                } else {
                    println!("Instance '{name}' not found.");
                }
            }
        },

        Commands::Ffmpeg { action } => match action {
            FfmpegCommands::Status => match locate_ffmpeg(&cfg) {
                Some(bins) => {
                    let encoders = detect_hw_encoders(&bins);
                    println!("FFmpeg:  {} ({:?})", bins.ffmpeg.display(), bins.source);
                    println!("FFprobe: {}", bins.ffprobe.display());
                    println!("Version: {}", bins.version);
                    let enc_names: Vec<&str> = encoders.iter().map(|e| e.label()).collect();
                    println!("Encoders: {}", enc_names.join(", "));
                }
                None => {
                    println!(
                        "FFmpeg/FFprobe not found. Run `skali ffmpeg download` to install official builds."
                    );
                }
            },
            FfmpegCommands::Download => {
                let bins = download_managed_ffmpeg(|p| {
                    if let Some(total) = p.total_bytes {
                        let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                        eprint!("\r{}: {:.1}%   ", p.stage, pct);
                    } else {
                        eprintln!("{}", p.stage);
                    }
                })
                .await?;
                eprintln!();
                println!(
                    "Installed FFmpeg {} at {}",
                    bins.version,
                    bins.ffmpeg.display()
                );
            }
        },

        Commands::Ytdlp { action } => match action {
            YtdlpCommands::Status => match locate_ytdlp(&cfg) {
                Some(bin) => {
                    println!("yt-dlp:  {} ({:?})", bin.path.display(), bin.source);
                    println!("Version: {}", bin.version);
                }
                None => {
                    println!(
                        "yt-dlp not found. Run `skali ytdlp download` to install the official binary."
                    );
                }
            },
            YtdlpCommands::Download => {
                let bin = download_managed_ytdlp(|p| {
                    if let Some(total) = p.total_bytes {
                        let pct = (p.downloaded_bytes as f64 / total as f64) * 100.0;
                        eprint!("\r{}: {:.1}%   ", p.stage, pct);
                    } else {
                        eprintln!("{}", p.stage);
                    }
                })
                .await?;
                eprintln!();
                println!("Installed yt-dlp {} at {}", bin.version, bin.path.display());
            }
        },

        Commands::Import { action } => match action {
            ImportCommands::Youtube {
                url,
                preset,
                instance,
                cookies_from_browser,
                cookies,
                list_only,
                limit,
                force,
                cpu_only,
                allow_download,
            } => {
                let ytdlp = locate_ytdlp(&cfg).context(
                    "yt-dlp not found. Run `skali ytdlp download` or install yt-dlp first.",
                )?;
                let cookie_src = if let Some(file) = cookies {
                    YoutubeCookieSource::File(file)
                } else if let Some(browser) = cookies_from_browser {
                    YoutubeCookieSource::Browser(browser)
                } else {
                    YoutubeCookieSource::None
                };

                let history = YoutubeHistory::load().unwrap_or_default();
                println!("Inspecting YouTube URL via yt-dlp ({})…", ytdlp.version);
                let catalog = fetch_youtube_catalog(&ytdlp, &url, &cookie_src, &history).await?;

                if let Some(title) = &catalog.source_title {
                    println!("Source: {title}");
                }
                println!("Found {} video(s).", catalog.items.len());

                if list_only {
                    for (idx, item) in catalog.items.iter().enumerate() {
                        let dur = item
                            .duration_sec
                            .map(|d| format!("{}:{:02}", (d as u64) / 60, (d as u64) % 60))
                            .unwrap_or_else(|| "?".to_string());
                        let date = item.upload_date.as_deref().unwrap_or("-");
                        let imported_tag = if item.already_imported {
                            " [already imported]"
                        } else {
                            ""
                        };
                        let avail_tag = item
                            .availability
                            .as_deref()
                            .map(|a| format!(" ({a})"))
                            .unwrap_or_default();
                        println!(
                            "{:>3}. [{}] {} ({}, {}){}{}",
                            idx + 1,
                            item.id,
                            item.title,
                            dur,
                            date,
                            avail_tag,
                            imported_tag
                        );
                    }
                    return Ok(());
                }

                let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
                let inst = resolve_instance(&cfg, instance.as_deref())?.clone();
                let hw_pref = if cpu_only {
                    HwAccelPreference::CpuOnly
                } else {
                    cfg.hw_accel
                };

                let mut to_import: Vec<_> = catalog
                    .items
                    .into_iter()
                    .filter(|item| force || !item.already_imported)
                    .collect();
                if let Some(max) = limit {
                    to_import.truncate(max);
                }

                if to_import.is_empty() {
                    println!(
                        "All discovered videos have already been imported (use --force to re-import)."
                    );
                    return Ok(());
                }

                let mut queue = PublishQueue::load()?;
                let total = to_import.len();

                for (idx, item) in to_import.into_iter().enumerate() {
                    if idx > 0 {
                        // Gentle pause between consecutive YouTube downloads
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    }
                    println!(
                        "\n[{}/{}] Importing '{}' ({})",
                        idx + 1,
                        total,
                        item.title,
                        item.id
                    );
                    let was_unlisted = item
                        .availability
                        .as_deref()
                        .is_some_and(|a| a.eq_ignore_ascii_case("unlisted"));
                    let mut job = PublishQueue::new_youtube_job(
                        YoutubeJobSource {
                            video_id: item.id,
                            url: item.url,
                            title_hint: item.title,
                            cookies: cookie_src.clone(),
                            was_unlisted,
                        },
                        inst.name.clone(),
                        preset.into(),
                        allow_download,
                    )?;
                    let job_idx = queue.jobs.len();
                    queue.jobs.push(job.clone());
                    let _ = queue.save();

                    let res = run_publish_job(
                        &mut job,
                        &bins,
                        Some(&ytdlp),
                        &inst,
                        hw_pref,
                        cfg.upload_concurrency,
                        |ev| {
                            if let PublishEvent::JobCheckpointed(snapshot) = ev {
                                queue.jobs[job_idx] = *snapshot;
                                let _ = queue.save();
                            } else {
                                print_event(ev);
                            }
                        },
                    )
                    .await;

                    if let Err(err) = res {
                        job.status = JobStatus::Failed;
                        job.last_error = Some(err.to_string());
                        queue.jobs[job_idx] = job;
                        queue.save()?;
                        return Err(err);
                    }
                    queue.jobs[job_idx] = job;
                    queue.save()?;
                }
            }
        },

        Commands::Probe { file } => {
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let probe = probe_media(&bins, &file)?;
            println!("{}", serde_json::to_string_pretty(&probe)?);
        }

        Commands::Encode {
            file,
            preset,
            out,
            cpu_only,
            allow_download,
        } => {
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let probe = probe_media(&bins, &file)?;
            let encoder = if cpu_only {
                HwEncoder::Cpu
            } else {
                *detect_hw_encoders(&bins).first().unwrap_or(&HwEncoder::Cpu)
            };
            let plan = EncodePlan::from_probe(&probe, preset.into(), encoder);
            let res =
                encode_video_package(&bins, &file, &out, &probe, &plan, allow_download, |p| {
                    eprint!(
                        "\r{} — {:.1}% {}   ",
                        p.stage,
                        p.percent,
                        p.speed.as_deref().unwrap_or("")
                    );
                })
                .await?;
            eprintln!();
            println!(
                "Done! Master: {} ({} bytes, {} thumbnails, sprite: {})",
                res.master_playlist.display(),
                res.total_size_bytes,
                res.auto_thumbnails.len(),
                res.has_sprite
            );
        }

        Commands::Publish {
            files,
            preset,
            instance,
            metadata,
            cpu_only,
            allow_download,
        } => {
            if files.is_empty() {
                anyhow::bail!("Provide at least one video file");
            }
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let inst = resolve_instance(&cfg, instance.as_deref())?.clone();
            let hw_pref = if cpu_only {
                HwAccelPreference::CpuOnly
            } else {
                cfg.hw_accel
            };

            let src = LocalFileSource {
                files,
                sidecar_metadata: metadata,
            };
            let items = src.discover()?;
            let mut queue = PublishQueue::load()?;

            for mut item in items {
                item.metadata.allow_download |= allow_download;
                let mut job = PublishQueue::new_job(
                    item.video_path,
                    inst.name.clone(),
                    preset.into(),
                    item.metadata,
                )?;
                let job_idx = queue.jobs.len();
                queue.jobs.push(job.clone());
                let _ = queue.save();

                let res = run_publish_job(
                    &mut job,
                    &bins,
                    None,
                    &inst,
                    hw_pref,
                    cfg.upload_concurrency,
                    |ev| {
                        if let PublishEvent::JobCheckpointed(snapshot) = ev {
                            queue.jobs[job_idx] = *snapshot;
                            let _ = queue.save();
                        } else {
                            print_event(ev);
                        }
                    },
                )
                .await;

                if let Err(err) = res {
                    job.status = JobStatus::Failed;
                    job.last_error = Some(err.to_string());
                    queue.jobs[job_idx] = job;
                    queue.save()?;
                    return Err(err);
                }
                queue.jobs[job_idx] = job;
                queue.save()?;
            }
        }

        Commands::Resume => {
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let ytdlp = locate_ytdlp(&cfg);
            let mut queue = PublishQueue::load()?;
            let mut resumed = 0;

            for idx in 0..queue.jobs.len() {
                if queue.jobs[idx].status == JobStatus::Completed {
                    continue;
                }
                let inst = resolve_instance(&cfg, Some(&queue.jobs[idx].instance_name))?.clone();
                resumed += 1;
                let mut job = queue.jobs[idx].clone();
                let res = run_publish_job(
                    &mut job,
                    &bins,
                    ytdlp.as_ref(),
                    &inst,
                    cfg.hw_accel,
                    cfg.upload_concurrency,
                    |ev| {
                        if let PublishEvent::JobCheckpointed(snapshot) = ev {
                            queue.jobs[idx] = *snapshot;
                            let _ = queue.save();
                        } else {
                            print_event(ev);
                        }
                    },
                )
                .await;
                if let Err(err) = res {
                    job.status = JobStatus::Failed;
                    job.last_error = Some(err.to_string());
                }
                queue.jobs[idx] = job;
                let _ = queue.save();
            }
            queue.save()?;
            if resumed == 0 {
                println!("No pending or failed jobs to resume.");
            }
        }

        Commands::Deploy {
            cf_token,
            admin_email,
            site_name,
            name,
            script_name,
            region,
            domain,
            bundle,
        } => {
            let cf_token = cf_token
                .or_else(|| std::env::var("CLOUDFLARE_API_TOKEN").ok())
                .or_else(|| cfg.cloudflare_api_token.clone())
                .context("Missing Cloudflare API token (--cf-token or CLOUDFLARE_API_TOKEN)")?;
            let cf = CloudflareApi::new(&cf_token)?;
            let accounts = cf.list_accounts().await?;
            let account = accounts
                .first()
                .context("No Cloudflare account found for this API token")?;
            let chosen_region = region
                .as_deref()
                .map(CfRegion::from_code)
                .unwrap_or_else(detect_default_region);

            let custom_domain = if let Some(host) = domain {
                let zones = cf.list_zones(&account.id).await?;
                let zone = zones
                    .iter()
                    .find(|z| host == z.name || host.ends_with(&format!(".{}", z.name)))
                    .with_context(|| format!("No active Cloudflare zone matching '{host}'"))?;
                Some((host, zone.id.clone()))
            } else {
                None
            };

            let d1_name = format!("{script_name}-db");
            let r2_name = format!("{script_name}-media");
            let bundle_source = bundle
                .map(BundleSource::LocalZip)
                .unwrap_or(BundleSource::LatestGitHubRelease);

            let res = deploy_new_instance(
                DeployNewParams {
                    api_token: cf_token.clone(),
                    account_id: account.id.clone(),
                    instance_name: name.clone(),
                    site_name,
                    admin_email,
                    default_locale: Language::Fr,
                    region: chosen_region,
                    script_name,
                    d1_database_name: d1_name,
                    r2_bucket_name: r2_name,
                    custom_domain,
                    enable_email_binding: false,
                },
                bundle_source,
                print_deploy_event,
            )
            .await?;

            cfg.cloudflare_api_token = Some(cf_token);
            cfg.upsert_instance(res.instance.clone());
            cfg.active_instance = Some(res.instance.name.clone());
            cfg.save()?;

            println!(
                "\nDeployed Skali v{} -> {}\nInstance '{}' saved and set as active.",
                res.web_version, res.instance.base_url, res.instance.name
            );
        }

        Commands::Recover {
            cf_token,
            script,
            name,
            list_only,
        } => {
            let token = cf_token
                .or_else(|| std::env::var("CLOUDFLARE_API_TOKEN").ok())
                .or_else(|| cfg.cloudflare_api_token.clone())
                .context(
                    "Missing Cloudflare API token (--cf-token, CLOUDFLARE_API_TOKEN, or saved in config)",
                )?;
            println!("Scanning Cloudflare account(s) for Skali Workers…");
            let mut found = discover_skali_instances(&token).await?;
            if let Some(ref target_script) = script {
                found.retain(|d| d.script_name == *target_script);
            }
            if found.is_empty() {
                println!("No Skali Worker instances found on this Cloudflare account.");
                return Ok(());
            }

            for d in &found {
                let ver = d
                    .deployed_web_version
                    .as_deref()
                    .map(|v| format!("v{v}"))
                    .unwrap_or_else(|| "unknown version".to_string());
                println!(
                    "  • {} ({}) -> {} [{}] (D1: {}, R2: {})",
                    d.site_name,
                    d.script_name,
                    d.base_url,
                    ver,
                    d.d1_database_name,
                    d.r2_bucket_name
                );
            }

            if list_only {
                return Ok(());
            }

            let custom_name = if found.len() == 1 { name } else { None };
            let mut adopted_count = 0usize;
            for d in &found {
                let target_url_norm = normalize_instance_url(&d.base_url);
                let existing = cfg.instances.iter().find(|i| {
                    normalize_instance_url(&i.base_url) == target_url_norm
                        || i.cloudflare.as_ref().is_some_and(|c| {
                            c.account_id == d.account_id && c.script_name == d.script_name
                        })
                });
                let desired_name = custom_name
                    .clone()
                    .or_else(|| existing.map(|e| e.name.clone()));
                let existing_key = existing.map(|e| e.api_key.clone());

                let inst =
                    adopt_skali_instance(&token, d, desired_name, existing_key, print_deploy_event)
                        .await?;
                let inst_name = inst.name.clone();
                let inst_url = inst.base_url.clone();
                cfg.upsert_instance(inst);
                adopted_count += 1;
                println!("Recovered '{inst_name}' ({inst_url}) with full Cloudflare management.");
            }

            cfg.cloudflare_api_token = Some(token);
            cfg.save()?;
            println!(
                "\nSaved {adopted_count} instance(s). You can now run `skali publish`, `skali update`, or `skali rollback`."
            );
        }

        Commands::Update {
            instance,
            cf_token,
            bundle,
        } => {
            let inst = resolve_instance(&cfg, instance.as_deref())?.clone();
            let token = cf_token
                .or_else(|| std::env::var("CLOUDFLARE_API_TOKEN").ok())
                .or_else(|| cfg.cloudflare_api_token.clone())
                .context("Missing Cloudflare API token (--cf-token, CLOUDFLARE_API_TOKEN, or saved in config)")?;
            let bundle_source = bundle
                .map(BundleSource::LocalZip)
                .unwrap_or(BundleSource::LatestGitHubRelease);
            let res = update_instance(&token, inst, bundle_source, print_deploy_event).await?;
            cfg.upsert_instance(res.instance.clone());
            cfg.save()?;
            println!(
                "\nUpdated '{}' to Skali Web v{} ({} new migration(s)).",
                res.instance.name,
                res.web_version,
                res.applied_migrations.len()
            );
        }

        Commands::Rollback { instance, cf_token } => {
            let inst = resolve_instance(&cfg, instance.as_deref())?.clone();
            let token = cf_token
                .or_else(|| std::env::var("CLOUDFLARE_API_TOKEN").ok())
                .or_else(|| cfg.cloudflare_api_token.clone())
                .context("Missing Cloudflare API token (--cf-token, CLOUDFLARE_API_TOKEN, or saved in config)")?;
            let (updated, vid) = rollback_instance(&token, inst, print_deploy_event).await?;
            cfg.upsert_instance(updated.clone());
            cfg.save()?;
            println!(
                "\nRolled back '{}' to Cloudflare version {vid}.",
                updated.name
            );
        }

        Commands::CheckUpdates => {
            println!("Skali version: v{APP_VERSION}");
            match fetch_latest_release().await {
                Ok(rel) => {
                    println!("Latest GitHub release: v{} ({})", rel.version, rel.html_url);
                    if is_version_newer(&rel.version, APP_VERSION) {
                        println!("-> App update available!");
                    } else {
                        println!("-> App is up to date.");
                    }
                    if let Some(inst) = cfg.active_instance_config()
                        && let Ok(client) = SkaliClient::from_instance(inst)
                        && let Ok(h) = client.health().await
                    {
                        let web_v = h.version.as_deref().unwrap_or("unknown");
                        println!("Active web instance '{}': v{web_v}", inst.name);
                        if let Some(v) = h.version.as_deref()
                            && is_version_newer(&rel.version, v)
                        {
                            println!("-> Web update available! Run `skali update`.");
                        }
                    }
                }
                Err(err) => println!("Could not check GitHub Releases: {err}"),
            }
        }

        Commands::CheckStream { instance, json } => {
            let inst = resolve_instance(&cfg, instance.as_deref())?;
            let client = SkaliClient::from_instance(inst)?;
            let check = client.check_stream_health().await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&check)?);
            } else {
                match &check {
                    StreamHealthCheck::Healthy {
                        video_id,
                        video_title,
                        segment_path,
                        http_status,
                        content_type,
                    } => {
                        println!(
                            "OK: '{}' stream healthy (video={} \"{}\", segment={}, HTTP {}, {})",
                            inst.name,
                            video_id,
                            video_title.as_deref().unwrap_or(""),
                            segment_path,
                            http_status,
                            content_type
                        );
                    }
                    StreamHealthCheck::NoVideos => {
                        println!("OK: '{}' has no published videos to probe yet.", inst.name);
                    }
                    StreamHealthCheck::Restricted {
                        video_id,
                        segment_path,
                        http_status,
                        content_type,
                        snippet,
                        ..
                    } => {
                        eprintln!(
                            "RESTRICTED: '{}' returned non-video payload (video={}, segment={}, HTTP {}, content-type='{}', snippet='{}')",
                            inst.name, video_id, segment_path, http_status, content_type, snippet
                        );
                        eprintln!("Appeal guide: https://skali.dppst.com/docs/cloudflare-terms/");
                    }
                }
            }
            if matches!(check, StreamHealthCheck::Restricted { .. }) {
                std::process::exit(2);
            }
        }
    }

    Ok(())
}

fn print_deploy_event(ev: DeployEvent) {
    match ev {
        DeployEvent::Step {
            step,
            total,
            message,
        } => println!("[{step}/{total}] {message}"),
        DeployEvent::Log(line) => println!("  {line}"),
    }
}

fn resolve_instance<'a>(cfg: &'a AppConfig, name: Option<&str>) -> Result<&'a InstanceConfig> {
    match name {
        Some(n) => cfg
            .instances
            .iter()
            .find(|i| i.name == n)
            .with_context(|| format!("Instance '{n}' not found")),
        None => cfg
            .active_instance_config()
            .context("No Skali instance configured. Run `skali instance add` first."),
    }
}

fn print_event(ev: PublishEvent) {
    match ev {
        PublishEvent::DownloadProgress {
            percent,
            speed,
            stage,
            ..
        } => {
            eprint!(
                "\r{stage}: {percent:.1}% {}   ",
                speed.as_deref().unwrap_or("")
            );
        }
        PublishEvent::Probed {
            title,
            duration_sec,
            width,
            height,
            ..
        } => {
            println!("Probed '{title}' ({width}x{height}, {duration_sec:.1}s)");
        }
        PublishEvent::EncodeProgress {
            percent,
            speed,
            stage,
            ..
        } => {
            eprint!(
                "\r{stage}: {percent:.1}% {}   ",
                speed.as_deref().unwrap_or("")
            );
        }
        PublishEvent::UploadProgress {
            uploaded_files,
            total_files,
            uploaded_bytes,
            total_bytes,
            ..
        } => {
            if total_bytes > 0 {
                let pct = (uploaded_bytes as f64 / total_bytes as f64 * 100.0).clamp(0.0, 100.0);
                eprint!(
                    "\rUploading: {:.1} / {:.1} MB ({pct:.0}%, {uploaded_files}/{total_files} files)   ",
                    uploaded_bytes as f64 / (1024.0 * 1024.0),
                    total_bytes as f64 / (1024.0 * 1024.0)
                );
            } else {
                eprint!("\rUploading: {uploaded_files}/{total_files} files   ");
            }
        }
        PublishEvent::JobCheckpointed(_) => {}
        PublishEvent::Completed {
            video_id,
            admin_edit_url,
            ..
        } => {
            eprintln!();
            println!("Published draft '{video_id}' -> {admin_edit_url}");
        }
        PublishEvent::Failed { error, .. } => {
            eprintln!("\nFailed: {error}");
        }
    }
}
