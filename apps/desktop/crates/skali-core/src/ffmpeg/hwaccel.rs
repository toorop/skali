use serde::{Deserialize, Serialize};

use super::FfmpegBins;
use crate::process::std_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HwEncoder {
    Nvenc,
    Vaapi,
    VideoToolbox,
    Qsv,
    Amf,
    Cpu,
}

impl HwEncoder {
    pub fn ffmpeg_h264_name(&self) -> &'static str {
        match self {
            HwEncoder::Nvenc => "h264_nvenc",
            HwEncoder::Vaapi => "h264_vaapi",
            HwEncoder::VideoToolbox => "h264_videotoolbox",
            HwEncoder::Qsv => "h264_qsv",
            HwEncoder::Amf => "h264_amf",
            HwEncoder::Cpu => "libx264",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            HwEncoder::Nvenc => "NVIDIA NVENC",
            HwEncoder::Vaapi => "VA-API",
            HwEncoder::VideoToolbox => "Apple VideoToolbox",
            HwEncoder::Qsv => "Intel QuickSync",
            HwEncoder::Amf => "AMD AMF",
            HwEncoder::Cpu => "CPU (libx264)",
        }
    }
}

/// Probes which H.264 hardware encoders actually work on this machine by running a tiny 1-frame
/// encode to the null muxer, preventing false positives from compiled-in encoders without GPUs.
pub fn detect_hw_encoders(bins: &FfmpegBins) -> Vec<HwEncoder> {
    let candidates: &[HwEncoder] = if cfg!(target_os = "macos") {
        &[HwEncoder::VideoToolbox]
    } else if cfg!(target_os = "windows") {
        &[HwEncoder::Nvenc, HwEncoder::Qsv, HwEncoder::Amf]
    } else {
        &[HwEncoder::Nvenc, HwEncoder::Vaapi, HwEncoder::Qsv]
    };

    let results: Vec<(HwEncoder, bool)> = std::thread::scope(|s| {
        let handles: Vec<_> = candidates
            .iter()
            .map(|&enc| s.spawn(move || (enc, test_encoder_works(bins, enc))))
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });

    let mut available: Vec<HwEncoder> = results
        .into_iter()
        .filter_map(|(enc, ok)| ok.then_some(enc))
        .collect();
    available.push(HwEncoder::Cpu);
    available
}

fn test_encoder_works(bins: &FfmpegBins, enc: HwEncoder) -> bool {
    let mut cmd = std_command(&bins.ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error"]);

    match enc {
        HwEncoder::Vaapi => {
            if !std::path::Path::new("/dev/dri/renderD128").exists() {
                return false;
            }
            cmd.args([
                "-vaapi_device",
                "/dev/dri/renderD128",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.1",
                "-vf",
                "format=nv12,hwupload",
                "-c:v",
                "h264_vaapi",
                "-frames:v",
                "1",
                "-f",
                "null",
                "-",
            ]);
        }
        _ => {
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.1",
                "-c:v",
                enc.ffmpeg_h264_name(),
                "-frames:v",
                "1",
                "-f",
                "null",
                "-",
            ]);
        }
    }

    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}
