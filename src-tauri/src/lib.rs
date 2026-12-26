mod hc_client;
mod usage;
mod shell;
mod pty;
mod hc;
mod files;
mod fs;
mod guard;
mod vcs;
mod search;
mod clipboard;
mod machines;
mod sandbox;
mod docker;
mod config;
mod herdr;
mod app;

use shell::*;
use pty::*;
use hc::*;
use files::*;
use fs::*;
use vcs::*;
use search::*;
use clipboard::*;
use machines::*;
use sandbox::*;
use docker::*;
use config::*;
use herdr::*;
use app::*;
#[cfg(test)]
mod tests;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use hc_client::{encode_resize, normalize_terminal_list, HcClient, HcConn, KIND_DATA, KIND_RESIZE};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

static NEXT_PTY_GEN: AtomicU64 = AtomicU64::new(1);
static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
static RELAUNCHING: AtomicBool = AtomicBool::new(false);
static LAST_PTY_INPUT_MS: AtomicU64 = AtomicU64::new(0);
static GLOBAL_HC_CLIENT: OnceLock<HcClient> = OnceLock::new();
static GLOBAL_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

const PTY_COALESCE_INTERACTIVE: Duration = Duration::from_millis(8);
const PTY_COALESCE_STREAMING: Duration = Duration::from_millis(33);
const PTY_INTERACTIVE_WINDOW_MS: u64 = 250;
const PTY_FLUSH_BYTES: usize = 65536;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    run_sandbox_argument();
    let raw_exe = std::env::current_exe().unwrap_or_default();
    let exe_str = raw_exe.to_string_lossy();
    let exe_path = PathBuf::from(exe_str.strip_suffix(" (deleted)").unwrap_or(&exe_str));
    let (exe_path, _) = own_exe(exe_path, |k| std::env::var_os(k));
    let initial_sig = binary_file_sig(&exe_path)
        .map(|(s, _, _)| s)
        .unwrap_or_default();

    let hc_client = HcClient::new();
    let _ = GLOBAL_HC_CLIENT.set(hc_client.clone());

    tauri::Builder::default()
        .setup(|app| {
            let _ = GLOBAL_APP_HANDLE.set(app.handle().clone());
            #[cfg(target_os = "linux")]
            for window in tauri::Manager::webview_windows(app).values() {
                no_pinch_zoom(window);
            }
            Ok(())
        })
        .manage(PtyManager(Arc::new(Mutex::new(HashMap::new()))))
        .manage(hc_client)
        .manage(BinaryWatchState {
            exe_path,
            initial_sig,
        })
        .invoke_handler(tauri::generate_handler![
            docker_ps,
            docker_gone_after_stop,
            docker_action,
            hc_ls,
            hc_machines,
            hc_new_terminal,
            hc_kill,
            hc_interrupt,
            hc_live_cwd,
            hc_busy,
            hc_foreground,
            hc_terminal_keep,
            ssh_config_hosts,
            known_agents,
            subscription_usage,
            notify_desktop,
            hc_info,
            hc_server_action,
            hc_update_cli,
            hc_installed,
            hc_install_command,
            hc_install,
            hc_machine_add,
            hc_machine_remove,
            hc_machine_rename,
            hc_machine_update,
            hc_machine_reconnect,
            open_external_url,
            hc_herdr_spaces,
            hc_herdr_sync_space,
            workbench_load_file,
            tmux_conf,
            workbench_save_file,
            workbench_binary_changed,
            workbench_relaunch,
            sash_exe_path,
            sash_perf_stats,
            pty_open,
            pty_write,
            pty_resize,
            pty_close,
            file_stat,
            file_read_b64,
            file_read_text,
            fs_write,
            fs_mkdir,
            fs_pwd,
            fs_touch,
            fs_mktemp,
            sandbox_available,
            sandbox_create,
            sandbox_remove,
            memory_sync,
            fs_rm,
            fs_mv,
            file_download,
            pick_local_paths,
            file_upload,
            repo_status,
            repo_original_file,
            repo_file_at,
            repo_stage,
            repo_discard,
            repo_commit,
            repo_sync,
            repo_commit_lines,
            repo_log,
            repo_commit_files,
            repo_discover,
            repo_branches,
            repo_switch,
            repo_worktrees,
            repo_worktree_add,
            repo_worktree_remove,
            find_files,
            search_files,
            frequent_dirs,
            search_text,
            latex_index,
            list_dir,
            list_dirs,
            get_home,
            list_user_extensions,
            clipboard_read_for_terminal,
            save_temp_image,
            clipboard_write,
            clipboard_write_image,
        ])
        .run(tauri::generate_context!())
        .expect("error while running sash");
}
