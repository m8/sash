//! The app itself: binary watch, performance stats, notifications, memory sync, usage.

use super::*;

/// The shared agent memory folder must be an absolute path without `..` (it ends up in argv).
pub(crate) fn validate_memory_dir(dir: &str) -> Result<(), String> {
    validate_non_flag(dir, "memory folder")?;
    if !dir.starts_with('/') || dir.split('/').any(|c| c == "..") {
        return Err("invalid memory folder".into());
    }
    Ok(())
}

/// Syncs the shared agent memory (`<dir>/agent-mem sync`: git commit, pull, push) on a machine.
/// Returns the `.git/last-sync` line: "<epoch> ok" or "<epoch> error <reason>".
pub(crate) async fn memory_sync(dir: String, machine: Option<String>) -> Result<String, String> {
    validate_memory_dir(&dir)?;
    blocking(move || {
        let script = r#""$2/agent-mem" sync >/dev/null 2>&1; cat -- "$2/.git/last-sync" 2>/dev/null || echo "0 error never synced""#;
        run_shell_at("/", machine.as_deref(), script, &[&dir]).map(|s| s.trim().to_string())
    }).await
}

pub(crate) struct BinaryWatchState {
    pub(crate) exe_path: PathBuf,
    pub(crate) backend_path: PathBuf,
    pub(crate) initial_sig: String,
}

pub(crate) fn binary_file_sig(path: &PathBuf) -> Option<(String, u64, u128)> {
    let meta = std::fs::metadata(path).ok()?;
    let len = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    #[cfg(unix)]
    let ino = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let ino: u64 = 0;
    Some((format!("{ino}:{mtime_ms}:{len}"), len, mtime_ms))
}

pub(crate) fn workbench_binary_changed(watch: &BinaryWatchState) -> bool {
    if watch.initial_sig.is_empty() {
        return false;
    }
    let Some((sig, len, mtime_ms)) = binary_file_sig(&watch.backend_path) else {
        return false;
    };
    if sig == watch.initial_sig || len < 100_000 {
        return false;
    }
    // Wait until the file hasn't been written to for >= 1.2s so we never relaunch mid-link.
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    now_ms.saturating_sub(mtime_ms) >= 1200
}

/// Where this Sash runs from; the update command depends on it.
pub(crate) fn sash_exe_path(watch: &BinaryWatchState) -> String {
    watch.exe_path.to_string_lossy().into_owned()
}

#[derive(Serialize)]
pub(crate) struct SashPerfStats {
    pub(crate) rss_kb: u64,
    pub(crate) webkit_rss_kb: u64,
    pub(crate) webkit_procs: usize,
    pub(crate) open_fds: usize,
    pub(crate) threads: usize,
    pub(crate) active_ptys: usize,
}

#[cfg(target_os = "linux")]
pub(crate) fn parse_proc_status_field(raw: &str, key: &str) -> u64 {
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix(key) {
            return rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    0
}

pub(crate) fn collect_perf_stats(active_ptys: usize) -> SashPerfStats {
    #[cfg(target_os = "linux")]
    {
        let self_status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let rss_kb = parse_proc_status_field(&self_status, "VmRSS:");
        let threads = parse_proc_status_field(&self_status, "Threads:") as usize;
        let open_fds = std::fs::read_dir("/proc/self/fd")
            .map(|d| d.count())
            .unwrap_or(0);

        SashPerfStats {
            rss_kb,
            webkit_rss_kb: 0,
            webkit_procs: 0,
            open_fds,
            threads,
            active_ptys,
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        SashPerfStats {
            rss_kb: 0,
            webkit_rss_kb: 0,
            webkit_procs: 0,
            open_fds: 0,
            threads: 0,
            active_ptys,
        }
    }
}

pub(crate) async fn subscription_usage() -> Result<usage::SubscriptionUsageReport, String> {
    tokio::task::spawn_blocking(usage::collect_subscription_usage)
        .await
        .map_err(|e| e.to_string())
}

pub(crate) async fn notify_desktop(title: String, body: String) -> Result<(), String> {
    let t = title.trim().to_string();
    if t.is_empty() || t.chars().any(|c| c.is_control()) {
        return Err("invalid notification title".into());
    }
    let b: String = body
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(240)
        .collect();
    blocking(move || {
        #[cfg(target_os = "linux")]
        {
            let _ = program("notify-send")
                .args(["-a", "Sash", "--", &t, &b])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
        Ok(())
    }).await
}

pub(crate) async fn sash_perf_stats(mgr: &PtyManager) -> Result<SashPerfStats, String> {
    let active_ptys = mgr.0.lock().map(|m| m.len()).unwrap_or(0);
    tokio::task::spawn_blocking(move || collect_perf_stats(active_ptys))
        .await
        .map_err(|e| e.to_string())
}
