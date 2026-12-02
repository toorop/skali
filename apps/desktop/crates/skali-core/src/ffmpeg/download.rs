use anyhow::{Context, Result};
use futures::StreamExt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use super::locate::{FfmpegBins, FfmpegSource, binary_name, managed_ffmpeg_dir, verify_pair};

#[derive(Debug, Clone)]
pub struct DownloadProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub stage: String,
}

fn official_download_url() -> Result<(&'static str, &'static str)> {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Ok((
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz",
            "tar.xz",
        ))
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        Ok((
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz",
            "tar.xz",
        ))
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Ok((
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            "zip",
        ))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(("https://evermeet.cx/ffmpeg/getrelease/zip", "zip"))
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64"),
        target_os = "macos"
    )))]
    {
        anyhow::bail!("No prebuilt official FFmpeg archive configured for this platform/arch")
    }
}

/// Downloads official FFmpeg + FFprobe builds into Skali's local application data directory.
pub async fn download_managed_ffmpeg<F>(mut on_progress: F) -> Result<FfmpegBins>
where
    F: FnMut(DownloadProgress),
{
    let (url, kind) = official_download_url()?;
    let dest_dir = managed_ffmpeg_dir()?;
    fs::create_dir_all(&dest_dir)?;

    on_progress(DownloadProgress {
        downloaded_bytes: 0,
        total_bytes: None,
        stage: format!("Downloading FFmpeg ({url})"),
    });

    let client = reqwest::Client::builder()
        .user_agent("skali-desktop/0.1")
        .build()?;
    let resp = client
        .get(url)
        .send()
        .await
        .context("Failed starting FFmpeg download")?
        .error_for_status()?;

    let total = resp.content_length();
    let archive_path = dest_dir.join(format!("download.{kind}"));
    let mut file = fs::File::create(&archive_path)?;
    let mut downloaded: u64 = 0;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk?;
        file.write_all(&bytes)?;
        downloaded += bytes.len() as u64;
        on_progress(DownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            stage: "Downloading FFmpeg".to_string(),
        });
    }
    drop(file);

    on_progress(DownloadProgress {
        downloaded_bytes: downloaded,
        total_bytes: total,
        stage: "Extracting FFmpeg & FFprobe".to_string(),
    });

    match kind {
        "tar.xz" => extract_tar_xz(&archive_path, &dest_dir)?,
        "zip" => extract_zip(&archive_path, &dest_dir)?,
        _ => anyhow::bail!("Unsupported archive format: {kind}"),
    }

    let _ = fs::remove_file(&archive_path);

    let ff = dest_dir.join(binary_name("ffmpeg"));
    let fp = dest_dir.join(binary_name("ffprobe"));
    set_executable(&ff)?;
    set_executable(&fp)?;

    verify_pair(&ff, &fp, FfmpegSource::Managed)
}

fn extract_tar_xz(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    let file = fs::File::open(archive_path)?;
    let decompressor = xz2::read::XzDecoder::new(file);
    let mut archive = tar::Archive::new(decompressor);

    let ff_name = binary_name("ffmpeg");
    let fp_name = binary_name("ffprobe");

    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.to_path_buf();
        let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if file_name == ff_name || file_name == fp_name {
            let out_path = dest_dir.join(file_name);
            entry.unpack(&out_path)?;
        }
    }
    Ok(())
}

fn extract_zip(archive_path: &Path, dest_dir: &Path) -> Result<()> {
    let file = fs::File::open(archive_path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let ff_name = binary_name("ffmpeg");
    let fp_name = binary_name("ffprobe");

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let entry_path = PathBuf::from(entry.name());
        let file_name = entry_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if file_name == ff_name || file_name == fp_name {
            let mut out = fs::File::create(dest_dir.join(file_name))?;
            std::io::copy(&mut entry, &mut out)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn set_executable(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    if path.exists() {
        let mut perms = fs::metadata(path)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(path, perms)?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn set_executable(_path: &Path) -> Result<()> {
    Ok(())
}
