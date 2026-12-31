//! Terminals: local shells (portable-pty) and hc terminals, with the shared output coalescer.

use super::*;

pub(crate) fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn pty_coalesce_window(now_ms: u64, last_input_ms: u64) -> Duration {
    if now_ms.saturating_sub(last_input_ms) < PTY_INTERACTIVE_WINDOW_MS {
        PTY_COALESCE_INTERACTIVE
    } else {
        PTY_COALESCE_STREAMING
    }
}

pub(crate) enum PtyEmitMsg {
    Data {
        id: String,
        bytes: Vec<u8>,
    },
    Exit {
        id: String,
    },
}

pub(crate) fn run_pty_coalescer_loop<FD, FE>(
    rx: mpsc::Receiver<PtyEmitMsg>,
    window_fn: impl Fn() -> Duration,
    mut on_data: FD,
    mut on_exit: FE,
) where
    FD: FnMut(String, Vec<u8>),
    FE: FnMut(String),
{
    let mut pending: HashMap<String, Vec<u8>> = HashMap::new();
    let mut exits: Vec<String> = Vec::new();
    let mut last_flush = Instant::now()
        .checked_sub(Duration::from_secs(10))
        .unwrap_or_else(Instant::now);

    let flush_all = |pending: &mut HashMap<String, Vec<u8>>,
                     exits: &mut Vec<String>,
                     on_data: &mut FD,
                     on_exit: &mut FE| {
        for (id, buf) in pending.drain() {
            if !buf.is_empty() {
                on_data(id, buf);
            }
        }
        for id in exits.drain(..) {
            on_exit(id);
        }
    };

    // Adds one message. True when the data must go out now: enough bytes, or the terminal ended.
    let collect = |msg: PtyEmitMsg, pending: &mut HashMap<String, Vec<u8>>, exits: &mut Vec<String>| match msg {
        PtyEmitMsg::Data { id, bytes } => {
            let entry = pending.entry(id).or_default();
            entry.extend_from_slice(&bytes);
            entry.len() >= PTY_FLUSH_BYTES
        }
        PtyEmitMsg::Exit { id } => {
            exits.push(id);
            true
        }
    };

    while let Ok(first) = rx.recv() {
        let mut should_flush_now = collect(first, &mut pending, &mut exits);
        // Drain any already-queued chunks immediately before deciding whether to pace.
        while !should_flush_now {
            match rx.try_recv() {
                Ok(msg) => should_flush_now = collect(msg, &mut pending, &mut exits),
                Err(_) => break,
            }
        }

        // Leading-edge flush: when idle since the previous frame, deliver immediately (0ms echo latency).
        // During active streaming bursts, coalesce up to the remaining frame window (~60 FPS).
        let window = window_fn();
        let since_last = last_flush.elapsed();
        if !should_flush_now && since_last < window {
            let deadline = last_flush + window;
            while !should_flush_now {
                let rem = deadline.saturating_duration_since(Instant::now());
                if rem.is_zero() {
                    break;
                }
                match rx.recv_timeout(rem) {
                    Ok(msg) => should_flush_now = collect(msg, &mut pending, &mut exits),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        flush_all(&mut pending, &mut exits, &mut on_data, &mut on_exit);
                        return;
                    }
                }
            }
        }
        flush_all(&mut pending, &mut exits, &mut on_data, &mut on_exit);
        last_flush = Instant::now();
    }
}

pub(crate) static PTY_COALESCER: OnceLock<mpsc::SyncSender<PtyEmitMsg>> = OnceLock::new();

// Single shared coalescer thread across all PTYs with leading-edge + adaptive pacing:
// immediate delivery when idle, 4ms interactive window right after keystrokes, 16ms (~60fps)
// during continuous agent/spinner output, delivering raw binary frames over stdio.
pub(crate) fn get_pty_coalescer(events: &EventSink) -> &'static mpsc::SyncSender<PtyEmitMsg> {
    PTY_COALESCER.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<PtyEmitMsg>(512);
        let ev = events.clone();
        std::thread::Builder::new()
            .name("pty-coalescer".into())
            .spawn(move || {
                run_pty_coalescer_loop(
                    rx,
                    || pty_coalesce_window(now_epoch_ms(), LAST_PTY_INPUT_MS.load(Ordering::Relaxed)),
                    |id, buf| {
                        ev.send_pty_data(&id, buf);
                    },
                    |id| {
                        ev.emit("pty-exit", id);
                    },
                );
            })
            .expect("spawn pty-coalescer");
        tx
    })
}

