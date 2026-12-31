//! Framed binary stdio RPC & PTY streaming server for Electron main process.
//!
//! Frame format (identical 9-byte header to hc_client):
//!   [id: u32 LE][kind: u8][len: u32 LE][payload: len bytes]
//!
//! Client -> Backend (stdin):
//!   IN_RPC (1):       id = req_id, payload = UTF-8 JSON {"cmd": "...", "args": {...}}
//!   IN_PTY_WRITE (2): id = 0,      payload = [id_len: u16 LE][pane_id UTF-8][raw bytes]
//!   IN_PTY_RESIZE(3): id = 0,      payload = [cols: u16 LE][rows: u16 LE][pane_id UTF-8]
//!   IN_SHUTDOWN (4):  id = 0,      payload = empty
//!
//! Backend -> Client (stdout):
//!   OUT_RPC_OK (1):   id = req_id, payload = UTF-8 JSON result
//!   OUT_RPC_ERR (2):  id = req_id, payload = UTF-8 error message
//!   OUT_EVENT (3):    id = 0,      payload = UTF-8 JSON {"event": "...", "payload": ...}
//!   OUT_PTY_DATA (4): id = 0,      payload = [id_len: u16 LE][pane_id UTF-8][raw bytes]
//!   OUT_READY (5):    id = 0,      payload = empty

use super::*;
use serde::Deserialize;
use std::io::BufWriter;

pub(crate) const IN_RPC: u8 = 1;
pub(crate) const IN_PTY_WRITE: u8 = 2;
pub(crate) const IN_PTY_RESIZE: u8 = 3;
pub(crate) const IN_SHUTDOWN: u8 = 4;

pub(crate) const OUT_RPC_OK: u8 = 1;
pub(crate) const OUT_RPC_ERR: u8 = 2;
pub(crate) const OUT_EVENT: u8 = 3;
pub(crate) const OUT_PTY_DATA: u8 = 4;
pub(crate) const OUT_READY: u8 = 5;

const MAX_RPC_FRAME_LEN: usize = 64 * 1024 * 1024;

pub(crate) struct OutFrame {
    pub(crate) id: u32,
    pub(crate) kind: u8,
    pub(crate) payload: Vec<u8>,
}

#[derive(Clone)]
pub(crate) struct EventSink {
    tx: Option<mpsc::SyncSender<OutFrame>>,
}

impl EventSink {
    pub(crate) fn new(tx: mpsc::SyncSender<OutFrame>) -> Self {
        Self { tx: Some(tx) }
    }

    #[allow(dead_code)]
    pub(crate) fn noop() -> Self {
        Self { tx: None }
    }

    pub(crate) fn send_frame(&self, id: u32, kind: u8, payload: Vec<u8>) {
        if let Some(ref tx) = self.tx {
            let _ = tx.send(OutFrame { id, kind, payload });
        }
    }

    pub(crate) fn emit<T: Serialize>(&self, event: &str, payload: T) {
        if let Ok(bytes) = serde_json::to_vec(&serde_json::json!({
            "event": event,
            "payload": payload,
        })) {
            self.send_frame(0, OUT_EVENT, bytes);
        }
    }

    pub(crate) fn send_pty_data(&self, id: &str, data: Vec<u8>) {
        let payload = encode_pty_payload(id, &data);
        self.send_frame(0, OUT_PTY_DATA, payload);
    }
}

pub(crate) fn encode_pty_payload(pane_id: &str, data: &[u8]) -> Vec<u8> {
    let id_bytes = pane_id.as_bytes();
    let id_len = id_bytes.len().min(u16::MAX as usize) as u16;
    let mut out = Vec::with_capacity(2 + id_len as usize + data.len());
    out.extend_from_slice(&id_len.to_le_bytes());
    out.extend_from_slice(&id_bytes[..id_len as usize]);
    out.extend_from_slice(data);
    out
}

