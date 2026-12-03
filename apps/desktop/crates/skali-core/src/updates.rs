use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const GITHUB_REPO: &str = "toorop/skali";
pub const GITHUB_RELEASES_API: &str = "https://api.github.com/repos/toorop/skali/releases/latest";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/toorop/skali/releases/latest";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LatestReleaseInfo {
    pub version: String,
    pub tag: String,
    pub html_url: String,
    pub body: String,
    pub web_bundle_url: Option<String>,
    pub web_bundle_name: Option<String>,
    pub checksums_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

/// Fetches the latest published GitHub release for Skali (read-only, no tracking).
pub async fn fetch_latest_release() -> Result<LatestReleaseInfo> {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("Skali/{APP_VERSION}"))
        .build()?;

    let resp = http
        .get(GITHUB_RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("Failed to reach GitHub Releases")?;

    if !resp.status().is_success() {
        let status = resp.status();
        anyhow::bail!("GitHub Releases returned HTTP {status}");
    }

    let gh: GhRelease = resp.json().await.context("Invalid GitHub release JSON")?;
    let version = gh.tag_name.trim_start_matches(['v', 'V']).to_string();

    let web_asset = gh
        .assets
        .iter()
        .find(|a| a.name.starts_with("skali-web-") && a.name.ends_with(".zip"));
    let checksums_asset = gh
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"));

    Ok(LatestReleaseInfo {
        version,
        tag: gh.tag_name,
        html_url: gh.html_url,
        body: gh.body.unwrap_or_default(),
        web_bundle_url: web_asset.map(|a| a.browser_download_url.clone()),
        web_bundle_name: web_asset.map(|a| a.name.clone()),
        checksums_url: checksums_asset.map(|a| a.browser_download_url.clone()),
    })
}

/// Returns `true` if `latest` is strictly newer than `current` (major.minor.patch).
pub fn is_version_newer(latest: &str, current: &str) -> bool {
    let parse = |raw: &str| -> (u64, u64, u64) {
        let clean = raw
            .trim()
            .trim_start_matches(['v', 'V'])
            .split('-')
            .next()
            .unwrap_or("");
        let mut parts = clean.split('.');
        let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        (major, minor, patch)
    };
    parse(latest) > parse(current)
}

/// Redacts any sensitive tokens/keys before displaying or copying diagnostic logs.
pub fn sanitize_diagnostics(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let mut clean = line.to_string();
        for prefix in [
            "Bearer ",
            "bearer ",
            "skl_",
            "cfwau_",
            "eyJ",
            "\"jwt\": \"",
            "token=",
            "api_key=",
            "secret=",
            "PLAYBACK_HMAC_SECRET=",
        ] {
            let mut cursor = 0;
            while let Some(rel_idx) = clean[cursor..].find(prefix) {
                let start = cursor + rel_idx + prefix.len();
                let end = clean[start..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '&' | '"' | '\'' | ',' | ')' | ']' | '}')
                    })
                    .map(|off| start + off)
                    .unwrap_or(clean.len());
                if end > start {
                    clean.replace_range(start..end, "[REDACTED]");
                    cursor = start + "[REDACTED]".len();
                } else {
                    cursor = start;
                }
                if cursor >= clean.len() {
                    break;
                }
            }
        }
        out.push_str(&clean);
        out.push('\n');
    }
    out
}

#[derive(Debug, Clone)]
pub struct DiagnosticReportInput {
    pub app_version: String,
    pub web_version: Option<String>,
    pub ffmpeg_info: String,
    pub hw_encoders: String,
    pub context_summary: String,
    pub recent_logs: String,
}

/// Builds a human-readable, secret-redacted diagnostic report suitable for pasting or GitHub issues.
pub fn format_diagnostic_report(input: &DiagnosticReportInput) -> String {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let clean_logs = sanitize_diagnostics(&input.recent_logs);
    let clean_context = sanitize_diagnostics(&input.context_summary);

    let mut trimmed_logs: Vec<&str> = clean_logs.lines().collect();
    if trimmed_logs.len() > 45 {
        trimmed_logs = trimmed_logs.split_off(trimmed_logs.len() - 45);
    }
    let logs_block = if trimmed_logs.is_empty() {
        "(no logs recorded yet)".to_string()
    } else {
        trimmed_logs.join("\n")
    };

    format!(
        "### Description\n\
         <!-- Describe what happened and what you expected -->\n\n\
         ### Environment (auto-collected, secrets redacted)\n\
         - **Skali app**: `{}`\n\
         - **Skali web instance**: `{}`\n\
         - **OS / Arch**: `{os} / {arch}`\n\
         - **FFmpeg**: `{}`\n\
         - **Hardware encoders**: `{}`\n\
         {}\n\
         ### Recent logs\n\
         ```text\n\
         {}\n\
         ```\n",
        input.app_version,
        input.web_version.as_deref().unwrap_or("n/a"),
        input.ffmpeg_info,
        input.hw_encoders,
        if clean_context.trim().is_empty() {
            String::new()
        } else {
            format!("- **Context**: {}\n", clean_context.trim())
        },
        logs_block
    )
}

/// Builds a pre-filled GitHub new-issue URL (kept under safe URL length limits).
pub fn build_github_bug_report_url(title_hint: &str, report_markdown: &str) -> String {
    let mut body = report_markdown.to_string();
    // Keep URL well below browser/server ~8 KB limit
    if body.len() > 3800 {
        body.truncate(3800);
        body.push_str("\n… (truncated; copy full report from Skali)\n```");
    }
    format!(
        "https://github.com/{GITHUB_REPO}/issues/new?labels=bug&title={}&body={}",
        percent_encode(title_hint),
        percent_encode(&body)
    )
}

pub fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions() {
        assert!(is_version_newer("1.0.1", "1.0.0"));
        assert!(is_version_newer("v1.2.0", "1.1.9"));
        assert!(is_version_newer("2.0.0", "1.9.9"));
        assert!(!is_version_newer("1.0.0", "1.0.0"));
        assert!(!is_version_newer("0.9.5", "1.0.0"));
        assert!(is_version_newer("1.0.0", "0.1.0"));
    }

    #[test]
    fn sanitizes_tokens_and_keys() {
        let raw = "Authorization: Bearer super_secret_cf_token\nkey=skl_abc123456789\nurl=https://a.b/?token=xyz999&x=1\n\"jwt\": \"cfwau_eyJhbGciOiJFZERTQSJ9.secretpayload\"";
        let clean = sanitize_diagnostics(raw);
        assert!(!clean.contains("super_secret_cf_token"));
        assert!(!clean.contains("abc123456789"));
        assert!(!clean.contains("xyz999"));
        assert!(!clean.contains("secretpayload"));
        assert!(clean.contains("[REDACTED]"));
    }
}
