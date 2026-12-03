use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tracing_subscriber::fmt::MakeWriter;

const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB simple cap
const MAX_RING_LINES: usize = 120;

static FILE_LOG_ENABLED: OnceLock<Arc<AtomicBool>> = OnceLock::new();
static RECENT_LINES: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();

fn ring() -> &'static Mutex<VecDeque<String>> {
    RECENT_LINES.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_RING_LINES)))
}

/// Returns recent sanitized log lines kept in memory for 1-click bug reports.
pub fn recent_logs_sanitized() -> String {
    let raw = if let Ok(guard) = ring().lock() {
        guard.iter().cloned().collect::<Vec<_>>().join("\n")
    } else {
        String::new()
    };
    skali_core::updates::sanitize_diagnostics(&raw)
}

/// Appends a user-visible deploy/update log line into the in-memory ring buffer.
pub fn push_diagnostic_line(line: &str) {
    if let Ok(mut guard) = ring().lock() {
        if guard.len() >= MAX_RING_LINES {
            guard.pop_front();
        }
        guard.push_back(
            skali_core::updates::sanitize_diagnostics(line)
                .trim_end()
                .to_string(),
        );
    }
}

/// Initializes `tracing_subscriber` with stdout/stderr output by default,
/// plus optional live-toggleable file logging (zero disk writes unless enabled).
pub fn init(initial_file_logging: bool, log_file: Option<PathBuf>) {
    let enabled = Arc::new(AtomicBool::new(initial_file_logging));
    let _ = FILE_LOG_ENABLED.set(Arc::clone(&enabled));

    let writer = TeeMakeWriter {
        enabled,
        file_path: log_file,
        file_lock: Arc::new(Mutex::new(())),
    };

    let env_filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        tracing_subscriber::EnvFilter::new("skali_desktop=debug,skali_core=debug,warn")
    });

    let _ = tracing_subscriber::fmt()
        .with_env_filter(env_filter)
        .with_ansi(false)
        .with_writer(writer)
        .try_init();
}

/// Toggles file logging immediately without requiring an app restart.
pub fn set_file_logging(enabled: bool) {
    if let Some(flag) = FILE_LOG_ENABLED.get() {
        flag.store(enabled, Ordering::Relaxed);
    }
    if enabled {
        tracing::info!("Debug file logging enabled");
    }
}

#[derive(Clone)]
struct TeeMakeWriter {
    enabled: Arc<AtomicBool>,
    file_path: Option<PathBuf>,
    file_lock: Arc<Mutex<()>>,
}

impl<'a> MakeWriter<'a> for TeeMakeWriter {
    type Writer = TeeWriter;

    fn make_writer(&'a self) -> Self::Writer {
        TeeWriter {
            stderr: io::stderr(),
            file_enabled: self.enabled.load(Ordering::Relaxed),
            file_path: self.file_path.clone(),
            file_lock: Arc::clone(&self.file_lock),
        }
    }
}

struct TeeWriter {
    stderr: io::Stderr,
    file_enabled: bool,
    file_path: Option<PathBuf>,
    file_lock: Arc<Mutex<()>>,
}

impl Write for TeeWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = self.stderr.write_all(buf);
        if let Ok(text) = std::str::from_utf8(buf)
            && let Ok(mut guard) = ring().lock()
        {
            for line in text.lines() {
                if !line.trim().is_empty() {
                    if guard.len() >= MAX_RING_LINES {
                        guard.pop_front();
                    }
                    guard.push_back(line.to_string());
                }
            }
        }
        if self.file_enabled
            && let Some(path) = &self.file_path
            && let Ok(_guard) = self.file_lock.lock()
        {
            append_capped(path, buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        let _ = self.stderr.flush();
        Ok(())
    }
}

fn append_capped(path: &PathBuf, data: &[u8]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(path)
        && meta.len() > MAX_LOG_FILE_BYTES
    {
        let backup = path.with_extension("log.prev");
        let _ = fs::rename(path, backup);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(data);
    }
}