pub(crate) fn decode_pty_payload(payload: &[u8]) -> Option<(String, &[u8])> {
    if payload.len() < 2 {
        return None;
    }
    let id_len = u16::from_le_bytes([payload[0], payload[1]]) as usize;
    if payload.len() < 2 + id_len {
        return None;
    }
    let pane_id = std::str::from_utf8(&payload[2..2 + id_len]).ok()?.to_string();
    Some((pane_id, &payload[2 + id_len..]))
}

pub(crate) fn decode_pty_resize_payload(payload: &[u8]) -> Option<(u16, u16, String)> {
    if payload.len() < 4 {
        return None;
    }
    let cols = u16::from_le_bytes([payload[0], payload[1]]);
    let rows = u16::from_le_bytes([payload[2], payload[3]]);
    let pane_id = std::str::from_utf8(&payload[4..]).ok()?.to_string();
    Some((cols, rows, pane_id))
}

pub(crate) fn write_rpc_frame<W: Write>(writer: &mut W, id: u32, kind: u8, payload: &[u8]) -> std::io::Result<()> {
    let mut hdr = [0u8; 9];
    hdr[0..4].copy_from_slice(&id.to_le_bytes());
    hdr[4] = kind;
    hdr[5..9].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    writer.write_all(&hdr)?;
    if !payload.is_empty() {
        writer.write_all(payload)?;
    }
    Ok(())
}

pub(crate) fn read_rpc_frame<R: Read>(reader: &mut R) -> std::io::Result<(u32, u8, Vec<u8>)> {
    let mut hdr = [0u8; 9];
    reader.read_exact(&mut hdr)?;
    let id = u32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
    let kind = hdr[4];
    let len = u32::from_le_bytes([hdr[5], hdr[6], hdr[7], hdr[8]]) as usize;
    if len > MAX_RPC_FRAME_LEN {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("rpc frame too large: {len}"),
        ));
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload)?;
    }
    Ok((id, kind, payload))
}

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) events: EventSink,
    pub(crate) pty: PtyManager,
    pub(crate) hc: HcClient,
    pub(crate) watch: Arc<BinaryWatchState>,
}

enum PtyInputMsg {
    Write { id: String, bytes: Vec<u8> },
    Resize { id: String, cols: u16, rows: u16 },
}

#[derive(Deserialize)]
struct RpcRequest {
    cmd: String,
    #[serde(default)]
    args: Value,
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> Result<T, String> {
    let v = if args.is_null() { serde_json::json!({}) } else { args };
    serde_json::from_value(v).map_err(|e| format!("invalid arguments: {e}"))
}

fn to_json<T: Serialize>(res: Result<T, String>) -> Result<Value, String> {
    res.and_then(|v| serde_json::to_value(v).map_err(|e| e.to_string()))
}

pub(crate) async fn dispatch(cmd: &str, args: Value, state: &AppState) -> Result<Value, String> {
    match cmd {
        // --- docker ---
        "docker_ps" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(docker_ps(a.machine).await)
        }
        "docker_gone_after_stop" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(docker_gone_after_stop(a.name, a.machine).await)
        }
        "docker_action" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { action: String, name: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(docker_action(a.action, a.name, a.machine).await)
        }

