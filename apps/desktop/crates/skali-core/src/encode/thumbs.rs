use anyhow::{Context, Result};
use std::path::Path;
use tokio::process::Command;

use crate::ffmpeg::FfmpegBins;

const THUMB_FRACTIONS: [f64; 5] = [0.10, 0.30, 0.50, 0.70, 0.90];

/// Extracts ~5 automatic cover thumbnails as WebP (max 1280px wide).
/// Returns relative media paths (e.g. `thumbs/auto_0.webp`).
pub async fn generate_thumbnails(
    bins: &FfmpegBins,
    input: &Path,
    thumbs_dir: &Path,
    duration_sec: f64,
) -> Result<Vec<String>> {
    let mut created = Vec::new();
    let safe_dur = duration_sec.max(1.0);

    for (idx, frac) in THUMB_FRACTIONS.iter().enumerate() {
        let ts = (safe_dur * frac).min((safe_dur - 0.2).max(0.0));
        let filename = format!("auto_{idx}.webp");
        let out_path = thumbs_dir.join(&filename);

        let status = Command::new(&bins.ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                &format!("{ts:.3}"),
                "-i",
            ])
            .arg(input)
            .args([
                "-frames:v",
                "1",
                "-vf",
                "scale='min(1280,iw)':-2",
                "-c:v",
                "libwebp",
                "-quality",
                "82",
            ])
            .arg(&out_path)
            .status()
            .await
            .context("Failed executing ffmpeg for thumbnail")?;

        if status.success() && out_path.exists() {
            created.push(format!("thumbs/{filename}"));
        }
    }

    Ok(created)
}
