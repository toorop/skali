use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::encode::plan::{EncodePlan, EncodePreset};
use crate::encode::sprite::generate_sprite_sheet;
use crate::encode::thumbs::generate_thumbnails;
use crate::ffmpeg::{FfmpegBins, HwEncoder, MediaProbe};
use crate::process::tokio_command;

#[derive(Debug, Clone)]
pub struct EncodeProgress {
    pub percent: f32,
    pub speed: Option<String>,
    pub stage: String,
}

#[derive(Debug, Clone)]
pub struct EncodeOutput {
    pub output_dir: PathBuf,
    pub master_playlist: PathBuf,
    pub auto_thumbnails: Vec<String>,
    pub has_sprite: bool,
    pub has_download: bool,
    pub total_size_bytes: u64,
}

/// Runs the full local encoding pipeline:
/// 1. Multi-rendition HLS fMP4 (CMAF) transcoding (auto-falling back to CPU if HW fails)
/// 2. Optional lossless faststart MP4 remux (`download/video.mp4`) of the highest rendition (only when `generate_download_mp4` is true)
/// 3. 5 automatic WebP thumbnails
/// 4. Timeline hover preview sprite sheet (WebP + WebVTT)
pub async fn encode_video_package<F>(
    bins: &FfmpegBins,
    input: &Path,
    output_dir: &Path,
    probe: &MediaProbe,
    plan: &EncodePlan,
    generate_download_mp4: bool,
    mut on_progress: F,
) -> Result<EncodeOutput>
where
    F: FnMut(EncodeProgress),
{
    let hls_dir = output_dir.join("hls");
    let download_dir = output_dir.join("download");
    let thumbs_dir = output_dir.join("thumbs");
    let sprite_dir = output_dir.join("sprite");

    fs::create_dir_all(&hls_dir)?;
    if generate_download_mp4 {
        fs::create_dir_all(&download_dir)?;
    }
    fs::create_dir_all(&thumbs_dir)?;
    fs::create_dir_all(&sprite_dir)?;

    for i in 0..plan.renditions.len() {
        fs::create_dir_all(hls_dir.join(format!("v{i}")))?;
    }

    on_progress(EncodeProgress {
        percent: 0.0,
        speed: None,
        stage: format!("Encoding HLS ({})", plan.encoder.label()),
    });

    // Attempt with selected encoder; if hardware encoding fails unexpectedly, retry cleanly on CPU
    let hls_res = run_hls_ffmpeg(bins, input, &hls_dir, probe, plan, &mut on_progress).await;
    if let Err(err) = hls_res {
        if plan.encoder != HwEncoder::Cpu {
            tracing::warn!(
                "Hardware encoder {:?} failed ({err}); falling back to CPU libx264",
                plan.encoder
            );
            let mut cpu_plan = plan.clone();
            cpu_plan.encoder = HwEncoder::Cpu;
            on_progress(EncodeProgress {
                percent: 0.0,
                speed: None,
                stage: "Encoding HLS (CPU fallback)".to_string(),
            });
            run_hls_ffmpeg(bins, input, &hls_dir, probe, &cpu_plan, &mut on_progress).await?;
        } else {
            return Err(err);
        }
    }

    let has_download = if generate_download_mp4 {
        on_progress(EncodeProgress {
            percent: 88.0,
            speed: None,
            stage: "Preparing MP4 download".to_string(),
        });
        let best_idx = plan
            .renditions
            .iter()
            .enumerate()
            .max_by_key(|(_, r)| (u64::from(r.width) * u64::from(r.height), r.maxrate_kbps))
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        let download_mp4_path = fs::canonicalize(&download_dir)
            .unwrap_or_else(|_| download_dir.clone())
            .join("video.mp4");
        let remux_res = remux_hls_variant_to_mp4(
            bins,
            &hls_dir.join(format!("v{best_idx}")),
            &download_mp4_path,
        )
        .await;
        if let Err(err) = &remux_res {
            tracing::warn!("MP4 download remux skipped due to error: {err}");
            let _ = fs::remove_file(&download_mp4_path);
        }
        remux_res.is_ok()
    } else {
        false
    };

    on_progress(EncodeProgress {
        percent: 92.0,
        speed: None,
        stage: "Extracting thumbnails".to_string(),
    });
    let auto_thumbnails = generate_thumbnails(bins, input, &thumbs_dir, probe.duration_sec).await?;

    on_progress(EncodeProgress {
        percent: 96.0,
        speed: None,
        stage: "Generating timeline sprite".to_string(),
    });
    let sprite_res = generate_sprite_sheet(bins, input, &sprite_dir, probe.duration_sec).await;
    let has_sprite = sprite_res.is_ok();
    if let Err(err) = sprite_res {
        tracing::warn!("Sprite generation skipped due to error: {err}");
    }

    let total_size_bytes = compute_dir_size(output_dir);

    on_progress(EncodeProgress {
        percent: 100.0,
        speed: None,
        stage: "Encoding complete".to_string(),
    });

    Ok(EncodeOutput {
        output_dir: output_dir.to_path_buf(),
        master_playlist: hls_dir.join("master.m3u8"),
        auto_thumbnails,
        has_sprite,
        has_download,
        total_size_bytes,
    })
}

