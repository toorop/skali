use anyhow::{Context, Result, anyhow, bail};
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zip::ZipArchive;

use crate::config::{CloudflareDeploymentMeta, InstanceConfig, Language};
use crate::updates::{APP_VERSION, fetch_latest_release};

const CF_API_BASE: &str = "https://api.cloudflare.com/client/v4";
const DEFAULT_COMPAT_DATE: &str = "2026-11-01";

/// Pre-filled Cloudflare dashboard link requesting the exact minimum permissions
/// required for 1-click deploy, recovery/adoption, updates, rollback, and teardown.
pub const CF_API_TOKEN_CREATE_URL: &str = "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_routes%22%2C%22type%22%3A%22edit%22%7D%5D&accountId=*&zoneId=all&name=Skali";

const DEFAULT_RUN_WORKER_FIRST: &[&str] = &[
    "/",
    "/collections",
    "/c/*",
    "/og-site.jpg",
    "/og-collection/*",
    "/manifest.webmanifest",
    "/api/*",
    "/media/*",
    "/v/*",
    "/embed/*",
    "/s/*",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CfRegion {
    #[default]
    Weur,
    Eeur,
    Enam,
    Wnam,
    Apac,
    Auto,
}

impl CfRegion {
    pub const ALL: &'static [CfRegion] = &[
        CfRegion::Weur,
        CfRegion::Eeur,
        CfRegion::Enam,
        CfRegion::Wnam,
        CfRegion::Apac,
        CfRegion::Auto,
    ];

    pub fn code(self) -> &'static str {
        match self {
            CfRegion::Weur => "weur",
            CfRegion::Eeur => "eeur",
            CfRegion::Enam => "enam",
            CfRegion::Wnam => "wnam",
            CfRegion::Apac => "apac",
            CfRegion::Auto => "auto",
        }
    }

    pub fn from_code(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "weur" => CfRegion::Weur,
            "eeur" => CfRegion::Eeur,
            "enam" => CfRegion::Enam,
            "wnam" => CfRegion::Wnam,
            "apac" => CfRegion::Apac,
            "auto" => CfRegion::Auto,
            _ => detect_default_region(),
        }
    }

    pub fn label_fr(self) -> &'static str {
        match self {
            CfRegion::Weur => "Europe de l'Ouest (WEUR)",
            CfRegion::Eeur => "Europe de l'Est (EEUR)",
            CfRegion::Enam => "Amérique du Nord — Est (ENAM)",
            CfRegion::Wnam => "Amérique du Nord — Ouest (WNAM)",
            CfRegion::Apac => "Asie-Pacifique (APAC)",
            CfRegion::Auto => "Automatique (Cloudflare)",
        }
    }

    pub fn label_en(self) -> &'static str {
        match self {
            CfRegion::Weur => "Western Europe (WEUR)",
            CfRegion::Eeur => "Eastern Europe (EEUR)",
            CfRegion::Enam => "Eastern North America (ENAM)",
            CfRegion::Wnam => "Western North America (WNAM)",
            CfRegion::Apac => "Asia-Pacific (APAC)",
            CfRegion::Auto => "Automatic (Cloudflare)",
        }
    }

    pub fn location_hint(self) -> Option<&'static str> {
        match self {
            CfRegion::Auto => None,
            other => Some(other.code()),
        }
    }
}

/// Non-invasive local region guess based solely on OS timezone link or locale env vars.
/// Makes zero network calls and can always be overridden freely by the user.
pub fn detect_default_region() -> CfRegion {
    if let Ok(tz) = std::env::var("TZ")
        && let Some(r) = region_from_tz_hint(&tz)
    {
        return r;
    }
    #[cfg(unix)]
    if let Ok(link) = std::fs::read_link("/etc/localtime") {
        let s = link.to_string_lossy();
        if let Some(r) = region_from_tz_hint(&s) {
            return r;
        }
    }
    for var in ["LC_ALL", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            let lower = val.to_ascii_lowercase();
            if lower.contains("_us") || lower.contains("_ca") || lower.contains("_mx") {
                return CfRegion::Enam;
            }
            if lower.contains("_jp")
                || lower.contains("_kr")
                || lower.contains("_cn")
                || lower.contains("_au")
                || lower.contains("_nz")
                || lower.contains("_sg")
                || lower.contains("_in")
            {
                return CfRegion::Apac;
            }
            if lower.contains("_fr")
                || lower.contains("_de")
                || lower.contains("_es")
                || lower.contains("_it")
                || lower.contains("_gb")
                || lower.contains("_nl")
                || lower.contains("_be")
                || lower.contains("_ch")
                || lower.contains("_pt")
            {
                return CfRegion::Weur;
            }
            if lower.contains("_pl")
                || lower.contains("_ro")
                || lower.contains("_ua")
                || lower.contains("_bg")
                || lower.contains("_fi")
                || lower.contains("_gr")
            {
                return CfRegion::Eeur;
            }
        }
    }
    CfRegion::Weur
}