pub(crate) enum PtyBackend {
    LocalPty {
        master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
        writer: Arc<Mutex<Box<dyn Write + Send>>>,
        child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    },
    HcStream {
        conn: Arc<HcConn>,
        channel: u32,
    },
}

pub(crate) struct PtySession {
    pub(crate) gen: u64,
    pub(crate) backend: PtyBackend,
}

#[derive(Clone)]
pub(crate) struct PtyManager(pub(crate) Arc<Mutex<HashMap<String, PtySession>>>);

pub(crate) fn reap_pty_session(sess: PtySession) {
    match sess.backend {
        PtyBackend::HcStream { conn, channel } => {
            conn.detach(channel);
        }
        PtyBackend::LocalPty { child, .. } => {
            std::thread::spawn(move || {
                if let Ok(mut ch) = child.lock() {
                    let _ = ch.kill();
                    let _ = ch.wait();
                }
            });
        }
    }
}

pub(crate) fn reap_pty_session_sync(sess: PtySession) {
    match sess.backend {
        PtyBackend::HcStream { conn, channel } => {
            conn.detach(channel);
        }
        PtyBackend::LocalPty { child, .. } => {
            if let Ok(mut ch) = child.lock() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

pub(crate) async fn pty_open(
    id: String,
    address: Option<String>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    events: EventSink,
    mgr: &PtyManager,
    hc_client: &HcClient,
) -> Result<(), String> {
    let map_arc = mgr.0.clone();
    let client = hc_client.clone();
    blocking(move || {
        // Close & reap any prior session with the same id before opening (outside the map lock!).
        let old = map_arc.lock().ok().and_then(|mut map| map.remove(&id));
        if let Some(old_sess) = old {
            reap_pty_session(old_sess);
        }

        // Fast path for hc-managed terminals: attach directly over the persistent framed
        // `hc connect` multiplex stream (zero local portable-pty / `hc attach` subprocess).
        if let Some(addr) = address.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            validate_non_flag(addr, "terminal address")?;
            let hc_bin = find_hc();
            let coalescer = get_pty_coalescer(&events).clone();
            match client.attach_terminal(
                &hc_bin,
                &events,
                addr,
                cols.max(10),
                rows.max(4),
                id.clone(),
                coalescer,
            ) {
                Ok((conn, channel)) => {
                    let gen = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);
                    let mut map = map_arc.lock().map_err(|e| e.to_string())?;
                    map.insert(
                        id,
                        PtySession {
                            gen,
                            backend: PtyBackend::HcStream { conn, channel },
                        },
                    );
                    return Ok(());
                }
                Err(err)
                    if err.contains("hc connect")
                        || err.contains("framed")
                        || err.contains("failed to start") =>
                {
                    // Legacy hc binary without framed connect: fall back to local PTY + `hc attach`
                }
                Err(err) => return Err(err),
            }
        }

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(4),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("openpty failed: {e}"))?;

        let mut cmd = if let Some(addr) = address.filter(|s| !s.is_empty()) {
            validate_non_flag(&addr, "terminal address")?;
            let mut c = CommandBuilder::new(find_hc());
            c.arg("attach");
            c.arg("--");
            c.arg(addr);
            c
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            let mut c = CommandBuilder::new(shell);
            if let Some(dir) = cwd.filter(|s| !s.is_empty()) {
                c.cwd(expand_local_path(&dir));
            }
            c
        };
        for (key, value) in env_changes() {
            match value {
                Some(v) => cmd.env(key, v),
                None => cmd.env_remove(key),
            }
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("spawn PTY failed: {e}"))?;
        drop(pair.slave);

        let mut reader = match pair.master.try_clone_reader() {
            Ok(r) => r,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("clone reader failed: {e}"));
            }
        };
        let writer = match pair.master.take_writer() {
            Ok(w) => w,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("take writer failed: {e}"));
            }
        };

        let gen = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);
        {
            let mut map = map_arc.lock().map_err(|e| e.to_string())?;
            map.insert(
                id.clone(),
                PtySession {
                    gen,
                    backend: PtyBackend::LocalPty {
                        master: Arc::new(Mutex::new(pair.master)),
                        writer: Arc::new(Mutex::new(writer)),
                        child: Arc::new(Mutex::new(child)),
                    },
                },
            );
        }

        let emit_id = id.clone();
        let cleanup_map = map_arc.clone();
        let coalescer = get_pty_coalescer(&events).clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 16384];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let _ = coalescer.send(PtyEmitMsg::Data {
                            id: emit_id.clone(),
                            bytes: buf[..n].to_vec(),
                        });
                    }
                    Err(_) => break,
                }
            }
            // Only remove, reap, and emit pty-exit if this generation is still the active session!
            let removed = cleanup_map.lock().ok().and_then(|mut map| {
                if map.get(&emit_id).map(|s| s.gen) == Some(gen) {
                    map.remove(&emit_id)
                } else {
                    None
                }
            });
            if let Some(sess) = removed {
                if let PtyBackend::LocalPty { child, .. } = sess.backend {
                    if let Ok(mut ch) = child.lock() {
                        let _ = ch.wait();
                    }
                }
                let _ = coalescer.send(PtyEmitMsg::Exit { id: emit_id });
            }
        });

        Ok(())
    }).await
}