async fn run_hls_ffmpeg<F>(
    bins: &FfmpegBins,
    input: &Path,
    hls_dir: &Path,
    probe: &MediaProbe,
    plan: &EncodePlan,
    on_progress: &mut F,
) -> Result<()>
where
    F: FnMut(EncodeProgress),
{
    let mut cmd = tokio_command(&bins.ffmpeg);
    cmd.arg("-y")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error");

    if plan.encoder == HwEncoder::Vaapi {
        cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
    }

    cmd.arg("-i").arg(input);

    // Build filter_complex to split and scale in a single decode pass
    let count = plan.renditions.len();
    let mut filter_parts = Vec::new();
    let base_fmt = if plan.encoder == HwEncoder::Vaapi {
        "format=nv12"
    } else {
        "format=yuv420p"
    };

    if count == 1 {
        let r = &plan.renditions[0];
        let mut chain = format!(
            "[0:v]scale={}:{}:flags=lanczos,{}",
            r.width, r.height, base_fmt
        );
        if plan.encoder == HwEncoder::Vaapi {
            chain.push_str(",hwupload");
        }
        chain.push_str("[vout0]");
        filter_parts.push(chain);
    } else {
        let split_outs: String = (0..count).map(|i| format!("[vs{i}]")).collect();
        filter_parts.push(format!("[0:v]split={count}{split_outs}"));
        for (i, r) in plan.renditions.iter().enumerate() {
            let mut chain = format!(
                "[vs{i}]scale={}:{}:flags=lanczos,{}",
                r.width, r.height, base_fmt
            );
            if plan.encoder == HwEncoder::Vaapi {
                chain.push_str(",hwupload");
            }
            chain.push_str(&format!("[vout{i}]"));
            filter_parts.push(chain);
        }
    }

    cmd.args(["-filter_complex", &filter_parts.join(";")]);

    let mut var_stream_parts = Vec::new();
    for (i, r) in plan.renditions.iter().enumerate() {
        cmd.args(["-map", &format!("[vout{i}]")]);
        if plan.has_audio {
            cmd.args(["-map", "0:a:0"]);
        }

        let is_archive = plan.preset == EncodePreset::Archive4k;
        // Video encoder parameters per rendition
        cmd.args([&format!("-c:v:{i}"), plan.encoder.ffmpeg_h264_name()]);
        match plan.encoder {
            HwEncoder::Cpu => {
                let preset = if is_archive { "slow" } else { "medium" };
                cmd.args([
                    format!("-preset:v:{i}").as_str(),
                    preset,
                    format!("-crf:v:{i}").as_str(),
                    r.crf.to_string().as_str(),
                    format!("-profile:v:{i}").as_str(),
                    "high",
                ]);
            }
            HwEncoder::Nvenc => {
                let preset = if is_archive { "p7" } else { "p6" };
                let multipass = if is_archive { "fullres" } else { "qres" };
                let lookahead = if is_archive { "32" } else { "20" };
                cmd.args([
                    format!("-preset:v:{i}").as_str(),
                    preset,
                    format!("-tune:v:{i}").as_str(),
                    "hq",
                    format!("-rc:v:{i}").as_str(),
                    "vbr",
                    format!("-multipass:v:{i}").as_str(),
                    multipass,
                    format!("-spatial-aq:v:{i}").as_str(),
                    "1",
                    format!("-temporal-aq:v:{i}").as_str(),
                    "1",
                    format!("-rc-lookahead:v:{i}").as_str(),
                    lookahead,
                    format!("-cq:v:{i}").as_str(),
                    r.crf.to_string().as_str(),
                    format!("-b:v:{i}").as_str(),
                    "0",
                ]);
            }
            HwEncoder::Vaapi => {
                cmd.args([
                    &format!("-rc_mode:v:{i}"),
                    "CQP",
                    &format!("-qp:v:{i}"),
                    &r.crf.to_string(),
                ]);
            }
            HwEncoder::VideoToolbox => {
                if cfg!(target_arch = "aarch64") {
                    let q = (100u8).saturating_sub(r.crf * 2).clamp(35, 80);
                    cmd.args([&format!("-q:v:{i}"), &q.to_string()]);
                } else {
                    // Intel macOS VideoToolbox does not support constant-quality (-q:v); use target bitrate
                    let target_kbps = (r.maxrate_kbps * 4 / 5).max(500);
                    cmd.args([&format!("-b:v:{i}"), &format!("{target_kbps}k")]);
                }
            }
            HwEncoder::Qsv => {
                cmd.args([&format!("-global_quality:v:{i}"), &r.crf.to_string()]);
            }
            HwEncoder::Amf => {
                cmd.args([
                    &format!("-rc:v:{i}"),
                    "cqp",
                    &format!("-qp_i:v:{i}"),
                    &r.crf.to_string(),
                    &format!("-qp_p:v:{i}"),
                    &r.crf.to_string(),
                ]);
            }
        }

        // VBV ceiling + aligned keyframes for clean HLS segmentation
        cmd.args([
            &format!("-maxrate:v:{i}"),
            &format!("{}k", r.maxrate_kbps),
            &format!("-bufsize:v:{i}"),
            &format!("{}k", r.bufsize_kbps),
            &format!("-g:v:{i}"),
            &plan.gop_size.to_string(),
            &format!("-keyint_min:v:{i}"),
            &plan.gop_size.to_string(),
            &format!("-sc_threshold:v:{i}"),
            "0",
        ]);

        if plan.has_audio {
            cmd.args([
                &format!("-c:a:{i}"),
                "aac",
                &format!("-ac:a:{i}"),
                "2",
                &format!("-ar:a:{i}"),
                "48000",
                &format!("-b:a:{i}"),
                &format!("{}k", r.audio_bitrate_kbps),
            ]);
            var_stream_parts.push(format!("v:{i},a:{i}"));
        } else {
            var_stream_parts.push(format!("v:{i}"));
        }
    }

    cmd.args([
        "-f",
        "hls",
        "-hls_time",
        &plan.segment_duration_sec.to_string(),
        "-hls_playlist_type",
        "vod",
        "-hls_segment_type",
        "fmp4",
        "-hls_flags",
        "independent_segments",
        "-hls_fmp4_init_filename",
        "init.mp4",
        "-hls_segment_filename",
        "v%v/seg_%05d.m4s",
        "-master_pl_name",
        "master.m3u8",
        "-var_stream_map",
        &var_stream_parts.join(" "),
        "v%v/playlist.m3u8",
        "-progress",
        "pipe:1",
        "-nostats",
    ]);

    cmd.current_dir(hls_dir)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().context("Failed spawning ffmpeg process")?;
    let stdout = child.stdout.take().context("Missing ffmpeg stdout")?;
    let mut reader = BufReader::new(stdout).lines();

    let total_us = probe.duration_sec.max(0.1) * 1_000_000.0;
    let mut last_speed: Option<String> = None;

    while let Some(line) = reader.next_line().await? {
        if let Some(val) = line.strip_prefix("speed=") {
            let trimmed = val.trim();
            if trimmed != "N/A" && !trimmed.is_empty() {
                last_speed = Some(trimmed.to_string());
            }
        } else if let Some(val) = line.strip_prefix("out_time_us=")
            && let Ok(us) = val.trim().parse::<f64>()
        {
            let pct = ((us / total_us) * 88.0).clamp(0.0, 88.0) as f32;
            on_progress(EncodeProgress {
                percent: pct,
                speed: last_speed.clone(),
                stage: format!("Encoding HLS ({})", plan.encoder.label()),
            });
        }
    }

    let output = child.wait_with_output().await?;
    if !output.status.success() {
        anyhow::bail!(
            "ffmpeg HLS encoding failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    // Ensure init.mp4 files sit inside each variant directory cleanly if FFmpeg placed them at root
    // (FFmpeg places hls_fmp4_init_filename relative to playlist dir in modern versions)
    Ok(())
}

/// Losslessly remuxes an encoded HLS fMP4 variant (`playlist.m3u8`) into a standard
/// non-fragmented, faststart MP4 (`-c copy -movflags +faststart`).
/// Produces a universally compatible file for QuickTime, Windows, DaVinci Resolve, and Premiere Pro
/// without re-encoding.
async fn remux_hls_variant_to_mp4(
    bins: &FfmpegBins,
    variant_dir: &Path,
    output_mp4: &Path,
) -> Result<()> {
    let output = tokio_command(&bins.ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "playlist.m3u8",
            "-c",
            "copy",
            "-movflags",
            "+faststart",
        ])
        .arg(output_mp4)
        .current_dir(variant_dir)
        .kill_on_drop(true)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .context("Failed spawning ffmpeg for MP4 download remux")?;

    if !output.status.success() {
        anyhow::bail!(
            "ffmpeg MP4 remux failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    Ok(())
}

fn compute_dir_size(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok().map(|m| m.len()))
        .sum()
}