fn region_from_tz_hint(tz: &str) -> Option<CfRegion> {
    let lower = tz.to_ascii_lowercase();
    if lower.contains("america/los_angeles")
        || lower.contains("america/vancouver")
        || lower.contains("america/phoenix")
        || lower.contains("america/denver")
        || lower.contains("america/anchorage")
        || lower.contains("pacific/honolulu")
    {
        return Some(CfRegion::Wnam);
    }
    if lower.contains("america/") {
        return Some(CfRegion::Enam);
    }
    if lower.contains("asia/") || lower.contains("australia/") || lower.contains("pacific/") {
        return Some(CfRegion::Apac);
    }
    if lower.contains("europe/bucharest")
        || lower.contains("europe/sofia")
        || lower.contains("europe/athens")
        || lower.contains("europe/helsinki")
        || lower.contains("europe/kyiv")
        || lower.contains("europe/warsaw")
        || lower.contains("europe/istanbul")
        || lower.contains("europe/tallinn")
        || lower.contains("europe/riga")
        || lower.contains("europe/vilnius")
    {
        return Some(CfRegion::Eeur);
    }
    if lower.contains("europe/") || lower.contains("africa/") || lower.contains("atlantic/") {
        return Some(CfRegion::Weur);
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfAccount {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfZone {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CfWorkerDomain {
    pub hostname: String,
    pub service: String,
    #[serde(default)]
    pub zone_id: Option<String>,
}

/// Skali Worker instance discovered directly from Cloudflare REST APIs
/// (covers both 1-click deployed and manual Wrangler deployments).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredSkaliInstance {
    pub account_id: String,
    pub account_name: String,
    pub script_name: String,
    pub base_url: String,
    pub site_name: String,
    pub admin_email: String,
    pub email_from: Option<String>,
    pub d1_database_id: String,
    pub d1_database_name: String,
    pub r2_bucket_name: String,
    pub custom_domain: Option<String>,
    pub enable_email_binding: bool,
    pub deployed_web_version: Option<String>,
    pub current_cf_version_id: Option<String>,
    pub previous_cf_version_id: Option<String>,
    pub verified_health: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSkaliBindings {
    pub d1_database_id: String,
    pub r2_bucket_name: String,
    pub enable_email_binding: bool,
    pub app_url: Option<String>,
    pub site_name: Option<String>,
    pub admin_email: Option<String>,
    pub email_from: Option<String>,
}

#[derive(Debug, Clone)]
pub enum BundleSource {
    LatestGitHubRelease,
    LocalZip(PathBuf),
}

#[derive(Debug, Clone)]
pub struct DeployNewParams {
    pub api_token: String,
    pub account_id: String,
    pub instance_name: String,
    pub site_name: String,
    pub admin_email: String,
    pub default_locale: Language,
    pub region: CfRegion,
    pub script_name: String,
    pub d1_database_name: String,
    pub r2_bucket_name: String,
    /// Optional custom domain (`video.example.com`) + its Cloudflare Zone ID.
    /// If `None`, deploys to the account's free `*.workers.dev` subdomain.
    pub custom_domain: Option<(String, String)>,
    pub enable_email_binding: bool,
}

#[derive(Debug, Clone)]
pub struct DeployResult {
    pub instance: InstanceConfig,
    pub web_version: String,
    pub applied_migrations: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum DeployEvent {
    Step {
        step: usize,
        total: usize,
        message: String,
    },
    Log(String),
}

#[derive(Debug, Clone)]
pub struct WebBundle {
    pub version: String,
    pub compatibility_date: String,
    pub compatibility_flags: Vec<String>,
    pub run_worker_first: Vec<String>,
    pub worker_js: Vec<u8>,
    /// Map of web asset path (starting with `/`, e.g. `/index.html`) -> raw bytes
    pub assets: BTreeMap<String, Vec<u8>>,
    /// Sorted list of `(filename, sql)` migrations
    pub migrations: Vec<(String, String)>,
}

#[derive(Debug, Deserialize)]
struct BundleManifest {
    version: String,
    #[serde(default)]
    compatibility_date: Option<String>,
    #[serde(default)]
    compatibility_flags: Option<Vec<String>>,
    #[serde(default)]
    run_worker_first: Option<Vec<String>>,
}

fn de_vec_or_null<'de, D, T>(deserializer: D) -> std::result::Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Option::<Vec<T>>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Debug, Deserialize)]
struct CfEnvelope<T> {
    success: bool,
    #[serde(default, deserialize_with = "de_vec_or_null")]
    errors: Vec<CfApiError>,
    result: Option<T>,
}

#[derive(Debug, Deserialize)]
struct CfApiError {
    code: i64,
    message: String,
}

#[derive(Debug, Clone)]
pub struct CloudflareApi {
    token: String,
    http: reqwest::Client,
}

impl CloudflareApi {
    pub fn new(token: impl Into<String>) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(format!("Skali/{APP_VERSION}"))
            .timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            token: token.into().trim().to_string(),
            http,
        })
    }

    async fn parse_cf<T: for<'de> Deserialize<'de>>(
        resp: reqwest::Response,
        op: &str,
    ) -> Result<T> {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let parsed: Result<CfEnvelope<T>, _> = serde_json::from_str(&text);
        match parsed {
            Ok(env) if env.success => env
                .result
                .ok_or_else(|| anyhow!("{op}: Cloudflare returned empty result")),
            Ok(env) => {
                let msg = env
                    .errors
                    .iter()
                    .map(|e| format!("[{}] {}", e.code, e.message))
                    .collect::<Vec<_>>()
                    .join("; ");
                bail!("{op} failed (HTTP {status}): {msg}");
            }
            Err(parse_err) => {
                let redacted = crate::updates::sanitize_diagnostics(&text);
                let snippet: String = redacted.chars().take(300).collect();
                bail!("{op} failed (HTTP {status}, parse: {parse_err}): {snippet}");
            }
        }
    }

    async fn parse_cf_empty(resp: reqwest::Response, op: &str) -> Result<()> {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status.is_success() && text.trim().is_empty() {
            return Ok(());
        }
        let parsed: Result<CfEnvelope<Value>, _> = serde_json::from_str(&text);
        match parsed {
            Ok(env) if env.success => Ok(()),
            Ok(env) => {
                let msg = env
                    .errors
                    .iter()
                    .map(|e| format!("[{}] {}", e.code, e.message))
                    .collect::<Vec<_>>()
                    .join("; ");
                bail!("{op} failed (HTTP {status}): {msg}");
            }
            Err(parse_err) => {
                let redacted = crate::updates::sanitize_diagnostics(&text);
                let snippet: String = redacted.chars().take(300).collect();
                bail!("{op} failed (HTTP {status}, parse: {parse_err}): {snippet}");
            }
        }
    }

    pub async fn list_accounts(&self) -> Result<Vec<CfAccount>> {
        let resp = self
            .http
            .get(format!("{CF_API_BASE}/accounts?per_page=50"))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not reach Cloudflare API")?;
        Self::parse_cf(resp, "List Cloudflare accounts").await
    }

    pub async fn list_zones(&self, account_id: &str) -> Result<Vec<CfZone>> {
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/zones?account.id={account_id}&status=active&per_page=50"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not list Cloudflare domains")?;
        // Zones permission is optional if user only deploys on *.workers.dev
        if resp.status().as_u16() == 403 {
            return Ok(Vec::new());
        }
        Self::parse_cf(resp, "List Cloudflare zones").await
    }

    pub async fn list_worker_scripts(&self, account_id: &str) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct ScriptItem {
            id: String,
        }
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not list Cloudflare Workers")?;
        let items: Vec<ScriptItem> = Self::parse_cf(resp, "List Cloudflare Workers").await?;
        Ok(items.into_iter().map(|s| s.id).collect())
    }

    pub async fn get_worker_settings(&self, account_id: &str, script_name: &str) -> Result<Value> {
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}/settings"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .with_context(|| format!("Could not read settings for Worker '{script_name}'"))?;
        Self::parse_cf(resp, "Get Worker settings").await
    }

    pub async fn list_worker_domains(&self, account_id: &str) -> Result<Vec<CfWorkerDomain>> {
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/domains"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not list Cloudflare Worker custom domains")?;
        if resp.status().as_u16() == 403 {
            return Ok(Vec::new());
        }
        Self::parse_cf(resp, "List Worker custom domains").await
    }

    pub async fn list_d1_databases(&self, account_id: &str) -> Result<HashMap<String, String>> {
        #[derive(Deserialize)]
        struct D1Item {
            uuid: String,
            name: String,
        }
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/d1/database?per_page=100"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not list Cloudflare D1 databases")?;
        let items: Vec<D1Item> = Self::parse_cf(resp, "List D1 databases").await?;
        Ok(items.into_iter().map(|d| (d.uuid, d.name)).collect())
    }

    /// Reads site_name and admin email directly from an existing Skali D1 database
    /// (used as fallback during instance recovery when Worker plain-text vars are minimal).
    pub async fn read_d1_site_metadata(
        &self,
        account_id: &str,
        db_id: &str,
    ) -> Result<(Option<String>, Option<String>)> {
        let mut site_name = None;
        let mut admin_email = None;

        if let Ok(rows) = self
            .query_d1(
                account_id,
                db_id,
                "SELECT value FROM site_settings WHERE key = 'site_name' LIMIT 1",
                vec![],
            )
            .await
            && let Some(val) = rows
                .first()
                .and_then(|r| r.get("value"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            site_name = Some(val.to_string());
        }

        if let Ok(rows) = self
            .query_d1(
                account_id,
                db_id,
                "SELECT email FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1",
                vec![],
            )
            .await
            && let Some(val) = rows
                .first()
                .and_then(|r| r.get("email"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            admin_email = Some(val.to_string());
        }

        Ok((site_name, admin_email))
    }

    /// Creates a new revocable API key in an existing Skali D1 database for this computer,
    /// without modifying existing `site_settings` or admin records.
    pub async fn create_device_api_key(
        &self,
        account_id: &str,
        db_id: &str,
        fallback_admin_email: &str,
        key_label: &str,
    ) -> Result<String> {
        let now = unix_now_sec();
        let existing = self
            .query_d1(
                account_id,
                db_id,
                "SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1",
                vec![],
            )
            .await?;

        let user_id = if let Some(id) = existing
            .first()
            .and_then(|r| r.get("id"))
            .and_then(|v| v.as_str())
        {
            id.to_string()
        } else {
            // Fresh or unbootstrapped DB: fall back to creating the admin user cleanly
            let email = fallback_admin_email.trim().to_ascii_lowercase();
            let effective_email = if email.is_empty() {
                "admin@example.com".to_string()
            } else {
                email
            };
            let new_uid = random_short_id(21);
            let display_name = effective_email
                .split('@')
                .next()
                .unwrap_or("Admin")
                .to_string();
            self.query_d1(
                account_id,
                db_id,
                "INSERT INTO users (id, email, display_name, role, locale, invited_by, created_at) \
                 VALUES (?, ?, ?, 'admin', 'fr', NULL, ?)",
                vec![
                    json!(&new_uid),
                    json!(&effective_email),
                    json!(&display_name),
                    json!(now),
                ],
            )
            .await?;
            new_uid
        };

        let raw_key = format!("skl_{}", random_hex(48));
        let key_prefix = raw_key[..12].to_string();
        let key_hash = sha256_hex(raw_key.as_bytes());
        let key_id = random_short_id(21);

        self.query_d1(
            account_id,
            db_id,
            "INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            vec![
                json!(key_id),
                json!(user_id),
                json!(key_label),
                json!(key_prefix),
                json!(key_hash),
                json!("[\"upload\",\"videos:write\"]"),
                json!(now),
            ],
        )
        .await?;

        Ok(raw_key)
    }

    pub async fn get_workers_subdomain(&self, account_id: &str) -> Result<Option<String>> {
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/subdomain"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not query workers.dev subdomain")?;
        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        #[derive(Deserialize)]
        struct SubRes {
            subdomain: String,
        }
        let res: SubRes = Self::parse_cf(resp, "Get workers.dev subdomain").await?;
        Ok(Some(res.subdomain))
    }

    pub async fn ensure_d1_database(
        &self,
        account_id: &str,
        name: &str,
        region: CfRegion,
    ) -> Result<String> {
        #[derive(Deserialize)]
        struct D1Item {
            uuid: String,
            name: String,
        }
        let list_resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/d1/database?name={}",
                crate::updates::percent_encode(name)
            ))
            .bearer_auth(&self.token)
            .send()
            .await?;
        let existing: Vec<D1Item> = Self::parse_cf(list_resp, "List D1 databases").await?;
        if let Some(found) = existing.into_iter().find(|d| d.name == name) {
            return Ok(found.uuid);
        }

        let mut body = json!({ "name": name });
        if let Some(hint) = region.location_hint() {
            body["primary_location_hint"] = json!(hint);
        }
        let create_resp = self
            .http
            .post(format!("{CF_API_BASE}/accounts/{account_id}/d1/database"))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await?;
        let created: D1Item = Self::parse_cf(create_resp, "Create D1 database").await?;
        Ok(created.uuid)
    }

    pub async fn query_d1(
        &self,
        account_id: &str,
        db_id: &str,
        sql: &str,
        params: Vec<Value>,
    ) -> Result<Vec<Value>> {
        #[derive(Deserialize)]
        struct D1QueryResult {
            #[serde(default, deserialize_with = "de_vec_or_null")]
            results: Vec<Value>,
        }
        let body = if params.is_empty() {
            json!({ "sql": sql })
        } else {
            json!({ "sql": sql, "params": params })
        };
        let resp = self
            .http
            .post(format!(
                "{CF_API_BASE}/accounts/{account_id}/d1/database/{db_id}/query"
            ))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await?;
        let sets: Vec<D1QueryResult> = Self::parse_cf(resp, "Execute D1 SQL").await?;
        Ok(sets
            .into_iter()
            .next()
            .map(|s| s.results)
            .unwrap_or_default())
    }

    pub async fn apply_migrations(
        &self,
        account_id: &str,
        db_id: &str,
        migrations: &[(String, String)],
    ) -> Result<Vec<String>> {
        self.query_d1(
            account_id,
            db_id,
            "CREATE TABLE IF NOT EXISTS d1_migrations (\
                id INTEGER PRIMARY KEY AUTOINCREMENT, \
                name TEXT UNIQUE, \
                applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\
            )",
            vec![],
        )
        .await?;

        let rows = self
            .query_d1(account_id, db_id, "SELECT name FROM d1_migrations", vec![])
            .await?;
        let applied_set: HashSet<String> = rows
            .into_iter()
            .filter_map(|r| r.get("name").and_then(|v| v.as_str()).map(String::from))
            .collect();

        let mut newly_applied = Vec::new();
        for (name, sql) in migrations {
            if applied_set.contains(name) {
                continue;
            }
            for stmt in split_sql_statements(sql) {
                self.query_d1(account_id, db_id, &stmt, vec![])
                    .await
                    .with_context(|| format!("Migration {name} failed on statement: {stmt}"))?;
            }
            self.query_d1(
                account_id,
                db_id,
                "INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)",
                vec![json!(name)],
            )
            .await?;
            newly_applied.push(name.clone());
        }
        Ok(newly_applied)
    }

    /// Ensures the admin user exists in D1 and inserts a fresh revocable API key for this app.
    pub async fn bootstrap_admin_and_api_key(
        &self,
        account_id: &str,
        db_id: &str,
        admin_email: &str,
        locale: Language,
        site_name: &str,
    ) -> Result<String> {
        let email = admin_email.trim().to_ascii_lowercase();
        let now = unix_now_sec();
        let locale_str = match locale {
            Language::Fr => "fr",
            Language::En => "en",
        };

        // Ensure default site_name & default_locale are stored
        self.query_d1(
            account_id,
            db_id,
            "INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)",
            vec![json!("site_name"), json!(site_name.trim()), json!(now)],
        )
        .await?;
        self.query_d1(
            account_id,
            db_id,
            "INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)",
            vec![json!("default_locale"), json!(locale_str), json!(now)],
        )
        .await?;

        // Look up existing admin user (by email or existing admin role)
        let existing = self
            .query_d1(
                account_id,
                db_id,
                "SELECT id FROM users WHERE email = ? OR role = 'admin' LIMIT 1",
                vec![json!(&email)],
            )
            .await?;

        let user_id = if let Some(id) = existing
            .first()
            .and_then(|r| r.get("id"))
            .and_then(|v| v.as_str())
        {
            id.to_string()
        } else {
            let new_uid = random_short_id(21);
            let display_name = email.split('@').next().unwrap_or("Admin").to_string();
            self.query_d1(
                account_id,
                db_id,
                "INSERT INTO users (id, email, display_name, role, locale, invited_by, created_at) \
                 VALUES (?, ?, ?, 'admin', ?, NULL, ?)",
                vec![
                    json!(&new_uid),
                    json!(&email),
                    json!(&display_name),
                    json!(locale_str),
                    json!(now),
                ],
            )
            .await?;
            new_uid
        };

        // Generate a fresh revocable API key matching apps/web/src/worker/services/auth.ts
        let raw_key = format!("skl_{}", random_hex(48));
        let key_prefix = raw_key[..12].to_string();
        let key_hash = sha256_hex(raw_key.as_bytes());
        let key_id = random_short_id(21);

        self.query_d1(
            account_id,
            db_id,
            "INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            vec![
                json!(key_id),
                json!(user_id),
                json!("Skali App"),
                json!(key_prefix),
                json!(key_hash),
                json!("[\"upload\",\"videos:write\"]"),
                json!(now),
            ],
        )
        .await?;

        Ok(raw_key)
    }

    /// Checks whether Cloudflare R2 has already been activated on this account.
    pub async fn check_r2_enabled(&self, account_id: &str) -> Result<bool> {
        let resp = self
            .http
            .get(format!("{CF_API_BASE}/accounts/{account_id}/r2/buckets"))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Could not check R2 status")?;
        if resp.status().is_success() {
            return Ok(true);
        }
        let text = resp.text().await.unwrap_or_default();
        if text.contains("10042") || text.to_ascii_lowercase().contains("enable r2") {
            return Ok(false);
        }
        // If another non-10042 error occurred (e.g. token missing R2 permission), report it clearly
        bail!("Could not verify R2 access: {text}");
    }

    pub async fn ensure_r2_bucket(
        &self,
        account_id: &str,
        bucket_name: &str,
        region: CfRegion,
    ) -> Result<()> {
        let head_resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/r2/buckets/{bucket_name}"
            ))
            .bearer_auth(&self.token)
            .send()
            .await?;
        if head_resp.status().is_success() {
            return Ok(());
        }

        let mut body = json!({ "name": bucket_name });
        if let Some(hint) = region.location_hint() {
            body["locationHint"] = json!(hint);
        }
        let resp = self
            .http
            .post(format!("{CF_API_BASE}/accounts/{account_id}/r2/buckets"))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await?;
        if resp.status().is_success() {
            return Ok(());
        }
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if text.contains("10042") || text.to_ascii_lowercase().contains("enable r2") {
            bail!(
                "Cloudflare R2 is not activated on this account yet. Open https://dash.cloudflare.com/{account_id}/r2/overview, activate R2 (10 GB/month free), then retry."
            );
        }
        if text.contains("10004") || text.to_ascii_lowercase().contains("already exists") {
            return Ok(());
        }
        bail!("Create R2 bucket failed (HTTP {status}): {text}");
    }

    /// Uploads static assets via Cloudflare's Workers Static Assets Direct Upload API.
    pub async fn upload_static_assets(
        &self,
        account_id: &str,
        script_name: &str,
        assets: &BTreeMap<String, Vec<u8>>,
    ) -> Result<String> {
        let mut manifest_obj = serde_json::Map::new();
        let mut by_hash: HashMap<String, (String, String)> = HashMap::new();

        for (web_path, bytes) in assets {
            let b64 = base64_encode(bytes);
            let ext = Path::new(web_path)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("");
            let hash = cf_asset_hash(&b64, ext);
            manifest_obj.insert(
                web_path.clone(),
                json!({ "hash": hash, "size": bytes.len() }),
            );
            by_hash.insert(hash, (b64, content_type_for_path(web_path).to_string()));
        }

        #[derive(Deserialize)]
        struct UploadSessionRes {
            jwt: String,
            #[serde(default, deserialize_with = "de_vec_or_null")]
            buckets: Vec<Vec<String>>,
        }

        let session_resp = self
            .http
            .post(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}/assets-upload-session"
            ))
            .bearer_auth(&self.token)
            .json(&json!({ "manifest": manifest_obj }))
            .send()
            .await
            .context("Failed to start Cloudflare assets upload session")?;

        let session: UploadSessionRes =
            Self::parse_cf(session_resp, "Start assets upload session").await?;

        if session.buckets.is_empty() {
            return Ok(session.jwt);
        }

        let mut completion_jwt = session.jwt.clone();
        for bucket in session.buckets {
            let mut mp = MultipartBuilder::new();
            for hash in bucket {
                if let Some((b64, ctype)) = by_hash.get(&hash) {
                    mp.add_part(&hash, Some(&hash), ctype, b64.as_bytes());
                }
            }
            let (content_type, body) = mp.finish();

            let up_resp = self
                .http
                .post(format!(
                    "{CF_API_BASE}/accounts/{account_id}/workers/assets/upload?base64=true"
                ))
                .bearer_auth(&session.jwt)
                .header("Content-Type", content_type)
                .body(body)
                .send()
                .await
                .context("Failed uploading static assets bucket")?;

            let up_status = up_resp.status();
            let up_text = up_resp.text().await.unwrap_or_default();
            let up_val: Value = serde_json::from_str(&up_text).map_err(|e| {
                let redacted = crate::updates::sanitize_diagnostics(&up_text);
                let snippet: String = redacted.chars().take(300).collect();
                anyhow!("Upload static assets failed (HTTP {up_status}, parse: {e}): {snippet}")
            })?;
            if !up_val
                .get("success")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                let msg = up_val
                    .get("errors")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|e| {
                                let code = e.get("code")?.as_i64()?;
                                let m = e.get("message")?.as_str()?;
                                Some(format!("[{code}] {m}"))
                            })
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .unwrap_or_default();
                bail!("Upload static assets failed (HTTP {up_status}): {msg}");
            }
            if let Some(jwt) = up_val
                .get("result")
                .and_then(|r| r.get("jwt"))
                .and_then(|v| v.as_str())
            {
                completion_jwt = jwt.to_string();
            }
        }

        Ok(completion_jwt)
    }

    /// Uploads the Worker ES module + bindings + assets JWT and deploys to 100%.
    /// Returns the newly deployed Cloudflare version ID if available.
    pub async fn deploy_worker(
        &self,
        account_id: &str,
        script_name: &str,
        worker_js: &[u8],
        metadata: &Value,
    ) -> Result<Option<String>> {
        let mut mp = MultipartBuilder::new();
        let meta_bytes = serde_json::to_vec(metadata)?;
        mp.add_part("metadata", None, "application/json", &meta_bytes);
        mp.add_part(
            "index.js",
            Some("index.js"),
            "application/javascript+module",
            worker_js,
        );
        let (content_type, body) = mp.finish();

        let resp = self
            .http
            .put(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}"
            ))
            .bearer_auth(&self.token)
            .header("Content-Type", content_type)
            .body(body)
            .send()
            .await
            .context("Failed uploading Worker script")?;

        let _: Value = Self::parse_cf(resp, "Deploy Cloudflare Worker").await?;
        self.latest_deployed_version_id(account_id, script_name)
            .await
            .or(Ok(None))
    }

    pub async fn enable_workers_dev_subdomain(
        &self,
        account_id: &str,
        script_name: &str,
    ) -> Result<()> {
        let resp = self
            .http
            .post(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}/subdomain"
            ))
            .bearer_auth(&self.token)
            .json(&json!({ "enabled": true }))
            .send()
            .await?;
        let _: Value = Self::parse_cf(resp, "Enable workers.dev subdomain").await?;
        Ok(())
    }

    pub async fn attach_custom_domain(
        &self,
        account_id: &str,
        zone_id: &str,
        hostname: &str,
        script_name: &str,
    ) -> Result<()> {
        let resp = self
            .http
            .put(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/domains"
            ))
            .bearer_auth(&self.token)
            .json(&json!({
                "environment": "production",
                "hostname": hostname,
                "service": script_name,
                "zone_id": zone_id,
            }))
            .send()
            .await?;
        let _: Value = Self::parse_cf(resp, "Attach custom domain").await?;
        Ok(())
    }

    pub async fn latest_deployed_version_id(
        &self,
        account_id: &str,
        script_name: &str,
    ) -> Result<Option<String>> {
        let deployments = self.list_deployments(account_id, script_name).await?;
        Ok(deployments
            .first()
            .and_then(|d| d.versions.first())
            .map(|v| v.version_id.clone()))
    }

    async fn list_deployments(
        &self,
        account_id: &str,
        script_name: &str,
    ) -> Result<Vec<CfDeployment>> {
        #[derive(Deserialize)]
        struct DeploymentsWrap {
            #[serde(default, deserialize_with = "de_vec_or_null")]
            deployments: Vec<CfDeployment>,
        }
        let resp = self
            .http
            .get(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}/deployments"
            ))
            .bearer_auth(&self.token)
            .send()
            .await?;
        let res: DeploymentsWrap = Self::parse_cf(resp, "List Worker deployments").await?;
        Ok(res.deployments)
    }

    pub async fn rollback_to_version(
        &self,
        account_id: &str,
        script_name: &str,
        target_version_id: Option<&str>,
        message: &str,
    ) -> Result<String> {
        let version_id = if let Some(vid) = target_version_id.filter(|s| !s.trim().is_empty()) {
            vid.to_string()
        } else {
            let deps = self.list_deployments(account_id, script_name).await?;
            let current = deps
                .first()
                .and_then(|d| d.versions.first())
                .map(|v| v.version_id.as_str());
            deps.iter()
                .skip(1)
                .filter_map(|d| d.versions.first())
                .find(|v| Some(v.version_id.as_str()) != current)
                .map(|v| v.version_id.clone())
                .ok_or_else(|| {
                    anyhow!("No previous Cloudflare Worker version available for rollback")
                })?
        };

        let resp = self
            .http
            .post(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}/deployments"
            ))
            .bearer_auth(&self.token)
            .json(&json!({
                "strategy": "percentage",
                "versions": [{ "version_id": version_id, "percentage": 100 }],
                "annotations": { "workers/message": message },
            }))
            .send()
            .await?;
        let _: Value = Self::parse_cf(resp, "Rollback Cloudflare Worker").await?;
        Ok(version_id)
    }

    pub async fn delete_worker(&self, account_id: &str, script_name: &str) -> Result<()> {
        let resp = self
            .http
            .delete(format!(
                "{CF_API_BASE}/accounts/{account_id}/workers/scripts/{script_name}?force=true"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Failed deleting Cloudflare Worker")?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        Self::parse_cf_empty(resp, "Delete Cloudflare Worker").await
    }

    pub async fn delete_d1_database(&self, account_id: &str, database_id: &str) -> Result<()> {
        let resp = self
            .http
            .delete(format!(
                "{CF_API_BASE}/accounts/{account_id}/d1/database/{database_id}"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Failed deleting Cloudflare D1 database")?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        Self::parse_cf_empty(resp, "Delete Cloudflare D1 database").await
    }

    pub async fn empty_and_delete_r2_bucket(
        &self,
        account_id: &str,
        bucket_name: &str,
        on_event: &mut impl FnMut(DeployEvent),
    ) -> Result<usize> {
        use futures::stream::{self, StreamExt};

        let mut total_deleted = 0usize;
        let mut cursor: Option<String> = None;

        loop {
            let mut url = format!(
                "{CF_API_BASE}/accounts/{account_id}/r2/buckets/{bucket_name}/objects?per_page=1000"
            );
            if let Some(c) = &cursor {
                url.push_str("&cursor=");
                url.push_str(&crate::updates::percent_encode(c));
            }
            let resp = self
                .http
                .get(&url)
                .bearer_auth(&self.token)
                .send()
                .await
                .context("Failed listing R2 bucket objects")?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                return Ok(total_deleted);
            }
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            let val: Value = serde_json::from_str(&text).map_err(|e| {
                let redacted = crate::updates::sanitize_diagnostics(&text);
                let snippet: String = redacted.chars().take(300).collect();
                anyhow!("List R2 objects failed (HTTP {status}, parse: {e}): {snippet}")
            })?;
            if !val
                .get("success")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                let msg = val
                    .get("errors")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|e| e.get("message").and_then(|m| m.as_str()))
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .unwrap_or_default();
                bail!("List R2 objects failed (HTTP {status}): {msg}");
            }

            let keys: Vec<String> = val
                .get("result")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|o| o.get("key").and_then(|k| k.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();

            let next_cursor = val.get("result_info").and_then(|ri| {
                let truncated = ri
                    .get("is_truncated")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if truncated {
                    ri.get("cursor")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                } else {
                    None
                }
            });

            if !keys.is_empty() {
                let count = keys.len();
                on_event(DeployEvent::Log(format!(
                    "Deleting {count} object(s) from R2 bucket {bucket_name}…"
                )));
                let http = self.http.clone();
                let token = self.token.clone();
                let acc = account_id.to_string();
                let bkt = bucket_name.to_string();

                let results: Vec<Result<()>> = stream::iter(keys)
                    .map(move |key| {
                        let http = http.clone();
                        let token = token.clone();
                        let acc = acc.clone();
                        let bkt = bkt.clone();
                        async move {
                            // Cloudflare R2 REST API requires literal `/` path separators
                            let encoded_key = key
                                .split('/')
                                .map(crate::updates::percent_encode)
                                .collect::<Vec<_>>()
                                .join("/");
                            let del_resp = http
                                .delete(format!(
                                    "{CF_API_BASE}/accounts/{acc}/r2/buckets/{bkt}/objects/{encoded_key}"
                                ))
                                .bearer_auth(&token)
                                .send()
                                .await
                                .with_context(|| format!("Failed deleting R2 object {key}"))?;
                            if del_resp.status() == reqwest::StatusCode::NOT_FOUND
                                || del_resp.status().is_success()
                            {
                                return Ok(());
                            }
                            let st = del_resp.status();
                            let body = del_resp.text().await.unwrap_or_default();
                            bail!("Delete R2 object {key} failed (HTTP {st}): {body}");
                        }
                    })
                    .buffer_unordered(8)
                    .collect()
                    .await;

                for r in results {
                    r?;
                }
                total_deleted += count;
            }

            if let Some(nc) = next_cursor {
                cursor = Some(nc);
            } else {
                break;
            }
        }

        let del_bkt = self
            .http
            .delete(format!(
                "{CF_API_BASE}/accounts/{account_id}/r2/buckets/{bucket_name}"
            ))
            .bearer_auth(&self.token)
            .send()
            .await
            .context("Failed deleting Cloudflare R2 bucket")?;
        if del_bkt.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(total_deleted);
        }
        Self::parse_cf_empty(del_bkt, "Delete Cloudflare R2 bucket").await?;
        Ok(total_deleted)
    }
}