pub(crate) fn pty_write_sync(id: &str, bytes: &[u8], mgr: &PtyManager) -> Result<(), String> {
    enum Target {
        Local(Arc<Mutex<Box<dyn Write + Send>>>),
        Stream(Arc<HcConn>, u32),
    }
    let target = {
        let map = mgr.0.lock().map_err(|e| e.to_string())?;
        map.get(id).map(|s| match &s.backend {
            PtyBackend::LocalPty { writer, .. } => Target::Local(writer.clone()),
            PtyBackend::HcStream { conn, channel } => Target::Stream(conn.clone(), *channel),
        })
    };
    if let Some(t) = target {
        match t {
            Target::Stream(conn, ch) => conn.send_frame(ch, KIND_DATA, bytes)?,
            Target::Local(w_arc) => {
                let mut w = w_arc.lock().map_err(|e| e.to_string())?;
                w.write_all(bytes)
                    .map_err(|e| format!("pty write failed: {e}"))?;
                let _ = w.flush();
            }
        }
    }
    Ok(())
}

pub(crate) fn pty_resize_sync(id: &str, cols: u16, rows: u16, mgr: &PtyManager) {
    enum Target {
        Local(Arc<Mutex<Box<dyn MasterPty + Send>>>),
        Stream(Arc<HcConn>, u32),
    }
    let target = mgr.0.lock().ok().and_then(|map| {
        map.get(id).map(|s| match &s.backend {
            PtyBackend::LocalPty { master, .. } => Target::Local(master.clone()),
            PtyBackend::HcStream { conn, channel } => Target::Stream(conn.clone(), *channel),
        })
    });
    if let Some(t) = target {
        let cols = cols.max(10);
        let rows = rows.max(4);
        match t {
            Target::Stream(conn, ch) => {
                let _ = conn.send_frame(ch, KIND_RESIZE, &encode_resize(cols, rows));
            }
            Target::Local(m_arc) => {
                if let Ok(m) = m_arc.lock() {
                    let _ = m.resize(PtySize {
                        rows,
                        cols,
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
            }
        }
    }
}

pub(crate) async fn pty_write(id: String, data_b64: String, mgr: &PtyManager) -> Result<(), String> {
    LAST_PTY_INPUT_MS.store(now_epoch_ms(), Ordering::Relaxed);
    let bytes = B64.decode(data_b64).map_err(|e| e.to_string())?;
    let mgr = mgr.clone();
    tokio::task::spawn_blocking(move || pty_write_sync(&id, &bytes, &mgr))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) async fn pty_resize(id: String, cols: u16, rows: u16, mgr: &PtyManager) -> Result<(), String> {
    let mgr = mgr.clone();
    tokio::task::spawn_blocking(move || pty_resize_sync(&id, cols, rows, &mgr))
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn pty_close(id: String, mgr: &PtyManager) -> Result<(), String> {
    let removed = {
        let mut map = mgr.0.lock().map_err(|e| e.to_string())?;
        map.remove(&id)
    };
    if let Some(sess) = removed {
        // Kill & reap off-thread so we never block UI or leak <defunct> zombies.
        reap_pty_session(sess);
    }
    Ok(())
}
