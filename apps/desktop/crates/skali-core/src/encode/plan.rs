use serde::{Deserialize, Serialize};

use crate::ffmpeg::{HwEncoder, MediaProbe};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EncodePreset {
    #[default]
    Auto4k,
    Archive4k,
    Max1080p,
    Eco,
}

impl EncodePreset {
    pub fn label_fr(&self) -> &'static str {
        match self {
            EncodePreset::Auto4k => "Auto / 4K",
            EncodePreset::Archive4k => "Archivage / 4K HQ",
            EncodePreset::Max1080p => "1080p max",
            EncodePreset::Eco => "Éco",
        }
    }

    pub fn label_en(&self) -> &'static str {
        match self {
            EncodePreset::Auto4k => "Auto / 4K",
            EncodePreset::Archive4k => "Archive / 4K HQ",
            EncodePreset::Max1080p => "1080p max",
            EncodePreset::Eco => "Eco",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HwAccelPreference {
    #[default]
    Auto,
    CpuOnly,
}

/// Extensible codec enum: V1 uses H.264 for universal compatibility; V2 can add Hevc / Av1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum VideoCodec {
    #[default]
    H264,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rendition {
    pub name: String,
    pub max_short_edge: u32,
    pub width: u32,
    pub height: u32,
    pub crf: u8,
    pub maxrate_kbps: u32,
    pub bufsize_kbps: u32,
    pub audio_bitrate_kbps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncodePlan {
    pub preset: EncodePreset,
    pub codec: VideoCodec,
    pub encoder: HwEncoder,
    pub segment_duration_sec: u32,
    pub gop_size: u32,
    pub has_audio: bool,
    pub renditions: Vec<Rendition>,
}

struct LadderSpec {
    short_edge: u32,
    crf: u8,
    maxrate_kbps: u32,
    audio_kbps: u32,
}

impl EncodePlan {
    /// Builds an adaptive HLS fMP4 ladder without ever upscaling above the source resolution.
    /// Works identically for landscape (16:9) and portrait (9:16) videos by keying on short edge.
    pub fn from_probe(probe: &MediaProbe, preset: EncodePreset, encoder: HwEncoder) -> Self {
        let src_w = probe.width.max(2);
        let src_h = probe.height.max(2);
        let src_short = src_w.min(src_h);

        let ladder: &[LadderSpec] = match preset {
            EncodePreset::Auto4k => &[
                LadderSpec {
                    short_edge: 2160,
                    crf: 21,
                    maxrate_kbps: 22_000,
                    audio_kbps: 192,
                },
                LadderSpec {
                    short_edge: 1440,
                    crf: 21,
                    maxrate_kbps: 14_000,
                    audio_kbps: 160,
                },
                LadderSpec {
                    short_edge: 1080,
                    crf: 21,
                    maxrate_kbps: 8_000,
                    audio_kbps: 160,
                },
                LadderSpec {
                    short_edge: 720,
                    crf: 22,
                    maxrate_kbps: 4_000,
                    audio_kbps: 128,
                },
            ],
            EncodePreset::Archive4k => &[
                LadderSpec {
                    short_edge: 2160,
                    crf: 19,
                    maxrate_kbps: 30_000,
                    audio_kbps: 256,
                },
                LadderSpec {
                    short_edge: 1440,
                    crf: 19,
                    maxrate_kbps: 18_000,
                    audio_kbps: 192,
                },
                LadderSpec {
                    short_edge: 1080,
                    crf: 19,
                    maxrate_kbps: 10_000,
                    audio_kbps: 192,
                },
                LadderSpec {
                    short_edge: 720,
                    crf: 20,
                    maxrate_kbps: 5_000,
                    audio_kbps: 160,
                },
            ],
            EncodePreset::Max1080p => &[
                LadderSpec {
                    short_edge: 1080,
                    crf: 21,
                    maxrate_kbps: 8_000,
                    audio_kbps: 160,
                },
                LadderSpec {
                    short_edge: 720,
                    crf: 22,
                    maxrate_kbps: 4_000,
                    audio_kbps: 128,
                },
            ],
            EncodePreset::Eco => &[
                LadderSpec {
                    short_edge: 1080,
                    crf: 25,
                    maxrate_kbps: 4_500,
                    audio_kbps: 128,
                },
                LadderSpec {
                    short_edge: 480,
                    crf: 26,
                    maxrate_kbps: 1_500,
                    audio_kbps: 96,
                },
            ],
        };

        let mut renditions = Vec::new();
        for spec in ladder {
            // Skip ladder rungs larger than source (allow slight tolerance e.g. 1072 vs 1080)
            if spec.short_edge > src_short + 32 {
                continue;
            }
            let (w, h) = scale_keeping_aspect(src_w, src_h, spec.short_edge);
            renditions.push(Rendition {
                name: format!("{}p", spec.short_edge),
                max_short_edge: spec.short_edge,
                width: w,
                height: h,
                crf: spec.crf,
                maxrate_kbps: spec.maxrate_kbps,
                bufsize_kbps: spec.maxrate_kbps * 2,
                audio_bitrate_kbps: spec.audio_kbps,
            });
        }

        // Source is smaller than the smallest rung -> single rendition at native resolution
        if renditions.is_empty() {
            let (w, h) = (make_even(src_w), make_even(src_h));
            let base_crf = match preset {
                EncodePreset::Eco => 25,
                EncodePreset::Archive4k => 19,
                _ => 22,
            };
            renditions.push(Rendition {
                name: format!("{}p", src_short),
                max_short_edge: src_short,
                width: w,
                height: h,
                crf: base_crf,
                maxrate_kbps: 2_500,
                bufsize_kbps: 5_000,
                audio_bitrate_kbps: 128,
            });
        }

        let fps_rounded = probe.fps.clamp(12.0, 120.0).round() as u32;
        // 2-second keyframe interval -> aligns cleanly with 6-second fMP4 segments
        let gop_size = (fps_rounded * 2).max(24);

        Self {
            preset,
            codec: VideoCodec::H264,
            encoder,
            segment_duration_sec: 6,
            gop_size,
            has_audio: probe.has_audio,
            renditions,
        }
    }
}

/// Cloudflare R2 Standard storage pricing: 10 GB/month free, $0.015/GB-month beyond (decimal GB, $0 egress).
pub const R2_PRICE_PER_GB_MONTH_USD: f64 = 0.015;
const DECIMAL_GB_BYTES: f64 = 1_000_000_000.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StorageEstimate {
    pub hls_bytes: u64,
    pub download_mp4_bytes: u64,
    pub total_bytes: u64,
    pub marginal_monthly_usd: f64,
}

/// Estimates total R2 storage size and marginal monthly R2 Standard cost for a probed video
/// before encoding starts, based on the exact rendition ladder generated by `EncodePlan::from_probe`.
pub fn estimate_encoded_storage(
    probe: &MediaProbe,
    preset: EncodePreset,
    include_download_mp4: bool,
) -> StorageEstimate {
    let duration_sec = probe.duration_sec.max(0.0);
    if duration_sec <= 0.0 {
        return StorageEstimate {
            hls_bytes: 0,
            download_mp4_bytes: 0,
            total_bytes: 0,
            marginal_monthly_usd: 0.0,
        };
    }

    let plan = EncodePlan::from_probe(probe, preset, HwEncoder::Cpu);
    // Average CRF VBR bitrate as a fraction of the ladder's maxrate ceiling
    let avg_video_factor = match preset {
        EncodePreset::Archive4k => 0.72,
        EncodePreset::Eco => 0.58,
        EncodePreset::Auto4k | EncodePreset::Max1080p => 0.65,
    };

    let mut hls_bytes_f64 = 0.0;
    let mut top_rendition_bytes_f64 = 0.0;

    for r in &plan.renditions {
        let video_kbps = (r.maxrate_kbps as f64) * avg_video_factor;
        let audio_kbps = if plan.has_audio {
            r.audio_bitrate_kbps as f64
        } else {
            0.0
        };
        let rendition_bytes = ((video_kbps + audio_kbps) * 1000.0 / 8.0) * duration_sec;
        hls_bytes_f64 += rendition_bytes;
        if rendition_bytes > top_rendition_bytes_f64 {
            top_rendition_bytes_f64 = rendition_bytes;
        }
    }

    // Small overhead for fMP4 muxing, playlists, auto thumbnails & preview sprite sheet (~2%)
    let hls_bytes = (hls_bytes_f64 * 1.02).round().max(0.0) as u64;
    let download_mp4_bytes = if include_download_mp4 {
        top_rendition_bytes_f64.round().max(0.0) as u64
    } else {
        0
    };
    let total_bytes = hls_bytes.saturating_add(download_mp4_bytes);
    let marginal_monthly_usd = (total_bytes as f64 / DECIMAL_GB_BYTES) * R2_PRICE_PER_GB_MONTH_USD;

    StorageEstimate {
        hls_bytes,
        download_mp4_bytes,
        total_bytes,
        marginal_monthly_usd,
    }
}

fn make_even(v: u32) -> u32 {
    let even = v & !1;
    even.max(2)
}

fn scale_keeping_aspect(src_w: u32, src_h: u32, target_short: u32) -> (u32, u32) {
    let src_short = src_w.min(src_h);
    if target_short >= src_short {
        return (make_even(src_w), make_even(src_h));
    }
    let ratio = target_short as f64 / src_short as f64;
    let new_w = make_even((src_w as f64 * ratio).round() as u32);
    let new_h = make_even((src_h as f64 * ratio).round() as u32);
    (new_w, new_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_probe(width: u32, height: u32) -> MediaProbe {
        MediaProbe {
            duration_sec: 60.0,
            width,
            height,
            fps: 30.0,
            has_audio: true,
            video_codec: "h264".into(),
            pix_fmt: "yuv420p".into(),
            is_hdr: false,
            recorded_at: None,
            title: None,
            chapters: vec![],
        }
    }

    #[test]
    fn four_k_auto_produces_four_rungs_without_upscaling() {
        let plan = EncodePlan::from_probe(
            &fake_probe(3840, 2160),
            EncodePreset::Auto4k,
            HwEncoder::Cpu,
        );
        assert_eq!(plan.renditions.len(), 4);
        assert_eq!(
            (plan.renditions[0].width, plan.renditions[0].height),
            (3840, 2160)
        );
        assert_eq!(
            (plan.renditions[1].width, plan.renditions[1].height),
            (2560, 1440)
        );
        assert_eq!(
            (plan.renditions[2].width, plan.renditions[2].height),
            (1920, 1080)
        );
        assert_eq!(
            (plan.renditions[3].width, plan.renditions[3].height),
            (1280, 720)
        );
    }

    #[test]
    fn two_k_auto_produces_three_rungs_without_upscaling() {
        let plan = EncodePlan::from_probe(
            &fake_probe(2560, 1440),
            EncodePreset::Auto4k,
            HwEncoder::Cpu,
        );
        assert_eq!(plan.renditions.len(), 3);
        assert_eq!(
            (plan.renditions[0].width, plan.renditions[0].height),
            (2560, 1440)
        );
        assert_eq!(
            (plan.renditions[1].width, plan.renditions[1].height),
            (1920, 1080)
        );
        assert_eq!(
            (plan.renditions[2].width, plan.renditions[2].height),
            (1280, 720)
        );
    }

    #[test]
    fn archive_4k_uses_higher_quality_targets() {
        let plan = EncodePlan::from_probe(
            &fake_probe(3840, 2160),
            EncodePreset::Archive4k,
            HwEncoder::Nvenc,
        );
        assert_eq!(plan.renditions.len(), 4);
        assert_eq!(plan.renditions[0].crf, 19);
        assert_eq!(plan.renditions[0].maxrate_kbps, 30_000);
        assert_eq!(plan.renditions[1].height, 1440);
        assert_eq!(plan.renditions[1].crf, 19);
    }

    #[test]
    fn hd_source_never_upscales_to_4k() {
        let plan = EncodePlan::from_probe(
            &fake_probe(1920, 1080),
            EncodePreset::Auto4k,
            HwEncoder::Cpu,
        );
        assert_eq!(plan.renditions.len(), 2);
        assert_eq!(plan.renditions[0].height, 1080);
        assert_eq!(plan.renditions[1].height, 720);
    }

    #[test]
    fn small_source_keeps_native_resolution() {
        let plan =
            EncodePlan::from_probe(&fake_probe(640, 360), EncodePreset::Auto4k, HwEncoder::Cpu);
        assert_eq!(plan.renditions.len(), 1);
        assert_eq!(
            (plan.renditions[0].width, plan.renditions[0].height),
            (640, 360)
        );
    }

    #[test]
    fn portrait_video_preserves_aspect_ratio() {
        let plan = EncodePlan::from_probe(
            &fake_probe(1080, 1920),
            EncodePreset::Max1080p,
            HwEncoder::Cpu,
        );
        assert_eq!(plan.renditions.len(), 2);
        assert_eq!(
            (plan.renditions[0].width, plan.renditions[0].height),
            (1080, 1920)
        );
        assert_eq!(
            (plan.renditions[1].width, plan.renditions[1].height),
            (720, 1280)
        );
    }

    #[test]
    fn storage_estimate_reflects_preset_and_optional_mp4() {
        let probe = fake_probe(3840, 2160);
        let hls_only = estimate_encoded_storage(&probe, EncodePreset::Auto4k, false);
        let with_mp4 = estimate_encoded_storage(&probe, EncodePreset::Auto4k, true);
        let eco = estimate_encoded_storage(&probe, EncodePreset::Eco, false);

        assert!(hls_only.total_bytes > 0);
        assert_eq!(hls_only.download_mp4_bytes, 0);
        assert!(with_mp4.download_mp4_bytes > 0);
        assert_eq!(
            with_mp4.total_bytes,
            with_mp4.hls_bytes + with_mp4.download_mp4_bytes
        );
        assert!(with_mp4.total_bytes > hls_only.total_bytes);
        assert!(hls_only.total_bytes > eco.total_bytes);
        assert!(with_mp4.marginal_monthly_usd > hls_only.marginal_monthly_usd);
    }
}
