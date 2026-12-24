use crate::{shell::program, PtyEmitMsg};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};

pub const KIND_DATA: u8 = 0;
pub const KIND_CREDIT: u8 = 1;
pub const KIND_CLOSE: u8 = 2;
pub const KIND_RESIZE: u8 = 3;
#[allow(dead_code)]
pub const KIND_FOCUS: u8 = 4;
#[allow(dead_code)]
pub const KIND_FACTS: u8 = 5;
#[allow(dead_code)]
pub const KIND_AUTO_INPUT: u8 = 6;

const MAX_FRAME_LEN: usize = 64 * 1024 * 1024;
const TERM_CREDIT_THRESHOLD: u32 = 16 * 1024;
const EVENT_CREDIT_THRESHOLD: u32 = 4 * 1024;
const MAX_CONCURRENT_MACHINE_EXEC: usize = 6;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Reads one line on a helper thread. None on end of input, an error or the timeout; the thread ends
/// when the caller kills the process behind `src`.
fn read_line_timeout<R: Read + Send + 'static>(src: R, timeout: Duration) -> Option<(BufReader<R>, String)> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(src);
        let mut line = String::new();
        if matches!(reader.read_line(&mut line), Ok(n) if n > 0) {
            let _ = tx.send((reader, line));
        }
    });
    rx.recv_timeout(timeout).ok()
}

pub fn encode_frame(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(9 + payload.len());
    out.extend_from_slice(&channel.to_le_bytes());
    out.push(kind);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

pub fn read_frame<R: Read>(reader: &mut R) -> std::io::Result<(u32, u8, Vec<u8>)> {
    let mut hdr = [0u8; 9];
    reader.read_exact(&mut hdr)?;
    let ch = u32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
    let kind = hdr[4];
    let len = u32::from_le_bytes([hdr[5], hdr[6], hdr[7], hdr[8]]) as usize;
    if len > MAX_FRAME_LEN {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("hc frame too large: {len}"),
        ));
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload)?;
    }
    Ok((ch, kind, payload))
}

pub fn encode_resize(cols: u16, rows: u16) -> [u8; 4] {
    let c = cols.to_le_bytes();
    let r = rows.to_le_bytes();
    [c[0], c[1], r[0], r[1]]
}

pub fn encode_credit(bytes: u32) -> [u8; 4] {
    bytes.to_le_bytes()
}

pub(crate) enum StreamSink {
    Terminal {
        pane_id: String,
        channel: Channel<InvokeResponseBody>,
        coalescer: mpsc::SyncSender<PtyEmitMsg>,
        uncredited: u32,
    },
    Events {
        app: AppHandle,
        uncredited: u32,
    },
}

pub(crate) struct HcConn {
    writer: Mutex<ChildStdin>,
    child: Mutex<Option<Child>>,
    next_id: AtomicU64,
    pending_rpc: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    pending_streams: Mutex<HashMap<u64, StreamSink>>,
    streams: Mutex<HashMap<u32, StreamSink>>,
    alive: AtomicBool,
}

impl HcConn {
    fn spawn(
        hc_bin: &str,
        slot: &Arc<Mutex<Option<Arc<HcConn>>>>,
    ) -> Result<Arc<Self>, String> {
        let mut child = program(hc_bin)
            .arg("connect")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to start hc connect: {e}"))?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "hc connect missing stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "hc connect missing stdout".to_string())?;

