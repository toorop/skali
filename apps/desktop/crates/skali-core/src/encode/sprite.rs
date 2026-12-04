use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

use crate::ffmpeg::FfmpegBins;
use crate::process::tokio_command;

const TILE_WIDTH: u32 = 160;
const TILE_HEIGHT: u32 = 90;
const GRID_COLS: u32 = 10;

#[derive(Debug, Clone)]
pub struct SpriteResult {
    pub image_path: PathBuf,
    pub vtt_path: PathBuf,
    pub interval_sec: u32,
    pub frame_count: u32,
}

pub fn choose_sprite_interval_sec(duration_sec: f64) -> u32 {
    if duration_sec <= 60.0 {
        2
    } else if duration_sec <= 600.0 {
        5
    } else if duration_sec <= 3600.0 {
        10
    } else {
        20
    }
}

/// Generates a WebP sprite sheet (`sprite/sprite.webp`) and standard WebVTT cue file
/// (`sprite/sprite.vtt`) using `#xywh=x,y,w,h` coordinates for timeline hover previews.
pub async fn generate_sprite_sheet(
    bins: &FfmpegBins,
    input: &Path,
    sprite_dir: &Path,
    duration_sec: f64,
) -> Result<SpriteResult> {
    let safe_dur = duration_sec.max(1.0);
    let interval_sec = choose_sprite_interval_sec(safe_dur);
    let frame_count = ((safe_dur / interval_sec as f64).ceil() as u32).clamp(1, 200);
    let rows = frame_count.div_ceil(GRID_COLS).max(1);

    let image_path = sprite_dir.join("sprite.webp");
    let vtt_path = sprite_dir.join("sprite.vtt");

    let vf = format!(
        "fps=1/{interval_sec},scale={TILE_WIDTH}:{TILE_HEIGHT}:force_original_aspect_ratio=decrease,pad={TILE_WIDTH}:{TILE_HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,tile={GRID_COLS}x{rows}"
    );

    let out = tokio_command(&bins.ffmpeg)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(input)
        .args([
            "-vf",
            &vf,
            "-frames:v",
            "1",
            "-c:v",
            "libwebp",
            "-quality",
            "72",
        ])
        .arg(&image_path)
        .output()
        .await
        .context("Failed executing ffmpeg for sprite sheet")?;

    if !out.status.success() || !image_path.exists() {
        anyhow::bail!(
            "ffmpeg sprite generation failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    let vtt = build_sprite_vtt(safe_dur, interval_sec, frame_count);
    fs::write(&vtt_path, vtt)?;

    Ok(SpriteResult {
        image_path,
        vtt_path,
        interval_sec,
        frame_count,
    })
}

pub fn build_sprite_vtt(duration_sec: f64, interval_sec: u32, frame_count: u32) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for i in 0..frame_count {
        let start = (i * interval_sec) as f64;
        let end = (((i + 1) * interval_sec) as f64).min(duration_sec.max(start + 1.0));
        let col = i % GRID_COLS;
        let row = i / GRID_COLS;
        let x = col * TILE_WIDTH;
        let y = row * TILE_HEIGHT;

        out.push_str(&format!(
            "{} --> {}\nsprite.webp#xywh={x},{y},{TILE_WIDTH},{TILE_HEIGHT}\n\n",
            format_vtt_ts(start),
            format_vtt_ts(end)
        ));
    }
    out
}

fn format_vtt_ts(sec: f64) -> String {
    let total_ms = (sec * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_s = total_ms / 1000;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_webvtt_sprite_cues() {
        let vtt = build_sprite_vtt(12.0, 5, 3);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:00.000 --> 00:00:05.000\nsprite.webp#xywh=0,0,160,90"));
        assert!(vtt.contains("00:00:05.000 --> 00:00:10.000\nsprite.webp#xywh=160,0,160,90"));
        assert!(vtt.contains("00:00:10.000 --> 00:00:12.000\nsprite.webp#xywh=320,0,160,90"));
    }
}