        // --- hc ---
        "hc_ls" => to_json(hc_ls(state.events.clone(), &state.hc).await),
        "hc_machines" => to_json(hc_machines(state.events.clone(), &state.hc).await),
        "hc_new_terminal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                #[serde(default)] machine: Option<String>,
                #[serde(default)] cwd: Option<String>,
                #[serde(default)] argv: Option<Vec<String>>,
            }
            let a: A = parse_args(args)?;
            to_json(hc_new_terminal(a.machine, a.cwd, a.argv).await)
        }
        "hc_kill" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String }
            let a: A = parse_args(args)?;
            to_json(hc_kill(a.address, state.events.clone(), &state.hc).await)
        }
        "hc_interrupt" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String }
            let a: A = parse_args(args)?;
            to_json(hc_interrupt(a.address, state.events.clone(), &state.hc).await)
        }
        "hc_live_cwd" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String }
            let a: A = parse_args(args)?;
            to_json(hc_live_cwd(a.address, state.events.clone(), &state.hc).await)
        }
        "hc_busy" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String }
            let a: A = parse_args(args)?;
            to_json(hc_busy(a.address, state.events.clone(), &state.hc).await)
        }
        "hc_foreground" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String }
            let a: A = parse_args(args)?;
            to_json(hc_foreground(a.address, state.events.clone(), &state.hc).await)
        }
        "hc_terminal_keep" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { address: String, keep: bool }
            let a: A = parse_args(args)?;
            to_json(hc_terminal_keep(state.events.clone(), &state.hc, a.address, a.keep).await)
        }
        "ssh_config_hosts" => to_json(ssh_config_hosts().await),
        "known_agents" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(known_agents(state.events.clone(), &state.hc, a.machine).await)
        }
        "subscription_usage" => to_json(subscription_usage().await),
        "notify_desktop" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { title: String, body: String }
            let a: A = parse_args(args)?;
            to_json(notify_desktop(a.title, a.body).await)
        }
        "hc_info" => to_json(hc_info().await),
        "hc_server_action" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { action: String }
            let a: A = parse_args(args)?;
            to_json(hc_server_action(a.action, &state.hc).await)
        }
        "hc_update_cli" => to_json(hc_update_cli().await),
        "hc_installed" => to_json(hc_installed().await),
        "hc_install_command" => to_json(Ok(hc_install_command())),
        "hc_install" => to_json(hc_install().await),

        // --- machines ---
        "hc_machine_add" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                target: String,
                #[serde(default)] name: Option<String>,
                #[serde(default)] via: Option<String>,
                #[serde(default)] install: bool,
                #[serde(default)] temp: bool,
            }
            let a: A = parse_args(args)?;
            to_json(hc_machine_add(a.target, a.name, a.via, a.install, a.temp).await)
        }
        "hc_machine_remove" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String }
            let a: A = parse_args(args)?;
            to_json(hc_machine_remove(a.name).await)
        }
        "hc_machine_rename" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { old_name: String, new_name: String }
            let a: A = parse_args(args)?;
            to_json(hc_machine_rename(a.old_name, a.new_name).await)
        }
        "hc_machine_update" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String }
            let a: A = parse_args(args)?;
            to_json(hc_machine_update(a.name).await)
        }
        "hc_machine_reconnect" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { machine: String, auto_open: bool, manual: bool }
            let a: A = parse_args(args)?;
            to_json(hc_machine_reconnect(state.events.clone(), &state.hc, a.machine, a.auto_open, a.manual).await)
        }
        "open_external_url" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { url: String }
            let a: A = parse_args(args)?;
            to_json(open_external_url(a.url).await)
        }

        // --- herdr ---
        "hc_herdr_spaces" => to_json(hc_herdr_spaces().await),
        "hc_herdr_sync_space" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                action: String,
                #[serde(default)] machine: Option<String>,
                herdr_id: String,
                name: String,
                folder: String,
            }
            let a: A = parse_args(args)?;
            to_json(hc_herdr_sync_space(a.action, a.machine, a.herdr_id, a.name, a.folder).await)
        }

        // --- config & app ---
        "workbench_load_file" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String }
            let a: A = parse_args(args)?;
            to_json(workbench_load_file(a.name).await)
        }
        "tmux_conf" => to_json(tmux_conf().await),
        "workbench_save_file" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String, content: String }
            let a: A = parse_args(args)?;
            to_json(workbench_save_file(a.name, a.content).await)
        }
        "workbench_binary_changed" => to_json(Ok(workbench_binary_changed(&state.watch))),
        "sash_exe_path" => to_json(Ok(sash_exe_path(&state.watch))),
        "sash_perf_stats" => to_json(sash_perf_stats(&state.pty).await),
        "memory_sync" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { dir: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(memory_sync(a.dir, a.machine).await)
        }

        // --- pty ---
        "pty_open" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                id: String,
                #[serde(default)] address: Option<String>,
                #[serde(default)] cwd: Option<String>,
                cols: u16,
                rows: u16,
            }
            let a: A = parse_args(args)?;
            to_json(pty_open(a.id, a.address, a.cwd, a.cols, a.rows, state.events.clone(), &state.pty, &state.hc).await)
        }
        "pty_write" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { id: String, data_b64: String }
            let a: A = parse_args(args)?;
            to_json(pty_write(a.id, a.data_b64, &state.pty).await)
        }
        "pty_resize" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { id: String, cols: u16, rows: u16 }
            let a: A = parse_args(args)?;
            to_json(pty_resize(a.id, a.cols, a.rows, &state.pty).await)
        }
        "pty_close" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { id: String }
            let a: A = parse_args(args)?;
            to_json(pty_close(a.id, &state.pty).await)
        }

        // --- files & fs ---
        "file_stat" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(file_stat(a.path, a.machine).await)
        }
        "file_read_b64" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(file_read_b64(a.path, a.machine).await)
        }
        "file_read_text" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(file_read_text(a.path, a.machine).await)
        }
        "fs_write" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, content: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_write(a.path, a.content, a.machine).await)
        }
        "fs_mkdir" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_mkdir(a.path, a.machine).await)
        }
        "fs_pwd" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_pwd(a.path, a.machine).await)
        }
        "fs_touch" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_touch(a.path, a.machine).await)
        }
        "fs_mktemp" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_mktemp(a.machine).await)
        }
        "fs_rm" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                path: String,
                #[serde(default)] delete_forever: Option<bool>,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(fs_rm(a.path, a.delete_forever, a.machine).await)
        }
        "fs_mv" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { from: String, to: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(fs_mv(a.from, a.to, a.machine).await)
        }
        "file_download" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                path: String,
                #[serde(default)] machine: Option<String>,
                #[serde(default)] dest_dir: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(file_download(a.path, a.machine, a.dest_dir).await)
        }
        "pick_local_paths" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { #[serde(default)] directory: Option<bool> }
            let a: A = parse_args(args)?;
            to_json(pick_local_paths(a.directory).await)
        }
        "file_upload" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                local_paths: Vec<String>,
                dest_dir: String,
                overwrite: bool,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(file_upload(a.local_paths, a.dest_dir, a.overwrite, a.machine).await)
        }
        "list_dir" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                path: String,
                #[serde(default)] machine: Option<String>,
                #[serde(default)] newest_first: Option<bool>,
            }
            let a: A = parse_args(args)?;
            to_json(list_dir(a.path, a.machine, a.newest_first).await)
        }
        "list_dirs" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                paths: Vec<String>,
                limit: u32,
                #[serde(default)] machine: Option<String>,
                #[serde(default)] newest_first: Option<bool>,
            }
            let a: A = parse_args(args)?;
            to_json(list_dirs(a.paths, a.limit, a.machine, a.newest_first).await)
        }
        "get_home" => to_json(Ok(get_home())),
        "list_user_extensions" => to_json(list_user_extensions().await),

        // --- sandbox ---
        "sandbox_available" => to_json(sandbox_available().await),
        "sandbox_create" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { path: String }
            let a: A = parse_args(args)?;
            to_json(sandbox_create(a.path, &state.watch).await)
        }
        "sandbox_remove" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { name: String, machine: String }
            let a: A = parse_args(args)?;
            to_json(sandbox_remove(a.name, a.machine).await)
        }

        // --- vcs ---
        "repo_status" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_status(a.cwd, a.machine).await)
        }
        "repo_original_file" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, rel_path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_original_file(a.cwd, a.rel_path, a.machine).await)
        }
        "repo_file_at" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, rev: String, rel_path: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_file_at(a.cwd, a.rev, a.rel_path, a.machine).await)
        }
        "repo_stage" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] path: Option<String>, stage: bool, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_stage(a.cwd, a.path, a.stage, a.machine).await)
        }
        "repo_discard" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                cwd: String,
                paths: Vec<String>,
                untracked: bool,
                jj: bool,
                #[serde(default)] delete_forever: Option<bool>,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(repo_discard(a.cwd, a.paths, a.untracked, a.jj, a.delete_forever, a.machine).await)
        }
        "repo_commit" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, message: String, stage_all: bool, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_commit(a.cwd, a.message, a.stage_all, a.machine).await)
        }
        "repo_commit_lines" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                cwd: String,
                name: String,
                from: u32,
                to: u32,
                message: String,
                push: bool,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(repo_commit_lines(a.cwd, a.name, a.from, a.to, a.message, a.push, a.machine).await)
        }
        "repo_sync" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, action: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_sync(a.cwd, a.action, a.machine).await)
        }
        "repo_log" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, limit: u32, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_log(a.cwd, a.limit, a.machine).await)
        }
        "repo_commit_files" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, rev: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_commit_files(a.cwd, a.rev, a.machine).await)
        }
        "repo_discover" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_discover(a.cwd, a.machine).await)
        }
        "repo_branches" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_branches(a.cwd, a.machine).await)
        }
        "repo_switch" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, branch: String, create: bool, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_switch(a.cwd, a.branch, a.create, a.machine).await)
        }
        "repo_worktrees" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(repo_worktrees(a.cwd, a.machine).await)
        }
        "repo_worktree_add" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                cwd: String,
                branch: String,
                #[serde(default)] path: Option<String>,
                create_branch: bool,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(repo_worktree_add(a.cwd, a.branch, a.path, a.create_branch, a.machine).await)
        }
        "repo_worktree_remove" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                cwd: String,
                worktree_path: String,
                force: bool,
                #[serde(default)] delete_forever: Option<bool>,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(repo_worktree_remove(a.cwd, a.worktree_path, a.force, a.delete_forever, a.machine).await)
        }

        // --- search ---
        "find_files" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, #[serde(default)] machine: Option<String>, #[serde(default)] limit: Option<usize> }
            let a: A = parse_args(args)?;
            to_json(find_files(a.cwd, a.machine, a.limit).await)
        }
        "search_files" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, query: String, #[serde(default)] machine: Option<String>, #[serde(default)] limit: Option<usize> }
            let a: A = parse_args(args)?;
            to_json(search_files(a.cwd, a.query, a.machine, a.limit).await)
        }
        "frequent_dirs" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(frequent_dirs(a.machine).await)
        }
        "search_text" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { cwd: String, query: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(search_text(a.cwd, a.query, a.machine).await)
        }
        "latex_index" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A { dir: String, #[serde(default)] machine: Option<String> }
            let a: A = parse_args(args)?;
            to_json(latex_index(a.dir, a.machine).await)
        }

        // --- clipboard helpers (OS clipboard reads/writes happen in Electron main) ---
        "clipboard_prepare_files" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                paths: Vec<String>,
                #[serde(default)] address: Option<String>,
                #[serde(default)] machine: Option<String>,
                #[serde(default)] image_only: Option<bool>,
            }
            let a: A = parse_args(args)?;
            to_json(clipboard_prepare_files(a.paths, a.address, a.machine, a.image_only).await)
        }
        "save_temp_image" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct A {
                bytes_b64: String,
                ext: String,
                #[serde(default)] address: Option<String>,
                #[serde(default)] machine: Option<String>,
            }
            let a: A = parse_args(args)?;
            to_json(save_temp_image(a.bytes_b64, a.ext, a.address, a.machine).await)
        }

        _ => Err(format!("unknown command: {cmd}")),
    }
}

