use std::fs;
use std::process::Command;
use uuid::Uuid;

use skali_core::config::AppConfig;
use skali_core::encode::{EncodePlan, EncodePreset, encode_video_package};
use skali_core::ffmpeg::{HwEncoder, locate_ffmpeg, locate_system_ffmpeg, probe_media};

#[tokio::test]
async fn encodes_synthetic_video_to_hls_fmp4_thumbs_and_sprite() {
    let cfg = AppConfig::default();
    let Some(bins) = locate_ffmpeg(&cfg).or_else(locate_system_ffmpeg) else {
        eprintln!("Skipping FFmpeg integration test: ffmpeg not installed");
        return;
    };

    let tmp_dir = std::env::temp_dir().join(format!("skali-enc-test-{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp_dir).unwrap();
    let src_mp4 = tmp_dir.join("synthetic.mp4");
    let out_dir = tmp_dir.join("package");

    // Generate a 7-second 1280x720 synthetic test video with audio
    let gen_status = Command::new(&bins.ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=30:duration=7",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=7",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ])
        .arg(&src_mp4)
        .status()
        .unwrap();
    assert!(
        gen_status.success(),
        "Failed generating synthetic test video"
    );

    let probe = probe_media(&bins, &src_mp4).unwrap();
    assert_eq!(probe.width, 1280);
    assert_eq!(probe.height, 720);
    assert!(probe.has_audio);
    assert!(probe.duration_sec >= 6.5);

    let plan = EncodePlan::from_probe(&probe, EncodePreset::Auto4k, HwEncoder::Cpu);
    assert_eq!(plan.renditions.len(), 1);

    let enc = encode_video_package(&bins, &src_mp4, &out_dir, &probe, &plan, true, |_| {})
        .await
        .unwrap();

    assert!(enc.master_playlist.exists());
    let master = fs::read_to_string(&enc.master_playlist).unwrap();
    assert!(master.contains("#EXTM3U"));
    assert!(master.contains("v0/playlist.m3u8"));

    let v0_pl = fs::read_to_string(out_dir.join("hls/v0/playlist.m3u8")).unwrap();
    assert!(v0_pl.contains("EXT-X-MAP:URI=\"init.mp4\""));
    assert!(out_dir.join("hls/v0/init.mp4").exists());
    assert!(out_dir.join("hls/v0/seg_00000.m4s").exists());

    // Lossless faststart MP4 download artifact generated without re-encoding
    assert!(enc.has_download);
    let download_mp4 = out_dir.join("download/video.mp4");
    assert!(download_mp4.exists());
    let dl_probe = probe_media(&bins, &download_mp4).unwrap();
    assert_eq!(dl_probe.width, 1280);
    assert_eq!(dl_probe.height, 720);
    assert!(dl_probe.has_audio);
    assert!(dl_probe.duration_sec >= 6.5);

    assert_eq!(enc.auto_thumbnails.len(), 5);
    assert!(out_dir.join("thumbs/auto_2.webp").exists());

    assert!(enc.has_sprite);
    assert!(out_dir.join("sprite/sprite.webp").exists());
    let vtt = fs::read_to_string(out_dir.join("sprite/sprite.vtt")).unwrap();
    assert!(vtt.contains("WEBVTT"));
    assert!(vtt.contains("sprite.webp#xywh="));

    // When allow_download is false, no download/ directory or MP4 is generated
    let no_dl_dir = tmp_dir.join("package_no_dl");
    let enc_no_dl = encode_video_package(&bins, &src_mp4, &no_dl_dir, &probe, &plan, false, |_| {})
        .await
        .unwrap();
    assert!(enc_no_dl.master_playlist.exists());
    assert!(!enc_no_dl.has_download);
    assert!(!no_dl_dir.join("download").exists());

    let _ = fs::remove_dir_all(&tmp_dir);
}