#[derive(Debug, Deserialize)]
struct CfDeployment {
    #[serde(default, deserialize_with = "de_vec_or_null")]
    versions: Vec<CfDeploymentVersion>,
}

#[derive(Debug, Deserialize)]
struct CfDeploymentVersion {
    version_id: String,
}

/// Loads a `skali-web-vX.Y.Z.zip` bundle from either GitHub Releases (always up-to-date!)
/// or a local zip path (for development/testing).
pub async fn load_web_bundle(
    source: &BundleSource,
    on_event: &mut impl FnMut(DeployEvent),
) -> Result<WebBundle> {
    let bytes = match source {
        BundleSource::LocalZip(path) => {
            on_event(DeployEvent::Log(format!(
                "Reading local web bundle {}",
                path.display()
            )));
            std::fs::read(path)
                .with_context(|| format!("Failed reading web bundle at {}", path.display()))?
        }
        BundleSource::LatestGitHubRelease => {
            on_event(DeployEvent::Log(
                "Fetching latest Skali release from GitHub…".to_string(),
            ));
            let rel = fetch_latest_release().await?;
            let url = rel.web_bundle_url.ok_or_else(|| {
                anyhow!(
                    "Release {} does not contain a skali-web-*.zip bundle yet",
                    rel.tag
                )
            })?;
            let bundle_name = rel
                .web_bundle_name
                .clone()
                .unwrap_or_else(|| format!("skali-web-{}.zip", rel.tag));

            on_event(DeployEvent::Log(format!("Downloading {bundle_name}…")));
            let http = reqwest::Client::builder()
                .user_agent(format!("Skali/{APP_VERSION}"))
                .timeout(Duration::from_secs(120))
                .build()?;
            let data = http
                .get(&url)
                .send()
                .await
                .context("Failed downloading web bundle from GitHub")?
                .error_for_status()
                .context("GitHub returned error downloading web bundle")?
                .bytes()
                .await?
                .to_vec();

            // Verify SHA-256 against SHA256SUMS.txt if attached to the release
            if let Some(sums_url) = rel.checksums_url
                && let Ok(resp) = http.get(&sums_url).send().await
                && resp.status().is_success()
                && let Ok(sums_text) = resp.text().await
            {
                let actual = sha256_hex(&data);
                if let Some(expected) = parse_sha256sum_for(&sums_text, &bundle_name) {
                    if !expected.eq_ignore_ascii_case(&actual) {
                        bail!(
                            "SHA-256 checksum mismatch for {bundle_name} (expected {expected}, got {actual})"
                        );
                    }
                    on_event(DeployEvent::Log(format!(
                        "SHA-256 verified ({}…)",
                        &actual[..12]
                    )));
                }
            }
            data
        }
    };

    parse_web_bundle_zip(&bytes)
}