        // Generation 1 framed handshake (plain newline JSON before binary framing kicks in)
        let hello = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "hello",
            "params": {
                "framed": true,
                "generation": 1
            }
        });
        let mut line = serde_json::to_string(&hello).map_err(|e| e.to_string())?;
        line.push('\n');
        if let Err(e) = stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("hc connect handshake write failed: {e}"));
        }

        // Callers hold `connect_lock` here, so a silent `hc connect` must not block them forever.
        let Some((reader, reply_line)) = read_line_timeout(stdout, HANDSHAKE_TIMEOUT) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("hc connect closed or did not answer during handshake".into());
        };
        let reply: Value = serde_json::from_str(reply_line.trim()).map_err(|e| {
            let _ = child.kill();
            let _ = child.wait();
            format!("invalid hc hello reply: {e}")
        })?;
        if let Some(err) = reply.get("error") {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("hc hello error: {err}"));
        }
        let has_framed = reply
            .get("result")
            .and_then(|r| r.get("features"))
            .and_then(|f| f.as_array())
            .map(|arr| arr.iter().any(|v| v.as_str() == Some("framed")))
            .unwrap_or(false)
            || reply
                .get("result")
                .and_then(|r| r.get("framed"))
                .and_then(|b| b.as_bool())
                .unwrap_or(false);
        if !has_framed {
            let _ = child.kill();
            let _ = child.wait();
            return Err("hc connect does not support framed mode".into());
        }

        let conn = Arc::new(Self {
            writer: Mutex::new(stdin),
            child: Mutex::new(Some(child)),
            next_id: AtomicU64::new(2),
            pending_rpc: Mutex::new(HashMap::new()),
            pending_streams: Mutex::new(HashMap::new()),
            streams: Mutex::new(HashMap::new()),
            alive: AtomicBool::new(true),
        });

        let conn_bg = conn.clone();
        let slot_bg = slot.clone();
        std::thread::Builder::new()
            .name("hc-connect-reader".into())
            .spawn(move || conn_bg.read_loop(reader, slot_bg))
            .map_err(|e| format!("failed to spawn hc reader: {e}"))?;

        Ok(conn)
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub fn send_frame(&self, channel: u32, kind: u8, payload: &[u8]) -> Result<(), String> {
        if !self.is_alive() {
            return Err("hc connect disconnected".into());
        }
        let frame = encode_frame(channel, kind, payload);
        let mut w = self.writer.lock().map_err(|e| e.to_string())?;
        w.write_all(&frame)
            .and_then(|_| w.flush())
            .map_err(|e| {
                self.alive.store(false, Ordering::Release);
                format!("hc connect write failed: {e}")
            })
    }

    pub fn rpc(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut map = self.pending_rpc.lock().map_err(|e| e.to_string())?;
            map.insert(id, tx);
        }
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let body = serde_json::to_vec(&req).map_err(|e| e.to_string())?;
        if let Err(e) = self.send_frame(0, KIND_DATA, &body) {
            if let Ok(mut map) = self.pending_rpc.lock() {
                map.remove(&id);
            }
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(res) => res,
            Err(_) => {
                if let Ok(mut map) = self.pending_rpc.lock() {
                    map.remove(&id);
                }
                Err(format!("hc rpc timed out: {method}"))
            }
        }
    }

    pub(crate) fn attach_stream(
        &self,
        method: &str,
        params: Value,
        sink: StreamSink,
        timeout: Duration,
    ) -> Result<(u32, Value), String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut ps = self.pending_streams.lock().map_err(|e| e.to_string())?;
            ps.insert(id, sink);
        }
        {
            let mut pr = self.pending_rpc.lock().map_err(|e| e.to_string())?;
            pr.insert(id, tx);
        }
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let body = match serde_json::to_vec(&req) {
            Ok(b) => b,
            Err(e) => {
                if let Ok(mut ps) = self.pending_streams.lock() {
                    ps.remove(&id);
                }
                if let Ok(mut pr) = self.pending_rpc.lock() {
                    pr.remove(&id);
                }
                return Err(e.to_string());
            }
        };
        if let Err(e) = self.send_frame(0, KIND_DATA, &body) {
            if let Ok(mut ps) = self.pending_streams.lock() {
                ps.remove(&id);
            }
            if let Ok(mut pr) = self.pending_rpc.lock() {
                pr.remove(&id);
            }
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(Ok(val)) => {
                let ch = val
                    .get("channel")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| format!("{method} missing channel in reply"))?
                    as u32;
                Ok((ch, val))
            }
            Ok(Err(e)) => Err(e),
            Err(_) => {
                if let Ok(mut ps) = self.pending_streams.lock() {
                    ps.remove(&id);
                }
                if let Ok(mut pr) = self.pending_rpc.lock() {
                    pr.remove(&id);
                }
                Err(format!("hc rpc timed out: {method}"))
            }
        }
    }

    pub fn detach(&self, channel: u32) {
        if let Ok(mut map) = self.streams.lock() {
            map.remove(&channel);
        }
        let _ = self.send_frame(channel, KIND_CLOSE, &[]);
    }

    pub fn shutdown(&self) {
        self.alive.store(false, Ordering::Release);
        if let Ok(mut ch_opt) = self.child.lock() {
            if let Some(mut ch) = ch_opt.take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }

    fn read_loop<R: Read>(
        self: Arc<Self>,
        mut reader: R,
        slot: Arc<Mutex<Option<Arc<HcConn>>>>,
    ) {
        while self.alive.load(Ordering::Acquire) {
            let (ch, kind, payload) = match read_frame(&mut reader) {
                Ok(f) => f,
                Err(_) => break,
            };

            if ch == 0 && kind == KIND_DATA {
                let Ok(val) = serde_json::from_slice::<Value>(&payload) else {
                    continue;
                };
                let Some(id) = val.get("id").and_then(|v| v.as_u64()) else {
                    continue;
                };
                let rpc_res = if let Some(err) = val.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("rpc error")
                        .to_string();
                    if let Ok(mut ps) = self.pending_streams.lock() {
                        ps.remove(&id);
                    }
                    Err(msg)
                } else {
                    let result = val.get("result").cloned().unwrap_or(Value::Null);
                    // Register stream BEFORE reading the next frame so immediate first-paint data isn't dropped!
                    if let Some(stream_ch) = result.get("channel").and_then(|v| v.as_u64()) {
                        let sink = self
                            .pending_streams
                            .lock()
                            .ok()
                            .and_then(|mut ps| ps.remove(&id));
                        if let Some(s) = sink {
                            if let Ok(mut streams) = self.streams.lock() {
                                streams.insert(stream_ch as u32, s);
                            }
                        }
                    }
                    Ok(result)
                };
                if let Some(tx) = self
                    .pending_rpc
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&id))
                {
                    let _ = tx.send(rpc_res);
                }
                continue;
            }

            if ch > 0 {
                match kind {
                    KIND_DATA => {
                        let mut send_term: Option<(String, Channel<InvokeResponseBody>, mpsc::SyncSender<PtyEmitMsg>, u32)> = None;
                        let mut emit_app: Option<(AppHandle, u32)> = None;
                        if let Ok(mut streams) = self.streams.lock() {
                            if let Some(sink) = streams.get_mut(&ch) {
                                match sink {
                                    StreamSink::Terminal {
                                        pane_id,
                                        channel,
                                        coalescer,
                                        uncredited,
                                    } => {
                                        *uncredited = uncredited.saturating_add(payload.len() as u32);
                                        let credit = if *uncredited >= TERM_CREDIT_THRESHOLD {
                                            let c = *uncredited;
                                            *uncredited = 0;
                                            c
                                        } else {
                                            0
                                        };
                                        send_term = Some((
                                            pane_id.clone(),
                                            channel.clone(),
                                            coalescer.clone(),
                                            credit,
                                        ));
                                    }
                                    StreamSink::Events { app, uncredited } => {
                                        *uncredited = uncredited.saturating_add(payload.len() as u32);
                                        let credit = if *uncredited >= EVENT_CREDIT_THRESHOLD {
                                            let c = *uncredited;
                                            *uncredited = 0;
                                            c
                                        } else {
                                            0
                                        };
                                        emit_app = Some((app.clone(), credit));
                                    }
                                }
                            }
                        }
                        if let Some((pane_id, chan, coalescer, credit)) = send_term {
                            let _ = coalescer.send(PtyEmitMsg::Data {
                                id: pane_id,
                                channel: Some(chan),
                                bytes: payload,
                            });
                            if credit > 0 {
                                let _ = self.send_frame(ch, KIND_CREDIT, &encode_credit(credit));
                            }
                        } else if let Some((app, credit)) = emit_app {
                            let text = String::from_utf8_lossy(&payload);
                            let mut has_fact_event = false;
                            for raw_line in text.lines() {
                                let trimmed = raw_line.trim();
                                if trimmed.is_empty() {
                                    continue;
                                }
                                if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                                    let is_hb = v.get("event").and_then(|e| e.as_str()) == Some("heartbeat")
                                        || v.get("kind").and_then(|e| e.as_str()) == Some("heartbeat")
                                        || v.get("method").and_then(|e| e.as_str()) == Some("heartbeat");
                                    if !is_hb {
                                        has_fact_event = true;
                                        break;
                                    }
                                }
                            }
                            if has_fact_event {
                                let _ = app.emit("hc-event", ());
                            }
                            if credit > 0 {
                                let _ = self.send_frame(ch, KIND_CREDIT, &encode_credit(credit));
                            }
                        }
                    }
                    KIND_CLOSE => {
                        let removed = self
                            .streams
                            .lock()
                            .ok()
                            .and_then(|mut map| map.remove(&ch));
                        if let Some(StreamSink::Terminal { pane_id, coalescer, .. }) = removed {
                            let _ = coalescer.send(PtyEmitMsg::Exit { id: pane_id });
                        }
                    }
                    _ => {}
                }
            }
        }

        // Cleanup on disconnect
        self.alive.store(false, Ordering::Release);
        if let Ok(mut s) = slot.lock() {
            if s.as_ref().map(|c| Arc::ptr_eq(c, &self)).unwrap_or(false) {
                *s = None;
            }
        }
        if let Ok(mut pending) = self.pending_rpc.lock() {
            for (_, tx) in pending.drain() {
                let _ = tx.send(Err("hc connect closed".into()));
            }
        }
        if let Ok(mut ps) = self.pending_streams.lock() {
            ps.clear();
        }
        if let Ok(mut streams) = self.streams.lock() {
            for (_, sink) in streams.drain() {
                if let StreamSink::Terminal { pane_id, coalescer, .. } = sink {
                    let _ = coalescer.send(PtyEmitMsg::Exit { id: pane_id });
                }
            }
        }
        if let Ok(mut ch_opt) = self.child.lock() {
            if let Some(mut ch) = ch_opt.take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

struct ExecPermit {
    slots: Arc<(Mutex<HashMap<String, usize>>, Condvar)>,
    machine: String,
}

impl Drop for ExecPermit {
    fn drop(&mut self) {
        if let Ok(mut map) = self.slots.0.lock() {
            if let Some(cnt) = map.get_mut(&self.machine) {
                if *cnt <= 1 {
                    map.remove(&self.machine);
                } else {
                    *cnt -= 1;
                }
            }
            self.slots.1.notify_all();
        }
    }
}

#[derive(Clone)]
pub struct HcClient {
    conn: Arc<Mutex<Option<Arc<HcConn>>>>,
    connect_lock: Arc<Mutex<()>>,
    exec_slots: Arc<(Mutex<HashMap<String, usize>>, Condvar)>,
}

impl HcClient {
    pub fn new() -> Self {
        Self {
            conn: Arc::new(Mutex::new(None)),
            connect_lock: Arc::new(Mutex::new(())),
            exec_slots: Arc::new((Mutex::new(HashMap::new()), Condvar::new())),
        }
    }

    fn acquire_exec_permit(&self, machine: &str) -> Result<ExecPermit, String> {
        let mut map = self.exec_slots.0.lock().map_err(|e| e.to_string())?;
        while map.get(machine).copied().unwrap_or(0) >= MAX_CONCURRENT_MACHINE_EXEC {
            map = self.exec_slots.1.wait(map).map_err(|e| e.to_string())?;
        }
        *map.entry(machine.to_string()).or_insert(0) += 1;
        Ok(ExecPermit {
            slots: self.exec_slots.clone(),
            machine: machine.to_string(),
        })
    }

    pub fn get_or_connect(
        &self,
        hc_bin: &str,
        app: Option<&AppHandle>,
    ) -> Result<Arc<HcConn>, String> {
        if let Ok(guard) = self.conn.lock() {
            if let Some(ref existing) = *guard {
                if existing.is_alive() {
                    return Ok(existing.clone());
                }
            }
        }

        let _connect_guard = self.connect_lock.lock().map_err(|e| e.to_string())?;
        if let Ok(guard) = self.conn.lock() {
            if let Some(ref existing) = *guard {
                if existing.is_alive() {
                    return Ok(existing.clone());
                }
            }
        }

        let conn = HcConn::spawn(hc_bin, &self.conn)?;
        if let Ok(mut guard) = self.conn.lock() {
            *guard = Some(conn.clone());
        }

        if let Some(app_handle) = app.cloned() {
            let conn_sub = conn.clone();
            std::thread::Builder::new()
                .name("hc-events-subscribe".into())
                .spawn(move || {
                    let _ = conn_sub.attach_stream(
                        "events.subscribe",
                        json!({}),
                        StreamSink::Events {
                            app: app_handle,
                            uncredited: 0,
                        },
                        Duration::from_secs(10),
                    );
                })
                .ok();
        }

        Ok(conn)
    }

    pub fn reset(&self) {
        let taken = self.conn.lock().ok().and_then(|mut g| g.take());
        if let Some(c) = taken {
            c.shutdown();
        }
    }

    pub fn rpc(
        &self,
        hc_bin: &str,
        app: Option<&AppHandle>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let conn = self.get_or_connect(hc_bin, app)?;
        match conn.rpc(method, params.clone(), timeout) {
            Ok(v) => Ok(v),
            // A program that was sent may have run already: a second commit or move is worse than an error.
            Err(e)
                if (e.contains("hc connect disconnected") && method != "machine.exec")
                    || e.contains("hc connect write failed")
                    || e.contains("hc connect closed") =>
            {
                self.reset();
                let fresh = self.get_or_connect(hc_bin, app)?;
                fresh.rpc(method, params, timeout)
            }
            Err(e) => Err(e),
        }
    }

    pub(crate) fn attach_terminal(
        &self,
        hc_bin: &str,
        app: &AppHandle,
        address: &str,
        cols: u16,
        rows: u16,
        pane_id: String,
        channel: Channel<InvokeResponseBody>,
        coalescer: mpsc::SyncSender<PtyEmitMsg>,
    ) -> Result<(Arc<HcConn>, u32), String> {
        let params = json!({
            "terminal": address,
            "cols": cols,
            "rows": rows,
            "history": 2000,
        });
        let conn = self.get_or_connect(hc_bin, Some(app))?;
        let sink = StreamSink::Terminal {
            pane_id: pane_id.clone(),
            channel: channel.clone(),
            coalescer: coalescer.clone(),
            uncredited: 0,
        };
        match conn.attach_stream("terminal.attach", params.clone(), sink, Duration::from_secs(10)) {
            Ok((ch, _)) => Ok((conn, ch)),
            Err(e)
                if e.contains("hc connect disconnected")
                    || e.contains("hc connect write failed")
                    || e.contains("hc connect closed") =>
            {
                self.reset();
                let fresh = self.get_or_connect(hc_bin, Some(app))?;
                let retry_sink = StreamSink::Terminal {
                    pane_id,
                    channel,
                    coalescer,
                    uncredited: 0,
                };
                let (ch, _) = fresh.attach_stream(
                    "terminal.attach",
                    params,
                    retry_sink,
                    Duration::from_secs(10),
                )?;
                Ok((fresh, ch))
            }
            Err(e) => Err(e),
        }
    }

    pub fn machine_exec(
        &self,
        hc_bin: &str,
        app: Option<&AppHandle>,
        machine: &str,
        argv: Vec<String>,
        stdin_bytes: Option<&[u8]>,
        timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        let _permit = self.acquire_exec_permit(machine)?;
        let mut params = json!({
            "on": machine,
            "argv": argv,
            "timeout": timeout.as_secs_f64(),
        });
        if let Some(input) = stdin_bytes {
            if let Some(obj) = params.as_object_mut() {
                obj.insert("input".into(), Value::String(B64.encode(input)));
            }
        }
        let val = self.rpc(
            hc_bin,
            app,
            "machine.exec",
            params,
            timeout + Duration::from_secs(5),
        )?;
        let timed_out = val.get("timed_out").and_then(|v| v.as_bool()).unwrap_or(false);
        let code = val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
        let stdout_bytes = val
            .get("stdout")
            .and_then(|v| v.as_str())
            .and_then(|s| B64.decode(s).ok())
            .unwrap_or_default();
        if timed_out {
            return Err(format!("remote command on {machine} timed out"));
        }
        // hc keeps the first 8 MB. A cut answer must not pass for a whole file or a whole list.
        if val.get("truncated").and_then(Value::as_bool).unwrap_or(false) {
            return Err(crate::CUT.into());
        }
        if code != 0 {
            let stderr_bytes = val
                .get("stderr")
                .and_then(|v| v.as_str())
                .and_then(|s| B64.decode(s).ok())
                .unwrap_or_default();
            let err = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
            let out = String::from_utf8_lossy(&stdout_bytes).trim().to_string();
            let detail = if !err.is_empty() { err } else { out };
            return Err(if detail.is_empty() {
                format!("remote command on {machine} exited with {code}")
            } else {
                detail
            });
        }
        Ok(stdout_bytes)
    }
}

/// Flattens `terminal.list` JSON-RPC terminal records into the shape produced by `hc ls --json`
/// so Sash's frontend receives string `agent`, string/null `status`, and `where` fields while
/// preserving rich RPC fields such as `foreground.cwd`.
pub fn normalize_terminal_list(mut val: Value) -> Value {
    if let Some(terms) = val.get_mut("terminals").and_then(|v| v.as_array_mut()) {
        for term in terms.iter_mut() {
            let Some(obj) = term.as_object_mut() else {
                continue;
            };

            let mut status_app: Option<String> = None;
            let mut status_msg: Option<String> = None;
            if let Some(st_obj) = obj.get("status").and_then(|v| v.as_object()).cloned() {
                status_app = st_obj
                    .get("app")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                status_msg = st_obj
                    .get("msg")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let flat_state = st_obj
                    .get("state")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| Value::String(s.to_string()))
                    .unwrap_or(Value::Null);
                obj.insert("status".into(), flat_state);
            }
            if let Some(msg) = status_msg {
                obj.entry("status_msg".to_string())
                    .or_insert_with(|| Value::String(msg));
            }

            let needs_agent = obj.get("agent").map(|v| v.is_null()).unwrap_or(true);
            if needs_agent {
                let derived = status_app
                    .or_else(|| {
                        obj.get("foreground")
                            .and_then(|f| f.get("name"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    })
                    .or_else(|| {
                        obj.get("argv")
                            .and_then(|a| a.as_array())
                            .and_then(|a| a.first())
                            .and_then(|v| v.as_str())
                            .map(|s| s.rsplit('/').next().unwrap_or(s).trim())
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    });
                if let Some(agent) = derived {
                    obj.insert("agent".into(), Value::String(agent));
                }
            }

            let needs_where = obj.get("where").map(|v| v.is_null()).unwrap_or(true);
            if needs_where {
                if let Some(w) = obj
                    .get("labels")
                    .and_then(|l| l.get("where"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                {
                    obj.insert("where".into(), Value::String(w));
                }
            }
        }
    }
    val
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::io::Cursor;

    #[test]
    fn handshake_read_gives_up_on_a_silent_process() {
        let mut child = Command::new("sleep").arg("30").stdout(Stdio::piped()).spawn().unwrap();
        let out = child.stdout.take().unwrap();
        assert!(read_line_timeout(out, Duration::from_millis(50)).is_none());
        let _ = child.kill();
        let _ = child.wait();
        // Bytes after the first line stay in the returned reader.
        let (mut r, line) = read_line_timeout(Cursor::new(b"{}\nrest".to_vec()), Duration::from_secs(5)).unwrap();
        let mut rest = String::new();
        r.read_to_string(&mut rest).unwrap();
        assert_eq!((line.as_str(), rest.as_str()), ("{}\n", "rest"));
    }

    #[test]
    fn frame_codec_roundtrip_and_rejects_oversized() {
        let resize = encode_resize(132, 45);
        assert_eq!(u16::from_le_bytes([resize[0], resize[1]]), 132);
        assert_eq!(u16::from_le_bytes([resize[2], resize[3]]), 45);

        let credit = encode_credit(65536);
        assert_eq!(u32::from_le_bytes(credit), 65536);

        let raw = encode_frame(7, KIND_DATA, b"hello world");
        assert_eq!(raw.len(), 9 + 11);
        assert_eq!(u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]), 7);
        assert_eq!(raw[4], KIND_DATA);
        assert_eq!(u32::from_le_bytes([raw[5], raw[6], raw[7], raw[8]]), 11);

        let mut cur = Cursor::new(raw);
        let (ch, kind, payload) = read_frame(&mut cur).expect("read_frame");
        assert_eq!(ch, 7);
        assert_eq!(kind, KIND_DATA);
        assert_eq!(payload, b"hello world");

        // Oversized header must be rejected as InvalidData instead of allocating
        let mut huge = Vec::from(1u32.to_le_bytes());
        huge.push(KIND_DATA);
        huge.extend_from_slice(&((MAX_FRAME_LEN + 1) as u32).to_le_bytes());
        let err = read_frame(&mut Cursor::new(huge)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn hc_connect_framed_handshake_and_terminal_list() {
        let hc_bin = crate::find_hc();
        let status_ok = Command::new(&hc_bin)
            .args(["server", "status", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !status_ok {
            // CI environments without an installed/running hc daemon skip live integration.
            return;
        }

        let client = HcClient::new();
        let res = client
            .rpc(&hc_bin, None, "terminal.list", json!({}), Duration::from_secs(5))
            .expect("terminal.list via persistent framed hc connect");
        assert!(res.get("terminals").and_then(|v| v.as_array()).is_some());

        client.reset();
    }

    #[test]
    fn normalize_terminal_list_flattens_rpc_status_agent_and_where() {
        let raw = json!({
            "terminals": [
                {
                    "address": "devbox/t3s",
                    "argv": ["/bin/bash"],
                    "cwd": "/home/dev/research/atlas",
                    "state": "live",
                    "foreground": {
                        "name": "agy",
                        "cwd": "/home/dev/research/atlas"
                    },
                    "labels": {
                        "where": "atlas / 1"
                    },
                    "status": {
                        "app": "antigravity",
                        "msg": "Improving Paper",
                        "state": "working"
                    },
                    "turn": 285
                },
                {
                    "address": "t3n",
                    "argv": ["/usr/bin/zsh"],
                    "cwd": "/home/dev",
                    "state": "live",
                    "foreground": {
                        "name": "zsh",
                        "cwd": "/home/dev/src"
                    },
                    "labels": {},
                    "status": null,
                    "turn": 0
                }
            ]
        });

        let norm = normalize_terminal_list(raw);
        let arr = norm["terminals"].as_array().unwrap();

        assert_eq!(arr[0]["agent"], "antigravity");
        assert_eq!(arr[0]["status"], "working");
        assert_eq!(arr[0]["status_msg"], "Improving Paper");
        assert_eq!(arr[0]["where"], "atlas / 1");
        assert_eq!(arr[0]["foreground"]["cwd"], "/home/dev/research/atlas");

        assert_eq!(arr[1]["agent"], "zsh");
        assert!(arr[1]["status"].is_null());
        assert!(arr[1].get("where").is_none());
    }

    #[test]
    fn exec_permit_limits_and_releases_concurrency() {
        let client = HcClient::new();
        let mut held = Vec::new();
        for _ in 0..MAX_CONCURRENT_MACHINE_EXEC {
            held.push(client.acquire_exec_permit("devbox").unwrap());
        }
        // 7th permit must wait until one is released
        let c_clone = client.clone();
        let acquired = Arc::new(AtomicBool::new(false));
        let acq_clone = acquired.clone();
        let jh = std::thread::spawn(move || {
            let _p = c_clone.acquire_exec_permit("devbox").unwrap();
            acq_clone.store(true, Ordering::SeqCst);
        });
        std::thread::sleep(Duration::from_millis(30));
        assert!(!acquired.load(Ordering::SeqCst));

        held.pop();
        jh.join().unwrap();
        assert!(acquired.load(Ordering::SeqCst));
    }
}
