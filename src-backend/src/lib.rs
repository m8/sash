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
mod rpc;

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
pub(crate) use rpc::EventSink;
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
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

static NEXT_PTY_GEN: AtomicU64 = AtomicU64::new(1);
static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
static LAST_PTY_INPUT_MS: AtomicU64 = AtomicU64::new(0);
static GLOBAL_HC_CLIENT: OnceLock<HcClient> = OnceLock::new();
static GLOBAL_EVENTS: OnceLock<EventSink> = OnceLock::new();

const PTY_COALESCE_INTERACTIVE: Duration = Duration::from_millis(4);
const PTY_COALESCE_STREAMING: Duration = Duration::from_millis(16);
const PTY_INTERACTIVE_WINDOW_MS: u64 = 250;
const PTY_FLUSH_BYTES: usize = 65536;

pub fn run() {
    run_sandbox_argument();
    let raw_exe = std::env::current_exe().unwrap_or_default();
    let exe_str = raw_exe.to_string_lossy();
    let clean_backend = PathBuf::from(exe_str.strip_suffix(" (deleted)").unwrap_or(&exe_str));
    let (backend_path, _) = own_exe(clean_backend, |k| std::env::var_os(k));

    let app_exe_path = std::env::var_os("SASH_APP_EXE")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| backend_path.clone());
    let initial_sig = binary_file_sig(&backend_path)
        .map(|(s, _, _)| s)
        .unwrap_or_default();

    let hc_client = HcClient::new();
    let _ = GLOBAL_HC_CLIENT.set(hc_client.clone());

    let watch = Arc::new(BinaryWatchState {
        exe_path: app_exe_path,
        backend_path,
        initial_sig,
    });
    let pty_mgr = PtyManager(Arc::new(Mutex::new(HashMap::new())));

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build tokio runtime");

    rpc::run_server(pty_mgr, hc_client, watch, rt);
}