pub fn parse_web_bundle_zip(zip_bytes: &[u8]) -> Result<WebBundle> {
    let reader = Cursor::new(zip_bytes);
    let mut archive = ZipArchive::new(reader).context("Invalid skali-web zip archive")?;

    let mut manifest: Option<BundleManifest> = None;
    let mut worker_js: Option<Vec<u8>> = None;
    let mut assets: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut migrations: BTreeMap<String, String> = BTreeMap::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().trim_start_matches("./").to_string();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf)?;

        if name == "manifest.json" {
            manifest =
                Some(serde_json::from_slice(&buf).context("Invalid manifest.json in web bundle")?);
        } else if name == "worker/index.js" || name == "index.js" {
            worker_js = Some(buf);
        } else if let Some(rel) = name.strip_prefix("assets/") {
            if !rel.is_empty() && rel != ".assetsignore" {
                let web_path = format!("/{}", rel.trim_start_matches('/'));
                assets.insert(web_path, buf);
            }
        } else if let Some(mig) = name.strip_prefix("migrations/")
            && mig.ends_with(".sql")
        {
            let sql =
                String::from_utf8(buf).with_context(|| format!("Non-UTF8 migration SQL: {mig}"))?;
            migrations.insert(mig.to_string(), sql);
        }
    }

    let manifest = manifest.ok_or_else(|| anyhow!("Web bundle is missing manifest.json"))?;
    let worker_js = worker_js.ok_or_else(|| anyhow!("Web bundle is missing worker/index.js"))?;
    if assets.is_empty() {
        bail!("Web bundle contains no static assets");
    }

    Ok(WebBundle {
        version: manifest.version,
        compatibility_date: manifest
            .compatibility_date
            .unwrap_or_else(|| DEFAULT_COMPAT_DATE.to_string()),
        compatibility_flags: manifest
            .compatibility_flags
            .unwrap_or_else(|| vec!["nodejs_compat".to_string()]),
        run_worker_first: manifest.run_worker_first.unwrap_or_else(|| {
            DEFAULT_RUN_WORKER_FIRST
                .iter()
                .map(|s| s.to_string())
                .collect()
        }),
        worker_js,
        assets,
        migrations: migrations.into_iter().collect(),
    })
}

