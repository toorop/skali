use anyhow::{Context, Result};
use clap::{Parser, Subcommand, ValueEnum};
use std::path::PathBuf;

use skali_core::config::{AppConfig, InstanceConfig};
use skali_core::encode::{EncodePlan, EncodePreset, HwAccelPreference, encode_video_package};
use skali_core::ffmpeg::{
    HwEncoder, detect_hw_encoders, download_managed_ffmpeg, locate_ffmpeg, probe_media,
};
use skali_core::import::{LocalFileSource, VideoSource};
use skali_core::upload::{JobStatus, PublishEvent, PublishQueue, SkaliClient, run_publish_job};

#[derive(Parser)]
#[command(name = "skali", version, about = "Skali sovereign video publisher CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Clone, Copy, ValueEnum)]
enum CliPreset {
    Auto,
    #[value(name = "1080p")]
    Max1080p,
    Eco,
}

impl From<CliPreset> for EncodePreset {
    fn from(value: CliPreset) -> Self {
        match value {
            CliPreset::Auto => EncodePreset::Auto4k,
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
    },
    /// Resume any unfinished jobs from the persistent queue
    Resume,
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
        } => {
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let probe = probe_media(&bins, &file)?;
            let encoder = if cpu_only {
                HwEncoder::Cpu
            } else {
                *detect_hw_encoders(&bins).first().unwrap_or(&HwEncoder::Cpu)
            };
            let plan = EncodePlan::from_probe(&probe, preset.into(), encoder);
            let res = encode_video_package(&bins, &file, &out, &probe, &plan, |p| {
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

            for item in items {
                let mut job = PublishQueue::new_job(
                    item.video_path,
                    inst.name.clone(),
                    preset.into(),
                    item.metadata,
                )?;
                let res = run_publish_job(
                    &mut job,
                    &bins,
                    &inst,
                    hw_pref,
                    cfg.upload_concurrency,
                    print_event,
                )
                .await;

                if let Err(err) = res {
                    job.status = JobStatus::Failed;
                    job.last_error = Some(err.to_string());
                    queue.jobs.push(job);
                    queue.save()?;
                    return Err(err);
                }
                queue.jobs.push(job);
                queue.save()?;
            }
        }

        Commands::Resume => {
            let bins = locate_ffmpeg(&cfg).context("FFmpeg not found")?;
            let mut queue = PublishQueue::load()?;
            let mut resumed = 0;

            for job in &mut queue.jobs {
                if job.status == JobStatus::Completed {
                    continue;
                }
                let inst = resolve_instance(&cfg, Some(&job.instance_name))?.clone();
                resumed += 1;
                let res = run_publish_job(
                    job,
                    &bins,
                    &inst,
                    cfg.hw_accel,
                    cfg.upload_concurrency,
                    print_event,
                )
                .await;
                if let Err(err) = res {
                    job.status = JobStatus::Failed;
                    job.last_error = Some(err.to_string());
                }
            }
            queue.save()?;
            if resumed == 0 {
                println!("No pending or failed jobs to resume.");
            }
        }
    }

    Ok(())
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
            ..
        } => {
            eprint!("\rUploading: {uploaded_files}/{total_files} files   ");
        }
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
