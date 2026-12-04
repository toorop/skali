use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

use super::FfmpegBins;
use crate::process::std_command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeChapter {
    pub start_sec: f64,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaProbe {
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub video_codec: String,
    pub pix_fmt: String,
    pub is_hdr: bool,
    pub recorded_at: Option<String>,
    pub title: Option<String>,
    pub chapters: Vec<ProbeChapter>,
}

#[derive(Debug, Deserialize)]
struct FfprobeRaw {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
    #[serde(default)]
    chapters: Vec<FfprobeChapter>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    pix_fmt: Option<String>,
    color_transfer: Option<String>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    #[serde(default)]
    tags: HashMap<String, String>,
    #[serde(default)]
    side_data_list: Vec<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    #[serde(default)]
    tags: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeChapter {
    start_time: Option<String>,
    #[serde(default)]
    tags: HashMap<String, String>,
}

pub fn probe_media(bins: &FfmpegBins, input: &Path) -> Result<MediaProbe> {
    let out = std_command(&bins.ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
        ])
        .arg(input)
        .output()
        .with_context(|| format!("Failed executing ffprobe on {}", input.display()))?;

    if !out.status.success() {
        anyhow::bail!(
            "ffprobe failed on {}: {}",
            input.display(),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    parse_ffprobe_json(&out.stdout)
}

pub fn parse_ffprobe_json(json_bytes: &[u8]) -> Result<MediaProbe> {
    let raw: FfprobeRaw = serde_json::from_slice(json_bytes).context("Invalid ffprobe JSON")?;

    let video_stream = raw
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"))
        .context("No video stream found in file")?;

    let has_audio = raw
        .streams
        .iter()
        .any(|s| s.codec_type.as_deref() == Some("audio"));

    let mut width = video_stream.width.unwrap_or(0);
    let mut height = video_stream.height.unwrap_or(0);

    // Account for phone portrait rotation metadata (90 / 270 degrees)
    let rotation = detect_rotation(video_stream);
    if rotation == 90 || rotation == 270 || rotation == -90 || rotation == -270 {
        std::mem::swap(&mut width, &mut height);
    }

    let fps = parse_frame_rate(
        video_stream
            .avg_frame_rate
            .as_deref()
            .filter(|r| *r != "0/0")
            .or(video_stream.r_frame_rate.as_deref()),
    )
    .unwrap_or(30.0);

    let duration_sec = raw
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|d| d.parse::<f64>().ok())
        .unwrap_or(0.0);

    let pix_fmt = video_stream
        .pix_fmt
        .clone()
        .unwrap_or_else(|| "yuv420p".to_string());

    let color_transfer = video_stream.color_transfer.as_deref().unwrap_or("");
    let is_hdr = matches!(color_transfer, "smpte2084" | "arib-std-b67")
        || pix_fmt.contains("10le")
        || pix_fmt.contains("10be");

    let recorded_at = raw
        .format
        .as_ref()
        .and_then(|f| {
            find_tag_ci(
                &f.tags,
                &["creation_time", "com.apple.quicktime.creationdate", "date"],
            )
        })
        .or_else(|| find_tag_ci(&video_stream.tags, &["creation_time"]))
        .map(|s| normalize_iso_date(&s));

    let title = raw
        .format
        .as_ref()
        .and_then(|f| find_tag_ci(&f.tags, &["title"]))
        .filter(|t| !t.trim().is_empty());

    let chapters = raw
        .chapters
        .iter()
        .filter_map(|ch| {
            let start_sec = ch.start_time.as_deref()?.parse::<f64>().ok()?;
            let title = find_tag_ci(&ch.tags, &["title"])?;
            if title.trim().is_empty() {
                return None;
            }
            Some(ProbeChapter { start_sec, title })
        })
        .collect();

    Ok(MediaProbe {
        duration_sec,
        width,
        height,
        fps,
        has_audio,
        video_codec: video_stream
            .codec_name
            .clone()
            .unwrap_or_else(|| "unknown".to_string()),
        pix_fmt,
        is_hdr,
        recorded_at,
        title,
        chapters,
    })
}

fn detect_rotation(stream: &FfprobeStream) -> i32 {
    if let Some(rot) = stream
        .tags
        .get("rotate")
        .and_then(|r| r.parse::<i32>().ok())
    {
        return rot;
    }
    for sd in &stream.side_data_list {
        if let Some(rot) = sd.get("rotation").and_then(|v| v.as_i64()) {
            return rot as i32;
        }
    }
    0
}

fn parse_frame_rate(raw: Option<&str>) -> Option<f64> {
    let s = raw?;
    if let Some((num, den)) = s.split_once('/') {
        let n: f64 = num.parse().ok()?;
        let d: f64 = den.parse().ok()?;
        if d > 0.0 && n > 0.0 {
            return Some((n / d * 100.0).round() / 100.0);
        }
    }
    s.parse::<f64>().ok().filter(|v| *v > 0.0)
}

fn find_tag_ci(tags: &HashMap<String, String>, keys: &[&str]) -> Option<String> {
    for want in keys {
        for (k, v) in tags {
            if k.eq_ignore_ascii_case(want) && !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn normalize_iso_date(raw: &str) -> String {
    // Keep ISO-8601 prefix (e.g. "2025-07-14T15:30:00Z" or "2025-07-14")
    if raw.len() >= 19 && raw.as_bytes()[4] == b'-' && raw.as_bytes()[7] == b'-' {
        format!("{}Z", raw[..19].replace(' ', "T"))
    } else if raw.len() >= 10 && raw.as_bytes()[4] == b'-' {
        raw[..10].to_string()
    } else {
        raw.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ffprobe_payload_with_rotation_and_chapters() {
        let sample = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "hevc",
                    "width": 1920,
                    "height": 1080,
                    "pix_fmt": "yuv420p10le",
                    "color_transfer": "smpte2084",
                    "avg_frame_rate": "60000/1001",
                    "side_data_list": [{ "rotation": -90 }]
                },
                { "codec_type": "audio", "codec_name": "aac" }
            ],
            "format": {
                "duration": "123.45",
                "tags": {
                    "creation_time": "2025-08-03T18:22:10.000000Z"
                }
            },
            "chapters": [
                { "start_time": "0.000", "tags": { "title": "Intro" } }
            ]
        }"#;

        let probe = parse_ffprobe_json(sample.as_bytes()).unwrap();
        assert_eq!(probe.width, 1080);
        assert_eq!(probe.height, 1920);
        assert!(probe.is_hdr);
        assert!(probe.has_audio);
        assert_eq!(probe.recorded_at.as_deref(), Some("2025-08-03T18:22:10Z"));
        assert_eq!(probe.chapters.len(), 1);
    }
}