struct WorkerMetadataParams<'a> {
    bundle: &'a WebBundle,
    d1_db_id: &'a str,
    r2_bucket_name: &'a str,
    app_url: &'a str,
    site_name: &'a str,
    admin_email: &'a str,
    email_from: &'a str,
    enable_email_binding: bool,
    assets_jwt: &'a str,
    initial_hmac_secret: Option<&'a str>,
}

fn build_worker_metadata(p: WorkerMetadataParams<'_>) -> Value {
    let mut bindings = vec![
        json!({ "type": "d1", "name": "DB", "id": p.d1_db_id }),
        json!({ "type": "r2_bucket", "name": "MEDIA_BUCKET", "bucket_name": p.r2_bucket_name }),
        json!({ "type": "assets", "name": "ASSETS" }),
        json!({ "type": "plain_text", "name": "APP_URL", "text": p.app_url }),
        json!({ "type": "plain_text", "name": "SITE_NAME", "text": p.site_name }),
        json!({ "type": "plain_text", "name": "EMAIL_FROM", "text": p.email_from }),
        json!({ "type": "plain_text", "name": "ADMIN_EMAIL", "text": p.admin_email }),
        json!({ "type": "plain_text", "name": "R2_BUCKET_NAME", "text": p.r2_bucket_name }),
    ];

    if p.enable_email_binding {
        bindings.push(json!({ "type": "send_email", "name": "EMAIL" }));
    }

    if let Some(secret) = p.initial_hmac_secret {
        bindings.push(json!({
            "type": "secret_text",
            "name": "PLAYBACK_HMAC_SECRET",
            "text": secret
        }));
    }

    let mut meta = json!({
        "main_module": "index.js",
        "compatibility_date": p.bundle.compatibility_date,
        "compatibility_flags": p.bundle.compatibility_flags,
        "bindings": bindings,
        "assets": {
            "jwt": p.assets_jwt,
            "config": {
                "not_found_handling": "single-page-application",
                "run_worker_first": p.bundle.run_worker_first,
            }
        }
    });

    // Preserve existing secrets (PLAYBACK_HMAC_SECRET, optional R2 S3 keys) on updates
    if p.initial_hmac_secret.is_none() {
        meta["keep_bindings"] = json!(["secret_text"]);
    }

    meta
}

/// Full zero-terminal deployment of a brand-new Skali instance on Cloudflare.
pub async fn deploy_new_instance(
    params: DeployNewParams,
    bundle_source: BundleSource,
    mut on_event: impl FnMut(DeployEvent),
) -> Result<DeployResult> {
    let total = 7;
    let cf = CloudflareApi::new(&params.api_token)?;

    on_event(DeployEvent::Step {
        step: 1,
        total,
        message: "Downloading latest Skali Web bundle…".to_string(),
    });
    let bundle = load_web_bundle(&bundle_source, &mut on_event).await?;
    on_event(DeployEvent::Log(format!(
        "Loaded Skali Web v{} ({} static assets, {} migrations)",
        bundle.version,
        bundle.assets.len(),
        bundle.migrations.len()
    )));

    // Determine target public URL
    let app_url = if let Some((ref hostname, _)) = params.custom_domain {
        format!("https://{}", hostname.trim().trim_end_matches('/'))
    } else {
        let sub = cf
            .get_workers_subdomain(&params.account_id)
            .await?
            .ok_or_else(|| {
                anyhow!(
                    "No workers.dev subdomain found on this Cloudflare account. Visit https://dash.cloudflare.com/{}/workers-and-pages once to claim your free workers.dev subdomain, or pick a custom domain.",
                    params.account_id
                )
            })?;
        format!("https://{}.{}.workers.dev", params.script_name, sub)
    };

    let email_from = if let Some((ref hostname, _)) = params.custom_domain {
        let parts: Vec<&str> = hostname.split('.').collect();
        let apex = if parts.len() >= 2 {
            parts[parts.len() - 2..].join(".")
        } else {
            hostname.clone()
        };
        format!("noreply@{apex}")
    } else {
        "noreply@example.com".to_string()
    };

    on_event(DeployEvent::Step {
        step: 2,
        total,
        message: format!(
            "Provisioning D1 database ({}, {})…",
            params.d1_database_name,
            params.region.code()
        ),
    });
    let d1_id = cf
        .ensure_d1_database(&params.account_id, &params.d1_database_name, params.region)
        .await?;
    on_event(DeployEvent::Log(format!("D1 ready: {d1_id}")));

    on_event(DeployEvent::Step {
        step: 3,
        total,
        message: format!(
            "Provisioning private R2 bucket ({}, {})…",
            params.r2_bucket_name,
            params.region.code()
        ),
    });
    cf.ensure_r2_bucket(&params.account_id, &params.r2_bucket_name, params.region)
        .await?;
    on_event(DeployEvent::Log(format!(
        "R2 bucket ready: {}",
        params.r2_bucket_name
    )));

    on_event(DeployEvent::Step {
        step: 4,
        total,
        message: "Applying D1 migrations & linking admin API key…".to_string(),
    });
    let applied_migrations = cf
        .apply_migrations(&params.account_id, &d1_id, &bundle.migrations)
        .await?;
    let api_key = cf
        .bootstrap_admin_and_api_key(
            &params.account_id,
            &d1_id,
            &params.admin_email,
            params.default_locale,
            &params.site_name,
        )
        .await?;
    on_event(DeployEvent::Log(format!(
        "Applied {} migration(s) and provisioned admin API key",
        applied_migrations.len()
    )));

    on_event(DeployEvent::Step {
        step: 5,
        total,
        message: "Uploading static web assets to Cloudflare…".to_string(),
    });
    let assets_jwt = cf
        .upload_static_assets(&params.account_id, &params.script_name, &bundle.assets)
        .await?;

    on_event(DeployEvent::Step {
        step: 6,
        total,
        message: format!(
            "Deploying Worker {} (v{})…",
            params.script_name, bundle.version
        ),
    });
    let hmac_secret = random_hex(64);
    let mut email_binding_enabled = params.enable_email_binding || params.custom_domain.is_some();
    let metadata = build_worker_metadata(WorkerMetadataParams {
        bundle: &bundle,
        d1_db_id: &d1_id,
        r2_bucket_name: &params.r2_bucket_name,
        app_url: &app_url,
        site_name: &params.site_name,
        admin_email: &params.admin_email,
        email_from: &email_from,
        enable_email_binding: email_binding_enabled,
        assets_jwt: &assets_jwt,
        initial_hmac_secret: Some(&hmac_secret),
    });
    let cf_version_id = match cf
        .deploy_worker(
            &params.account_id,
            &params.script_name,
            &bundle.worker_js,
            &metadata,
        )
        .await
    {
        Ok(vid) => vid,
        Err(first_err) if email_binding_enabled => {
            on_event(DeployEvent::Log(format!(
                "Email Sending binding unavailable on this Cloudflare account ({first_err}); retrying without EMAIL binding (use 'Open admin' & copiable invite links)."
            )));
            email_binding_enabled = false;
            let fallback_meta = build_worker_metadata(WorkerMetadataParams {
                bundle: &bundle,
                d1_db_id: &d1_id,
                r2_bucket_name: &params.r2_bucket_name,
                app_url: &app_url,
                site_name: &params.site_name,
                admin_email: &params.admin_email,
                email_from: &email_from,
                enable_email_binding: false,
                assets_jwt: &assets_jwt,
                initial_hmac_secret: Some(&hmac_secret),
            });
            cf.deploy_worker(
                &params.account_id,
                &params.script_name,
                &bundle.worker_js,
                &fallback_meta,
            )
            .await?
        }
        Err(err) => return Err(err),
    };

    on_event(DeployEvent::Step {
        step: 7,
        total,
        message: format!("Activating route ({app_url})…"),
    });
    if let Some((ref hostname, ref zone_id)) = params.custom_domain {
        cf.attach_custom_domain(&params.account_id, zone_id, hostname, &params.script_name)
            .await?;
    } else {
        cf.enable_workers_dev_subdomain(&params.account_id, &params.script_name)
            .await?;
    }

    let instance = InstanceConfig {
        name: params.instance_name,
        base_url: app_url,
        api_key,
        cloudflare: Some(CloudflareDeploymentMeta {
            account_id: params.account_id,
            script_name: params.script_name,
            d1_database_id: d1_id,
            d1_database_name: params.d1_database_name,
            r2_bucket_name: params.r2_bucket_name,
            region: params.region.code().to_string(),
            custom_domain: params.custom_domain.map(|(h, _)| h),
            admin_email: params.admin_email,
            email_from: Some(email_from),
            site_name: params.site_name,
            enable_email_binding: email_binding_enabled,
            deployed_web_version: Some(bundle.version.clone()),
            previous_web_version: None,
            current_cf_version_id: cf_version_id,
            previous_cf_version_id: None,
        }),
    };

    Ok(DeployResult {
        instance,
        web_version: bundle.version,
        applied_migrations,
    })
}