pub(crate) fn run_server(
    pty_mgr: PtyManager,
    hc_client: HcClient,
    watch: Arc<BinaryWatchState>,
    rt: tokio::runtime::Runtime,
) {
    let (out_tx, out_rx) = mpsc::sync_channel::<OutFrame>(1024);
    let events = EventSink::new(out_tx);
    let _ = GLOBAL_EVENTS.set(events.clone());

    let writer_thread = std::thread::Builder::new()
        .name("rpc-stdout-writer".into())
        .spawn(move || {
            let stdout = std::io::stdout();
            let mut w = BufWriter::with_capacity(64 * 1024, stdout.lock());
            while let Ok(frame) = out_rx.recv() {
                if write_rpc_frame(&mut w, frame.id, frame.kind, &frame.payload).is_err() {
                    break;
                }
                while let Ok(next) = out_rx.try_recv() {
                    if write_rpc_frame(&mut w, next.id, next.kind, &next.payload).is_err() {
                        return;
                    }
                }
                if w.flush().is_err() {
                    break;
                }
            }
        })
        .expect("spawn rpc-stdout-writer");

    // Dedicated ordered worker thread for fast binary PTY writes & resizes (preserves FIFO order).
    let (pty_in_tx, pty_in_rx) = mpsc::sync_channel::<PtyInputMsg>(1024);
    let pty_mgr_in = pty_mgr.clone();
    std::thread::Builder::new()
        .name("pty-input-writer".into())
        .spawn(move || {
            while let Ok(msg) = pty_in_rx.recv() {
                match msg {
                    PtyInputMsg::Write { id, bytes } => {
                        let _ = pty_write_sync(&id, &bytes, &pty_mgr_in);
                    }
                    PtyInputMsg::Resize { id, cols, rows } => {
                        pty_resize_sync(&id, cols, rows, &pty_mgr_in);
                    }
                }
            }
        })
        .expect("spawn pty-input-writer");

    let state = AppState {
        events: events.clone(),
        pty: pty_mgr.clone(),
        hc: hc_client.clone(),
        watch,
    };

    events.send_frame(0, OUT_READY, Vec::new());

    let stdin = std::io::stdin();
    let mut reader = BufReader::with_capacity(64 * 1024, stdin.lock());
    loop {
        let (id, kind, payload) = match read_rpc_frame(&mut reader) {
            Ok(f) => f,
            Err(_) => break,
        };
        match kind {
            IN_RPC => {
                let st = state.clone();
                rt.spawn(async move {
                    let res = match serde_json::from_slice::<RpcRequest>(&payload) {
                        Ok(req) => dispatch(&req.cmd, req.args, &st).await,
                        Err(e) => Err(format!("invalid rpc json: {e}")),
                    };
                    match res {
                        Ok(val) => {
                            let body = serde_json::to_vec(&val).unwrap_or_else(|_| b"null".to_vec());
                            st.events.send_frame(id, OUT_RPC_OK, body);
                        }
                        Err(err) => {
                            st.events.send_frame(id, OUT_RPC_ERR, err.into_bytes());
                        }
                    }
                });
            }
            IN_PTY_WRITE => {
                if let Some((pane_id, raw)) = decode_pty_payload(&payload) {
                    LAST_PTY_INPUT_MS.store(now_epoch_ms(), Ordering::Relaxed);
                    let _ = pty_in_tx.send(PtyInputMsg::Write {
                        id: pane_id,
                        bytes: raw.to_vec(),
                    });
                }
            }
            IN_PTY_RESIZE => {
                if let Some((cols, rows, pane_id)) = decode_pty_resize_payload(&payload) {
                    let _ = pty_in_tx.send(PtyInputMsg::Resize {
                        id: pane_id,
                        cols,
                        rows,
                    });
                }
            }
            IN_SHUTDOWN => break,
            _ => {}
        }
    }

    // Clean shutdown: detach/reap all PTYs and tear down persistent hc connect child so nothing orphans.
    drop(pty_in_tx);
    if let Ok(mut map) = pty_mgr.0.lock() {
        for (_, sess) in map.drain() {
            reap_pty_session_sync(sess);
        }
    }
    hc_client.reset();
    drop(state);
    drop(events);
    let _ = writer_thread.join();
    rt.shutdown_timeout(Duration::from_millis(200));
}
