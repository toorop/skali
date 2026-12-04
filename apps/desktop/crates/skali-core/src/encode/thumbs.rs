use anyhow::{Context, Result};
use std::fs;
use std::path::Path;

use crate::ffmpeg::FfmpegBins;
use crate::process::tokio_command;

const THUMB_FRACTIONS: [f64; 5] = [0.10, 0.30, 0.50, 0.70, 0.90];
const OG_OVERLAY_PNG: &[u8] = include_bytes!("../../assets/og-overlay.png");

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

        let status = tokio_command(&bins.ffmpeg)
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

/// Pre-generates a 1200x630 OpenGraph JPEG card (`thumbs/og.jpg`) from the cover thumbnail,
/// compositing the cinema scrim, Skali badge, centered amber Play mark, and wrapped video title.
pub async fn generate_og_card(
    bins: &FfmpegBins,
    cover_thumb: &Path,
    title: &str,
    temp_dir: &Path,
    out_og_jpg: &Path,
) -> Result<()> {
    fs::create_dir_all(temp_dir)?;
    if let Some(parent) = out_og_jpg.parent() {
        fs::create_dir_all(parent)?;
    }

    let overlay_path = temp_dir.join("og_overlay.png");
    fs::write(&overlay_path, OG_OVERLAY_PNG)?;

    let wrapped = wrap_og_title(title, 38, 2);
    let title_path = temp_dir.join("og_title.txt");
    fs::write(&title_path, &wrapped)?;

    // Escape colons and backslashes for FFmpeg drawtext `textfile=...` filter argument
    let escaped_title_path = title_path
        .display()
        .to_string()
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'");

    let with_text_filter = format!(
        "[0:v]scale=1200:630:force_original_aspect_ratio=increase,crop=1200:630[bg];\
         [bg][1:v]overlay=0:0,\
         drawtext=textfile='{escaped_title_path}':fontcolor=0xF3F4F6:fontsize=46:\
         x=52:y=h-th-44:line_spacing=10:shadowcolor=0x000000BB:shadowx=0:shadowy=3"
    );

    let status = tokio_command(&bins.ffmpeg)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(cover_thumb)
        .arg("-i")
        .arg(&overlay_path)
        .args([
            "-filter_complex",
            &with_text_filter,
            "-frames:v",
            "1",
            "-q:v",
            "3",
        ])
        .arg(out_og_jpg)
        .status()
        .await
        .context("Failed executing ffmpeg for OG card")?;

    if status.success() && out_og_jpg.exists() {
        return Ok(());
    }

    // Fallback without drawtext (e.g. stripped FFmpeg builds lacking libfreetype/fontconfig)
    let fallback_filter = "[0:v]scale=1200:630:force_original_aspect_ratio=increase,crop=1200:630[bg];[bg][1:v]overlay=0:0";
    let status2 = tokio_command(&bins.ffmpeg)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(cover_thumb)
        .arg("-i")
        .arg(&overlay_path)
        .args([
            "-filter_complex",
            fallback_filter,
            "-frames:v",
            "1",
            "-q:v",
            "3",
        ])
        .arg(out_og_jpg)
        .status()
        .await
        .context("Failed executing ffmpeg fallback for OG card")?;

    if !status2.success() || !out_og_jpg.exists() {
        anyhow::bail!("Could not generate OG card");
    }
    Ok(())
}

fn wrap_og_title(title: &str, max_chars_per_line: usize, max_lines: usize) -> String {
    let cleaned = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return String::new();
    }

    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();

    for word in cleaned.split(' ') {
        let candidate_len = if current.is_empty() {
            word.chars().count()
        } else {
            current.chars().count() + 1 + word.chars().count()
        };

        if candidate_len <= max_chars_per_line || current.is_empty() {
            if !current.is_empty() {
                current.push(' ');
            }
            current.push_str(word);
        } else {
            lines.push(current);
            current = word.to_string();
            if lines.len() >= max_lines {
                break;
            }
        }
    }

    if lines.len() < max_lines && !current.is_empty() {
        lines.push(current);
    }

    // Truncate last line with ellipsis if original text exceeded line budget
    let joined_words = lines.join(" ");
    if joined_words.chars().count() < cleaned.chars().count()
        && let Some(last) = lines.last_mut()
    {
        let mut chars: Vec<char> = last.chars().collect();
        if chars.len() >= max_chars_per_line {
            chars.truncate(max_chars_per_line.saturating_sub(1));
        }
        *last = format!("{}…", chars.into_iter().collect::<String>().trim_end());
    } else if let Some(last) = lines.last_mut()
        && last.chars().count() > max_chars_per_line
    {
        let truncated: String = last
            .chars()
            .take(max_chars_per_line.saturating_sub(1))
            .collect();
        *last = format!("{}…", truncated.trim_end());
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_long_titles_into_two_clean_lines() {
        let short = wrap_og_title("Vacances en Bretagne 2025", 38, 2);
        assert_eq!(short, "Vacances en Bretagne 2025");

        let long = wrap_og_title(
            "Norvège épisode 9 : Libérés Délivrés au bord des fjords sous le soleil de minuit",
            38,
            2,
        );
        let lines: Vec<&str> = long.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[1].ends_with('…'));
    }
}