/// 1-click Web instance update: downloads latest bundle, runs new expand-only D1 migrations,
/// uploads static assets & Worker preserving all secrets, and records previous version for rollback.
pub async fn update_instance(
    api_token: &str,
    mut instance: InstanceConfig,
    bundle_source: BundleSource,
    mut on_event: impl FnMut(DeployEvent),
) -> Result<DeployResult> {
    let total = 4;
    let cf = CloudflareApi::new(api_token)?;
    let meta = instance.cloudflare.clone().ok_or_else(|| {
        anyhow!(
            "Instance '{}' is not managed via Cloudflare API",
            instance.name
        )
    })?;

    on_event(DeployEvent::Step {
        step: 1,
        total,
        message: "Downloading latest Skali Web bundle…".to_string(),
    });
    let bundle = load_web_bundle(&bundle_source, &mut on_event).await?;

    // Capture current Cloudflare version ID before updating (for instant rollback)
    let prev_cf_version = cf
        .latest_deployed_version_id(&meta.account_id, &meta.script_name)
        .await
        .ok()
        .flatten()
        .or_else(|| meta.current_cf_version_id.clone());
    let prev_web_version = meta.deployed_web_version.clone();

    on_event(DeployEvent::Step {
        step: 2,
        total,
        message: "Checking & applying new D1 migrations…".to_string(),
    });
    let applied_migrations = cf
        .apply_migrations(&meta.account_id, &meta.d1_database_id, &bundle.migrations)
        .await?;
    on_event(DeployEvent::Log(format!(
        "Applied {} new migration(s)",
        applied_migrations.len()
    )));

    on_event(DeployEvent::Step {
        step: 3,
        total,
        message: "Uploading updated static assets…".to_string(),
    });
    let assets_jwt = cf
        .upload_static_assets(&meta.account_id, &meta.script_name, &bundle.assets)
        .await?;

    on_event(DeployEvent::Step {
        step: 4,
        total,
        message: format!("Deploying Worker {} v{}…", meta.script_name, bundle.version),
    });
    let email_from = meta
        .email_from
        .clone()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if let Some(ref hostname) = meta.custom_domain {
                let parts: Vec<&str> = hostname.split('.').collect();
                let apex = if parts.len() >= 2 {
                    parts[parts.len() - 2..].join(".")
                } else {
                    hostname.clone()
                };
                format!("noreply@{apex}")
            } else {
                "noreply@example.com".to_string()
            }
        });

    let worker_meta = build_worker_metadata(WorkerMetadataParams {
        bundle: &bundle,
        d1_db_id: &meta.d1_database_id,
        r2_bucket_name: &meta.r2_bucket_name,
        app_url: &instance.base_url,
        site_name: if meta.site_name.is_empty() {
            &instance.name
        } else {
            &meta.site_name
        },
        admin_email: &meta.admin_email,
        email_from: &email_from,
        enable_email_binding: meta.enable_email_binding,
        assets_jwt: &assets_jwt,
        initial_hmac_secret: None,
    });
    let new_cf_version = cf
        .deploy_worker(
            &meta.account_id,
            &meta.script_name,
            &bundle.worker_js,
            &worker_meta,
        )
        .await?;

    let mut updated_meta = meta;
    updated_meta.previous_web_version = prev_web_version;
    updated_meta.previous_cf_version_id = prev_cf_version;
    updated_meta.deployed_web_version = Some(bundle.version.clone());
    updated_meta.current_cf_version_id = new_cf_version;
    instance.cloudflare = Some(updated_meta);

    Ok(DeployResult {
        instance,
        web_version: bundle.version,
        applied_migrations,
    })
}

/// Instant rollback to the previous Cloudflare Worker version.
pub async fn rollback_instance(
    api_token: &str,
    mut instance: InstanceConfig,
    mut on_event: impl FnMut(DeployEvent),
) -> Result<(InstanceConfig, String)> {
    let cf = CloudflareApi::new(api_token)?;
    let meta = instance.cloudflare.clone().ok_or_else(|| {
        anyhow!(
            "Instance '{}' is not managed via Cloudflare API",
            instance.name
        )
    })?;

    let label = meta
        .previous_web_version
        .clone()
        .unwrap_or_else(|| "previous".to_string());
    on_event(DeployEvent::Step {
        step: 1,
        total: 1,
        message: format!("Rolling back {} to {label}…", meta.script_name),
    });

    let rolled_vid = cf
        .rollback_to_version(
            &meta.account_id,
            &meta.script_name,
            meta.previous_cf_version_id.as_deref(),
            &format!("Skali rollback to {label}"),
        )
        .await?;

    let mut updated = meta;
    updated.deployed_web_version = updated.previous_web_version.clone();
    updated.current_cf_version_id = Some(rolled_vid.clone());
    updated.previous_web_version = None;
    updated.previous_cf_version_id = None;
    instance.cloudflare = Some(updated);

    on_event(DeployEvent::Log(format!(
        "Rollback active on Cloudflare version {rolled_vid}"
    )));
    Ok((instance, rolled_vid))
}

/// Permanently deletes a Cloudflare-managed Skali instance:
/// Worker script (+ custom domains), D1 database, and R2 bucket (including all stored videos).
pub async fn destroy_instance(
    api_token: &str,
    instance: &InstanceConfig,
    mut on_event: impl FnMut(DeployEvent),
) -> Result<()> {
    let cf = CloudflareApi::new(api_token)?;
    let meta = instance.cloudflare.as_ref().ok_or_else(|| {
        anyhow!(
            "Instance '{}' is not managed via Cloudflare API",
            instance.name
        )
    })?;

    on_event(DeployEvent::Step {
        step: 1,
        total: 3,
        message: format!("Deleting Cloudflare Worker ({})…", meta.script_name),
    });
    cf.delete_worker(&meta.account_id, &meta.script_name)
        .await?;
    on_event(DeployEvent::Log(format!(
        "Worker deleted: {}",
        meta.script_name
    )));

    on_event(DeployEvent::Step {
        step: 2,
        total: 3,
        message: format!("Deleting D1 database ({})…", meta.d1_database_name),
    });
    cf.delete_d1_database(&meta.account_id, &meta.d1_database_id)
        .await?;
    on_event(DeployEvent::Log(format!(
        "D1 database deleted: {}",
        meta.d1_database_name
    )));

    on_event(DeployEvent::Step {
        step: 3,
        total: 3,
        message: format!("Emptying & deleting R2 bucket ({})…", meta.r2_bucket_name),
    });
    let removed_objs = cf
        .empty_and_delete_r2_bucket(&meta.account_id, &meta.r2_bucket_name, &mut on_event)
        .await?;
    on_event(DeployEvent::Log(format!(
        "R2 bucket deleted: {} ({removed_objs} object(s) removed)",
        meta.r2_bucket_name
    )));

    Ok(())
}

// ---------------------------------------------------------------------------
// Discovery & recovery of existing Cloudflare Skali instances (new PC / Wrangler)
// ---------------------------------------------------------------------------

