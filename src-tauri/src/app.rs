//! The app itself: binary watch, relaunch, performance stats, notifications, memory sync, usage.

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
#[tauri::command]
pub(crate) async fn memory_sync(dir: String, machine: Option<String>) -> Result<String, String> {
    validate_memory_dir(&dir)?;
    blocking(move || {
        let script = r#""$2/agent-mem" sync >/dev/null 2>&1; cat -- "$2/.git/last-sync" 2>/dev/null || echo "0 error never synced""#;
        run_shell_at("/", machine.as_deref(), script, &[&dir]).map(|s| s.trim().to_string())
    }).await
}

/// A pinch on the touchpad zooms the whole page in WebKitGTK. Then the window buttons and the bottom rows are
/// outside the window. WebKit has no setting for it, so its gesture stops getting events.
#[cfg(target_os = "linux")]
pub(crate) fn no_pinch_zoom(window: &tauri::WebviewWindow) {
    use gtk::glib::translate::from_glib_none;
    use gtk::prelude::*;
    let _ = window.with_webview(|webview| {
        let view = webview.inner();
        // SAFETY: WebKit stores its GtkGestureZoom, a GObject, under this name, and it lives as long as the view.
        let gesture: Option<gtk::GestureZoom> = unsafe {
            view.data::<gtk::ffi::GtkGestureZoom>("wk-view-zoom-gesture").map(|g| from_glib_none(g.as_ptr()))
        };
        match gesture {
            Some(g) => g.set_propagation_phase(gtk::PropagationPhase::None),
            None => eprintln!("sash: no zoom gesture in this WebKit; a pinch may zoom the page"),
        }
    });
}

pub(crate) struct BinaryWatchState {
    pub(crate) exe_path: PathBuf,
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

#[tauri::command]
pub(crate) fn workbench_binary_changed(watch: State<'_, BinaryWatchState>) -> bool {
    if watch.initial_sig.is_empty() {
        return false;
    }
    let Some((sig, len, mtime_ms)) = binary_file_sig(&watch.exe_path) else {
        return false;
    };
    if sig == watch.initial_sig || len < 1_000_000 {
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
#[tauri::command]
pub(crate) fn sash_exe_path(watch: State<'_, BinaryWatchState>) -> String {
    watch.exe_path.to_string_lossy().into_owned()
}

#[tauri::command]
pub(crate) fn workbench_relaunch(
    app: AppHandle,
    watch: State<'_, BinaryWatchState>,
    mgr: State<'_, PtyManager>,
) -> Result<(), String> {
    if RELAUNCHING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    if !watch.exe_path.is_file() {
        RELAUNCHING.store(false, Ordering::SeqCst);
        return Err(format!("binary not found at {}", watch.exe_path.display()));
    }
    // Detach/reap local PTY children cleanly before relaunching
    if let Ok(mut map) = mgr.0.lock() {
        for (_, sess) in map.drain() {
            reap_pty_session(sess);
        }
    }
    let extra_args: Vec<_> = std::env::args_os().skip(1).collect();
    if let Err(e) = program(&watch.exe_path)
        .args(extra_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        RELAUNCHING.store(false, Ordering::SeqCst);
        return Err(format!("failed to relaunch sash: {e}"));
    }
    app.exit(0);
    Ok(())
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
        let my_pid = std::process::id();
        let self_status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let rss_kb = parse_proc_status_field(&self_status, "VmRSS:");
        let threads = parse_proc_status_field(&self_status, "Threads:") as usize;
        let open_fds = std::fs::read_dir("/proc/self/fd")
            .map(|d| d.count())
            .unwrap_or(0);

        // Sum RSS of direct WebKitGTK helper children (WebKitWebProcess / WebKitNetworkProcess)
        let mut webkit_rss_kb: u64 = 0;
        let mut webkit_procs: usize = 0;
        if let Ok(entries) = std::fs::read_dir("/proc") {
            for ent in entries.flatten() {
                let fname = ent.file_name();
                let Some(pid_str) = fname.to_str() else { continue };
                if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
                    continue;
                }
                let status_path = ent.path().join("status");
                let Ok(st) = std::fs::read_to_string(status_path) else {
                    continue;
                };
                if parse_proc_status_field(&st, "PPid:") as u32 != my_pid {
                    continue;
                }
                let is_webkit = st
                    .lines()
                    .find_map(|l| l.strip_prefix("Name:"))
                    .map(|n| n.trim().contains("WebKit"))
                    .unwrap_or(false);
                if is_webkit {
                    webkit_procs += 1;
                    webkit_rss_kb += parse_proc_status_field(&st, "VmRSS:");
                }
            }
        }

        SashPerfStats {
            rss_kb,
            webkit_rss_kb,
            webkit_procs,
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

#[tauri::command]
pub(crate) async fn subscription_usage() -> Result<usage::SubscriptionUsageReport, String> {
    tauri::async_runtime::spawn_blocking(usage::collect_subscription_usage)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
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

#[tauri::command]
pub(crate) async fn sash_perf_stats(mgr: State<'_, PtyManager>) -> Result<SashPerfStats, String> {
    let active_ptys = mgr.0.lock().map(|m| m.len()).unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || collect_perf_stats(active_ptys))
        .await
        .map_err(|e| e.to_string())
}