/// Parses a Cloudflare `GET /workers/scripts/{script}/settings` result object and extracts
/// Skali bindings (`DB` D1 database + `MEDIA_BUCKET` R2 bucket + optional `EMAIL` & vars).
/// Returns `None` if the Worker is not a Skali instance.
pub fn parse_skali_worker_settings(settings_result: &Value) -> Option<ParsedSkaliBindings> {
    let bindings = settings_result.get("bindings")?.as_array()?;

    let mut d1_database_id: Option<String> = None;
    let mut r2_bucket_name: Option<String> = None;
    let mut enable_email_binding = false;
    let mut app_url: Option<String> = None;
    let mut site_name: Option<String> = None;
    let mut admin_email: Option<String> = None;
    let mut email_from: Option<String> = None;

    for b in bindings {
        let btype = b.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("");

        match (btype, name) {
            ("d1", "DB") => {
                if let Some(id) = b
                    .get("id")
                    .or_else(|| b.get("database_id"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    d1_database_id = Some(id.to_string());
                }
            }
            ("r2_bucket", "MEDIA_BUCKET") => {
                if let Some(bkt) = b
                    .get("bucket_name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    r2_bucket_name = Some(bkt.to_string());
                }
            }
            ("send_email", "EMAIL") => {
                enable_email_binding = true;
            }
            ("plain_text", var_name) => {
                let val = b
                    .get("text")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                match var_name {
                    "APP_URL" => app_url = val,
                    "SITE_NAME" => site_name = val,
                    "ADMIN_EMAIL" => admin_email = val,
                    "EMAIL_FROM" => email_from = val,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    Some(ParsedSkaliBindings {
        d1_database_id: d1_database_id?,
        r2_bucket_name: r2_bucket_name?,
        enable_email_binding,
        app_url,
        site_name,
        admin_email,
        email_from,
    })
}

/// Extracts `(current_version_id, previous_distinct_version_id)` from Cloudflare's
/// `GET /workers/scripts/{script}/deployments` ordering (newest first).
pub fn extract_deployment_version_pair(version_ids: &[String]) -> (Option<String>, Option<String>) {
    let current = version_ids.first().cloned();
    let previous = current.as_ref().and_then(|cur| {
        version_ids
            .iter()
            .skip(1)
            .find(|v| v.as_str() != cur.as_str())
            .cloned()
    });
    (current, previous)
}

/// Reconstructs a `DiscoveredSkaliInstance` purely from Cloudflare API responses.
/// Supports 1-click deployments (custom domain or `*.workers.dev`) as well as manual
/// Wrangler deployments (custom domain, Worker Routes with `APP_URL`, custom `EMAIL_FROM`).
#[allow(clippy::too_many_arguments)]
pub fn reconstruct_discovered_instance(
    account_id: &str,
    account_name: &str,
    script_name: &str,
    parsed: &ParsedSkaliBindings,
    worker_domains: &[CfWorkerDomain],
    workers_subdomain: Option<&str>,
    d1_names: &HashMap<String, String>,
    deployment_version_ids: &[String],
) -> Option<DiscoveredSkaliInstance> {
    let matched_domain = worker_domains
        .iter()
        .find(|d| d.service == script_name)
        .map(|d| d.hostname.trim().trim_end_matches('/').to_string())
        .filter(|h| !h.is_empty());

    let app_url_prod = parsed
        .app_url
        .as_deref()
        .map(|u| u.trim().trim_end_matches('/'))
        .filter(|u| {
            u.starts_with("https://") && !u.contains("localhost") && !u.contains("127.0.0.1")
        })
        .map(str::to_string);

    let (base_url, custom_domain) = if let Some(host) = matched_domain {
        (format!("https://{host}"), Some(host))
    } else if let Some(url) = app_url_prod {
        let host = url
            .trim_start_matches("https://")
            .split('/')
            .next()
            .unwrap_or("")
            .to_string();
        let custom = if !host.is_empty() && !host.ends_with(".workers.dev") {
            Some(host)
        } else {
            None
        };
        (url, custom)
    } else {
        let sub = workers_subdomain.filter(|s| !s.trim().is_empty())?;
        (format!("https://{script_name}.{sub}.workers.dev"), None)
    };

    let d1_database_name = d1_names
        .get(&parsed.d1_database_id)
        .cloned()
        .unwrap_or_else(|| format!("{script_name}-db"));

    let (current_cf_version_id, previous_cf_version_id) =
        extract_deployment_version_pair(deployment_version_ids);

    Some(DiscoveredSkaliInstance {
        account_id: account_id.to_string(),
        account_name: account_name.to_string(),
        script_name: script_name.to_string(),
        base_url,
        site_name: parsed
            .site_name
            .clone()
            .unwrap_or_else(|| script_name.to_string()),
        admin_email: parsed.admin_email.clone().unwrap_or_default(),
        email_from: parsed.email_from.clone(),
        d1_database_id: parsed.d1_database_id.clone(),
        d1_database_name,
        r2_bucket_name: parsed.r2_bucket_name.clone(),
        custom_domain,
        enable_email_binding: parsed.enable_email_binding,
        deployed_web_version: None,
        current_cf_version_id,
        previous_cf_version_id,
        verified_health: false,
    })
}

/// Normalizes an instance URL for case-insensitive matching across local configs & Cloudflare.
pub fn normalize_instance_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_ascii_lowercase()
}

/// Scans all Cloudflare accounts accessible to `api_token` and returns every discovered
/// Skali Worker instance (both 1-click and Wrangler-deployed), enriched with live `/api/health`
/// version checks and D1 metadata fallbacks.
pub async fn discover_skali_instances(api_token: &str) -> Result<Vec<DiscoveredSkaliInstance>> {
    let cf = CloudflareApi::new(api_token)?;
    let accounts = cf.list_accounts().await?;
    let health_http = reqwest::Client::builder()
        .user_agent(format!("Skali/{APP_VERSION}"))
        .timeout(Duration::from_secs(5))
        .build()?;

    let mut discovered = Vec::new();

    for acc in accounts {
        let scripts = match cf.list_worker_scripts(&acc.id).await {
            Ok(s) => s,
            Err(_) => continue,
        };
        if scripts.is_empty() {
            continue;
        }

        let (domains_res, d1_res, sub_res) = tokio::join!(
            cf.list_worker_domains(&acc.id),
            cf.list_d1_databases(&acc.id),
            cf.get_workers_subdomain(&acc.id),
        );
        let worker_domains = domains_res.unwrap_or_default();
        let d1_names = d1_res.unwrap_or_default();
        let workers_subdomain = sub_res.ok().flatten();

        // Fetch all Worker settings concurrently (bounded to avoid CF API bursts)
        let cf_ref = &cf;
        let acc_id_ref = acc.id.as_str();
        let settings_results: Vec<_> =
            stream::iter(scripts.into_iter().map(|script_name| async move {
                let parsed = cf_ref
                    .get_worker_settings(acc_id_ref, &script_name)
                    .await
                    .ok()
                    .and_then(|v| parse_skali_worker_settings(&v));
                (script_name, parsed)
            }))
            .buffered(6)
            .collect()
            .await;

        let mut base_items = Vec::new();
        for (script_name, parsed_opt) in settings_results {
            let Some(parsed) = parsed_opt else {
                continue;
            };
            if let Some(item) = reconstruct_discovered_instance(
                &acc.id,
                &acc.name,
                &script_name,
                &parsed,
                &worker_domains,
                workers_subdomain.as_deref(),
                &d1_names,
                &[],
            ) {
                base_items.push(item);
            }
        }

        // Enrich every retained Skali Worker concurrently (deployments + /api/health + D1 metadata)
        let health_ref = &health_http;
        let enriched: Vec<DiscoveredSkaliInstance> =
            stream::iter(base_items.into_iter().map(|mut item| async move {
                let health_url = format!("{}/api/health", item.base_url.trim_end_matches('/'));
                let needs_d1_meta = item.admin_email.is_empty()
                    || item.admin_email == "admin@example.com"
                    || item.site_name == item.script_name;

                let deploy_fut = cf_ref.list_deployments(&item.account_id, &item.script_name);
                let health_fut = async {
                    let resp = health_ref.get(&health_url).send().await.ok()?;
                    if !resp.status().is_success() {
                        return None;
                    }
                    resp.json::<Value>().await.ok()
                };
                let d1_fut = async {
                    if needs_d1_meta {
                        cf_ref
                            .read_d1_site_metadata(&item.account_id, &item.d1_database_id)
                            .await
                            .ok()
                    } else {
                        None
                    }
                };

                let (deploy_res, health_val, d1_meta) =
                    tokio::join!(deploy_fut, health_fut, d1_fut);

                if let Ok(deployments) = deploy_res {
                    let version_ids: Vec<String> = deployments
                        .into_iter()
                        .filter_map(|d| d.versions.into_iter().next().map(|v| v.version_id))
                        .collect();
                    let (cur, prev) = extract_deployment_version_pair(&version_ids);
                    item.current_cf_version_id = cur;
                    item.previous_cf_version_id = prev;
                }

                if let Some(val) = health_val {
                    let data = val.get("data");
                    let is_skali = data
                        .and_then(|d| d.get("service"))
                        .and_then(|s| s.as_str())
                        .is_some_and(|s| s == "skali");
                    if is_skali {
                        item.verified_health = true;
                        item.deployed_web_version = data
                            .and_then(|d| d.get("version"))
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                    }
                }

                if let Some((d1_site, d1_admin)) = d1_meta {
                    if let Some(sn) = d1_site {
                        item.site_name = sn;
                    }
                    if let Some(ae) = d1_admin {
                        item.admin_email = ae;
                    }
                }

                item
            }))
            .buffered(6)
            .collect()
            .await;

        discovered.extend(enriched);
    }

    Ok(discovered)
}

/// Adopts an existing Cloudflare Skali instance into the local app config:
/// reuses an existing working API key if provided (e.g. upgrading a manually-connected instance),
/// otherwise creates a fresh device-labeled revocable API key in D1, and reconstructs full
/// `CloudflareDeploymentMeta` so Update, Rollback, Open Admin, and Teardown work immediately.
pub async fn adopt_skali_instance(
    api_token: &str,
    discovered: &DiscoveredSkaliInstance,
    instance_name: Option<String>,
    existing_api_key: Option<String>,
    mut on_event: impl FnMut(DeployEvent),
) -> Result<InstanceConfig> {
    let cf = CloudflareApi::new(api_token)?;
    let name = instance_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if discovered.site_name.trim().is_empty() {
                discovered.script_name.clone()
            } else {
                discovered.site_name.clone()
            }
        });

    on_event(DeployEvent::Step {
        step: 1,
        total: 2,
        message: format!("Linking '{}' ({})…", name, discovered.base_url),
    });

    // Reuse an already-working API key if upgrading a manually-connected instance
    let mut reusable_key: Option<String> = None;
    if let Some(key) = existing_api_key.filter(|k| !k.trim().is_empty()) {
        let probe_inst = InstanceConfig {
            name: name.clone(),
            base_url: discovered.base_url.clone(),
            api_key: key.clone(),
            cloudflare: None,
        };
        if let Ok(client) = crate::upload::SkaliClient::from_instance(&probe_inst)
            && client.test_connection().await.is_ok()
        {
            on_event(DeployEvent::Log(
                "Existing API key verified — keeping it without creating a duplicate".to_string(),
            ));
            reusable_key = Some(key);
        }
    }

    let api_key = match reusable_key {
        Some(k) => k,
        None => {
            let label = device_api_key_label();
            on_event(DeployEvent::Log(format!(
                "Creating revocable API key '{label}' in D1 ({})…",
                discovered.d1_database_name
            )));
            cf.create_device_api_key(
                &discovered.account_id,
                &discovered.d1_database_id,
                &discovered.admin_email,
                &label,
            )
            .await?
        }
    };

    on_event(DeployEvent::Step {
        step: 2,
        total: 2,
        message: "Rebuilding Cloudflare deployment metadata…".to_string(),
    });

    let instance = InstanceConfig {
        name,
        base_url: discovered.base_url.clone(),
        api_key,
        cloudflare: Some(CloudflareDeploymentMeta {
            account_id: discovered.account_id.clone(),
            script_name: discovered.script_name.clone(),
            d1_database_id: discovered.d1_database_id.clone(),
            d1_database_name: discovered.d1_database_name.clone(),
            r2_bucket_name: discovered.r2_bucket_name.clone(),
            region: String::new(),
            custom_domain: discovered.custom_domain.clone(),
            admin_email: discovered.admin_email.clone(),
            email_from: discovered.email_from.clone(),
            site_name: discovered.site_name.clone(),
            enable_email_binding: discovered.enable_email_binding,
            deployed_web_version: discovered.deployed_web_version.clone(),
            previous_web_version: None,
            current_cf_version_id: discovered.current_cf_version_id.clone(),
            previous_cf_version_id: discovered.previous_cf_version_id.clone(),
        }),
    };

    on_event(DeployEvent::Log(format!(
        "Recovered Worker '{}' (D1: {}, R2: {})",
        discovered.script_name, discovered.d1_database_name, discovered.r2_bucket_name
    )));

    Ok(instance)
}

fn device_api_key_label() -> String {
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .ok()
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|s| s.trim().to_string())
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    match host {
        Some(h) => {
            let short: String = h.chars().take(40).collect();
            format!("Skali App ({short})")
        }
        None => "Skali App (recovered)".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Zero-dependency cryptographic, base64, SQL, and multipart helpers
// ---------------------------------------------------------------------------

pub fn cf_asset_hash(base64_content: &str, extension_without_dot: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(base64_content.as_bytes());
    hasher.update(extension_without_dot.as_bytes());
    let digest = hasher.finalize();
    let hex = bytes_to_hex(&digest);
    hex[..32].to_string()
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    bytes_to_hex(&hasher.finalize())
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn random_hex(len: usize) -> String {
    let mut out = String::with_capacity(len + 32);
    while out.len() < len {
        out.push_str(&Uuid::new_v4().simple().to_string());
    }
    out.truncate(len);
    out
}

fn random_short_id(len: usize) -> String {
    random_hex(len)
}

fn unix_now_sec() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let stripped: String = sql
        .lines()
        .filter(|line| !line.trim_start().starts_with("--"))
        .collect::<Vec<_>>()
        .join("\n");

    let mut stmts = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut chars = stripped.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\'' {
            cur.push(c);
            if in_single && chars.peek() == Some(&'\'') {
                cur.push(chars.next().unwrap());
            } else {
                in_single = !in_single;
            }
        } else if c == ';' && !in_single {
            let trimmed = cur.trim();
            if !trimmed.is_empty() {
                stmts.push(trimmed.to_string());
            }
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        stmts.push(tail.to_string());
    }
    stmts
}

fn parse_sha256sum_for(sums_text: &str, target_filename: &str) -> Option<String> {
    for line in sums_text.lines() {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let fname = parts.next()?.trim_start_matches('*');
        if fname == target_filename || fname.ends_with(&format!("/{target_filename}")) {
            return Some(hash.to_string());
        }
    }
    None
}

fn content_type_for_path(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

struct MultipartBuilder {
    boundary: String,
    body: Vec<u8>,
}

impl MultipartBuilder {
    fn new() -> Self {
        Self {
            boundary: format!("----SkaliBoundary{}", Uuid::new_v4().simple()),
            body: Vec::new(),
        }
    }

    fn add_part(&mut self, name: &str, filename: Option<&str>, content_type: &str, data: &[u8]) {
        self.body.extend_from_slice(b"--");
        self.body.extend_from_slice(self.boundary.as_bytes());
        self.body.extend_from_slice(b"\r\n");
        if let Some(fname) = filename {
            self.body.extend_from_slice(
                format!(
                    "Content-Disposition: form-data; name=\"{name}\"; filename=\"{fname}\"\r\n"
                )
                .as_bytes(),
            );
        } else {
            self.body.extend_from_slice(
                format!("Content-Disposition: form-data; name=\"{name}\"\r\n").as_bytes(),
            );
        }
        self.body
            .extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
        self.body.extend_from_slice(data);
        self.body.extend_from_slice(b"\r\n");
    }

    fn finish(mut self) -> (String, Vec<u8>) {
        self.body.extend_from_slice(b"--");
        self.body.extend_from_slice(self.boundary.as_bytes());
        self.body.extend_from_slice(b"--\r\n");
        (
            format!("multipart/form-data; boundary={}", self.boundary),
            self.body,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn cf_asset_hash_is_32_hex_chars() {
        let b64 = base64_encode(b"<html>hello</html>");
        let h = cf_asset_hash(&b64, "html");
        assert_eq!(h.len(), 32);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn splits_sql_statements_safely() {
        let sql =
            "-- header comment\nCREATE TABLE a (x TEXT DEFAULT 'a;b');\nCREATE INDEX i ON a(x);";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("'a;b'"));
        assert_eq!(stmts[1], "CREATE INDEX i ON a(x)");
    }

    #[test]
    fn parses_web_bundle_zip() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default();
            z.start_file("manifest.json", opts).unwrap();
            z.write_all(br#"{"version":"1.0.0"}"#).unwrap();
            z.start_file("worker/index.js", opts).unwrap();
            z.write_all(b"export default {};").unwrap();
            z.start_file("assets/index.html", opts).unwrap();
            z.write_all(b"<!doctype html>").unwrap();
            z.start_file("migrations/0001_initial.sql", opts).unwrap();
            z.write_all(b"CREATE TABLE t (id TEXT);").unwrap();
            z.finish().unwrap();
        }
        let bundle = parse_web_bundle_zip(&cursor.into_inner()).unwrap();
        assert_eq!(bundle.version, "1.0.0");
        assert_eq!(bundle.assets.len(), 1);
        assert!(bundle.assets.contains_key("/index.html"));
        assert_eq!(bundle.migrations.len(), 1);
    }

    #[test]
    fn deserializes_cloudflare_null_arrays() {
        #[derive(Deserialize)]
        struct Session {
            jwt: String,
            #[serde(default, deserialize_with = "de_vec_or_null")]
            buckets: Vec<Vec<String>>,
        }
        let null_json =
            r#"{"success":true,"errors":null,"result":{"jwt":"cfwau_tok","buckets":null}}"#;
        let env: CfEnvelope<Session> = serde_json::from_str(null_json).unwrap();
        assert!(env.success);
        assert!(env.errors.is_empty());
        let res = env.result.unwrap();
        assert_eq!(res.jwt, "cfwau_tok");
        assert!(res.buckets.is_empty());
    }

    #[test]
    fn parses_skali_worker_settings_bindings_and_ignores_unrelated_workers() {
        let skali_settings = json!({
            "bindings": [
                { "type": "d1", "name": "DB", "id": "84965cc2-212d-4e2c-bece-75b724d4492a" },
                { "type": "r2_bucket", "name": "MEDIA_BUCKET", "bucket_name": "skali-media" },
                { "type": "send_email", "name": "EMAIL" },
                { "type": "plain_text", "name": "APP_URL", "text": "https://video.example.com" },
                { "type": "plain_text", "name": "SITE_NAME", "text": "Studio Demo" },
                { "type": "plain_text", "name": "ADMIN_EMAIL", "text": "admin@example.com" },
                { "type": "plain_text", "name": "EMAIL_FROM", "text": "video@example.com" }
            ]
        });
        let parsed = parse_skali_worker_settings(&skali_settings).unwrap();
        assert_eq!(
            parsed.d1_database_id,
            "84965cc2-212d-4e2c-bece-75b724d4492a"
        );
        assert_eq!(parsed.r2_bucket_name, "skali-media");
        assert!(parsed.enable_email_binding);
        assert_eq!(parsed.app_url.as_deref(), Some("https://video.example.com"));
        assert_eq!(parsed.site_name.as_deref(), Some("Studio Demo"));
        assert_eq!(parsed.admin_email.as_deref(), Some("admin@example.com"));
        assert_eq!(parsed.email_from.as_deref(), Some("video@example.com"));

        // Also supports Cloudflare payloads using `database_id` instead of `id`
        let alt_d1 = json!({
            "bindings": [
                { "type": "d1", "name": "DB", "database_id": "11111111-2222-3333-4444-555555555555" },
                { "type": "r2_bucket", "name": "MEDIA_BUCKET", "bucket_name": "bkt-2" }
            ]
        });
        let parsed_alt = parse_skali_worker_settings(&alt_d1).unwrap();
        assert_eq!(
            parsed_alt.d1_database_id,
            "11111111-2222-3333-4444-555555555555"
        );
        assert!(!parsed_alt.enable_email_binding);

        // Non-Skali static site Worker (e.g. skali-site) must be ignored
        let static_site = json!({
            "bindings": [
                { "type": "assets", "name": "ASSETS" }
            ]
        });
        assert!(parse_skali_worker_settings(&static_site).is_none());
    }

    #[test]
    fn reconstructs_metadata_for_custom_domain_wrangler_and_workers_dev() {
        let d1_names = HashMap::from([("db-uuid-1".to_string(), "skali-db".to_string())]);
        let parsed = ParsedSkaliBindings {
            d1_database_id: "db-uuid-1".into(),
            r2_bucket_name: "skali-media".into(),
            enable_email_binding: true,
            app_url: Some("https://video.example.com".into()),
            site_name: Some("Cinema".into()),
            admin_email: Some("me@example.com".into()),
            email_from: Some("custom@example.com".into()),
        };
        let versions = vec![
            "ver-3".to_string(),
            "ver-3".to_string(),
            "ver-2".to_string(),
            "ver-1".to_string(),
        ];

        // 1. Custom Domain attached via Cloudflare Workers Domains
        let domains = vec![CfWorkerDomain {
            hostname: "video.example.com".into(),
            service: "skali".into(),
            zone_id: Some("zone-1".into()),
        }];
        let custom = reconstruct_discovered_instance(
            "acc-1",
            "My Account",
            "skali",
            &parsed,
            &domains,
            Some("myaccount"),
            &d1_names,
            &versions,
        )
        .unwrap();
        assert_eq!(custom.base_url, "https://video.example.com");
        assert_eq!(custom.custom_domain.as_deref(), Some("video.example.com"));
        assert_eq!(custom.d1_database_name, "skali-db");
        assert_eq!(custom.email_from.as_deref(), Some("custom@example.com"));
        assert_eq!(custom.current_cf_version_id.as_deref(), Some("ver-3"));
        assert_eq!(custom.previous_cf_version_id.as_deref(), Some("ver-2"));

        // 2. Manual Wrangler deploy using Worker Route (no Workers Domain entry, APP_URL set)
        let wrangler = reconstruct_discovered_instance(
            "acc-1",
            "My Account",
            "skali",
            &parsed,
            &[],
            Some("myaccount"),
            &d1_names,
            &versions,
        )
        .unwrap();
        assert_eq!(wrangler.base_url, "https://video.example.com");
        assert_eq!(wrangler.custom_domain.as_deref(), Some("video.example.com"));

        // 3. Free *.workers.dev fallback when APP_URL is localhost or missing
        let workers_dev_bindings = ParsedSkaliBindings {
            app_url: Some("http://localhost:5173".into()),
            ..parsed
        };
        let dev = reconstruct_discovered_instance(
            "acc-1",
            "My Account",
            "skali-demo",
            &workers_dev_bindings,
            &[],
            Some("myaccount"),
            &HashMap::new(),
            &["ver-1".to_string()],
        )
        .unwrap();
        assert_eq!(dev.base_url, "https://skali-demo.myaccount.workers.dev");
        assert!(dev.custom_domain.is_none());
        assert_eq!(dev.d1_database_name, "skali-demo-db");
        assert_eq!(dev.current_cf_version_id.as_deref(), Some("ver-1"));
        assert!(dev.previous_cf_version_id.is_none());
    }

    #[test]
    fn normalizes_instance_urls_consistently() {
        assert_eq!(
            normalize_instance_url("  https://Video.Example.COM/// "),
            "https://video.example.com"
        );
    }
}
