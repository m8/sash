//! Clipboard through GTK, and pasting files and images into terminals.

use super::*;

#[derive(Serialize)]
#[serde(tag = "kind")]
pub(crate) enum ClipboardPasteResult {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image")]
    Image { path: String, mime: String, bytes: usize },
    #[serde(rename = "empty")]
    Empty,
}

pub(crate) enum RawClipboard {
    Text(String),
    FilePaths(Vec<String>),
    Png(Vec<u8>),
    Empty,
}

pub(crate) fn percent_decode_uri_path(uri: &str) -> Option<String> {
    let stripped = uri.trim().strip_prefix("file://")?;
    // Handle `file://localhost/path` or `file:///path`
    let raw = if let Some(rest) = stripped.strip_prefix("localhost") {
        rest
    } else {
        stripped
    };
    if !raw.starts_with('/') {
        return None;
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(b) = u8::from_str_radix(hex, 16) {
                    out.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

// Read the Wayland/X11 clipboard IN-PROCESS using Workbench's own GTK3 window so GNOME Mutter
// never spawns a phantom `wl-paste` top-level popup window or steals focus!
#[cfg(target_os = "linux")]
pub(crate) fn gtk_read_clipboard(app: &AppHandle, image_only: bool) -> Result<RawClipboard, String> {
    let (tx, rx) = std::sync::mpsc::channel::<RawClipboard>();
    app.run_on_main_thread(move || {
        let cb = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
        let has_uris = cb.wait_is_uris_available();
        let has_text = cb.wait_is_text_available();
        let has_image = cb.wait_is_image_available();

        let read_png_bytes = || -> Option<Vec<u8>> {
            // Fast path: fetch already-encoded image/png bytes directly without re-encoding on GTK thread.
            if let Some(sel) = cb.wait_for_contents(&gdk::Atom::intern("image/png")) {
                let data = sel.data();
                if !data.is_empty() {
                    return Some(data);
                }
            }
            if let Some(pixbuf) = cb.wait_for_image() {
                if let Ok(bytes) = pixbuf.save_to_bufferv("png", &[]) {
                    if !bytes.is_empty() {
                        return Some(bytes);
                    }
                }
            }
            None
        };

        let res = if has_uris {
            let paths: Vec<String> = cb
                .wait_for_uris()
                .into_iter()
                .filter_map(|u| percent_decode_uri_path(u.as_str()))
                .collect();
            if !paths.is_empty() {
                RawClipboard::FilePaths(paths)
            } else if !image_only && has_text {
                cb.wait_for_text()
                    .map(|s| RawClipboard::Text(s.to_string()))
                    .unwrap_or(RawClipboard::Empty)
            } else {
                RawClipboard::Empty
            }
        } else if has_image && (image_only || !has_text) {
            // Support apps like Chrome/Slack/Figma that place BOTH image/png and text/plain URL on clipboard!
            match read_png_bytes() {
                Some(bytes) => RawClipboard::Png(bytes),
                None => RawClipboard::Empty,
            }
        } else if image_only {
            RawClipboard::Empty
        } else if has_text {
            match cb.wait_for_text() {
                Some(s) => RawClipboard::Text(s.to_string()),
                None => RawClipboard::Empty,
            }
        } else {
            RawClipboard::Empty
        };

        let _ = tx.send(res);
    })
    .map_err(|e| format!("failed to dispatch clipboard read: {e}"))?;

    let raw = rx
        .recv()
        .map_err(|e| format!("clipboard read cancelled: {e}"))?;
    // Perform filesystem `is_file()` checks off the GTK main thread so network mounts never stall UI.
    Ok(match raw {
        RawClipboard::FilePaths(paths) => {
            let existing: Vec<String> = paths
                .into_iter()
                .filter(|p| std::path::Path::new(p).is_file())
                .collect();
            if existing.is_empty() {
                RawClipboard::Empty
            } else {
                RawClipboard::FilePaths(existing)
            }
        }
        other => other,
    })
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn gtk_read_clipboard(_app: &AppHandle, image_only: bool) -> Result<RawClipboard, String> {
    if image_only {
        return Ok(RawClipboard::Empty);
    }
    if let Ok(s) = run_cmd("pbpaste", &[]) {
        if !s.is_empty() {
            return Ok(RawClipboard::Text(s));
        }
    }
    Ok(RawClipboard::Empty)
}

pub(crate) fn upload_file_for_terminal(
    bytes: &[u8],
    file_name: &str,
    address: Option<&str>,
    machine: Option<&str>,
) -> Result<String, String> {
    let clean_name: String = file_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed_dots = clean_name.trim_start_matches('.');
    let final_name = if trimmed_dots.is_empty() || trimmed_dots == "." || trimmed_dots == ".." {
        "paste.png".to_string()
    } else {
        trimmed_dots.to_string()
    };

    // Preferred path: herdr-core's native `terminal.put` RPC (places file on the terminal's
    // exact machine — local or remote — atomically, and auto-cleans it when the terminal exits!).
    if let Some(addr) = address.filter(|s| !s.is_empty()) {
        if bytes.len() <= 8 * 1024 * 1024 {
            let put_params = serde_json::json!({
                "terminal": addr,
                "name": final_name,
                "data": B64.encode(bytes),
            });
            if let Some(client) = GLOBAL_HC_CLIENT.get() {
                if let Ok(res) = client.rpc(
                    &find_hc(),
                    GLOBAL_APP_HANDLE.get(),
                    "terminal.put",
                    put_params.clone(),
                    Duration::from_secs(30),
                ) {
                    if let Some(path) = res
                        .get("path")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        return Ok(path.to_string());
                    }
                }
            } else {
                let req = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "terminal.put",
                    "params": put_params,
                });
                if let Ok(resps) = hc_rpc_batch(&find_hc(), &[req]) {
                    if let Some(path) = resps
                        .first()
                        .and_then(|r| r.get("result"))
                        .and_then(|res| res.get("path"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        return Ok(path.to_string());
                    }
                }
            }
        }
    }

    // Fallback: write to /tmp locally or via `hc exec -i --on <machine>` (using deadlock-free run_cmd_stdin!).
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let path = format!("/tmp/sash-paste-{ts}-{seq}-{final_name}");

    if let Some(m) = machine.filter(|s| !s.is_empty()) {
        let b64 = B64.encode(bytes);
        run_cmd_stdin(
            &find_hc(),
            &[
                "exec".into(),
                "-i".into(),
                "--on".into(),
                m.into(),
                "--".into(),
                "sh".into(),
                "-c".into(),
                r#"umask 077 && (base64 -d 2>/dev/null || base64 -D) > "$1""#.into(),
                "_".into(),
                path.clone(),
            ],
            b64.as_bytes(),
        )?;
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
                .map_err(|e| format!("failed to create {path}: {e}"))?;
            f.write_all(bytes)
                .map_err(|e| format!("failed to write {path}: {e}"))?;
        }
        #[cfg(not(unix))]
        std::fs::write(&path, bytes).map_err(|e| format!("failed to write {path}: {e}"))?;
    }

    Ok(path)
}

/// The machine a paste goes to: the given one, else the one in the terminal address (`machine/id`).
pub(crate) fn machine_of_paste(machine: Option<String>, address: Option<&str>) -> Option<String> {
    machine
        .filter(|s| !s.is_empty())
        .or_else(|| address.and_then(|a| a.split_once('/').map(|(m, _)| m.to_string())))
}

#[tauri::command]
pub(crate) async fn clipboard_read_for_terminal(
    app: AppHandle,
    address: Option<String>,
    machine: Option<String>,
    image_only: Option<bool>,
) -> Result<ClipboardPasteResult, String> {
    blocking(move || {
        const MAX_PASTE_FILE_BYTES: u64 = 24 * 1024 * 1024;
        let img_only = image_only.unwrap_or(false);
        let inferred_machine = machine_of_paste(machine, address.as_deref());
        match gtk_read_clipboard(&app, img_only)? {
            RawClipboard::Png(bytes) => {
                let len = bytes.len();
                let path = upload_file_for_terminal(
                    &bytes,
                    "paste.png",
                    address.as_deref(),
                    inferred_machine.as_deref(),
                )?;
                Ok(ClipboardPasteResult::Image {
                    path: shell_quote_path(&path),
                    mime: "image/png".into(),
                    bytes: len,
                })
            }
            RawClipboard::FilePaths(paths) => {
                // If pasting a copied local file into a REMOTE terminal, automatically upload it!
                if inferred_machine.is_some() {
                    let mut uploaded = Vec::new();
                    let mut total_bytes = 0usize;
                    for p in &paths {
                        let pb = PathBuf::from(p);
                        let Ok(meta) = std::fs::metadata(&pb) else {
                            continue;
                        };
                        if meta.len() > MAX_PASTE_FILE_BYTES {
                            return Err(format!("file too large to upload ({} bytes)", meta.len()));
                        }
                        if let Ok(bytes) = std::fs::read(&pb) {
                            let fname = pb
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("paste.bin");
                            total_bytes += bytes.len();
                            let remote_path = upload_file_for_terminal(
                                &bytes,
                                fname,
                                address.as_deref(),
                                inferred_machine.as_deref(),
                            )?;
                            uploaded.push(shell_quote_path(&remote_path));
                        }
                    }
                    if !uploaded.is_empty() {
                        return Ok(ClipboardPasteResult::Image {
                            path: uploaded.join(" "),
                            mime: "application/octet-stream".into(),
                            bytes: total_bytes,
                        });
                    }
                }
                let quoted = paths
                    .iter()
                    .map(|p| shell_quote_path(p))
                    .collect::<Vec<_>>()
                    .join(" ");
                if img_only {
                    // For local Ctrl+V, only intercept copied image files
                    let is_img = paths.iter().all(|p| {
                        let low = p.to_ascii_lowercase();
                        low.ends_with(".png")
                            || low.ends_with(".jpg")
                            || low.ends_with(".jpeg")
                            || low.ends_with(".webp")
                            || low.ends_with(".gif")
                    });
                    if is_img {
                        return Ok(ClipboardPasteResult::Image {
                            path: quoted,
                            mime: "image/*".into(),
                            bytes: 0,
                        });
                    }
                    return Ok(ClipboardPasteResult::Empty);
                }
                Ok(ClipboardPasteResult::Text { text: quoted })
            }
            RawClipboard::Text(text) => Ok(ClipboardPasteResult::Text { text }),
            RawClipboard::Empty => Ok(ClipboardPasteResult::Empty),
        }
    }).await
}

#[tauri::command]
pub(crate) async fn save_temp_image(
    bytes_b64: String,
    ext: String,
    address: Option<String>,
    machine: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        let bytes = B64
            .decode(bytes_b64.trim())
            .map_err(|e| format!("invalid file base64: {e}"))?;
        let inferred_machine = machine_of_paste(machine, address.as_deref());
        let fname = if ext.contains('.') {
            ext
        } else {
            format!("paste.{ext}")
        };
        let path = upload_file_for_terminal(
            &bytes,
            &fname,
            address.as_deref(),
            inferred_machine.as_deref(),
        )?;
        Ok(shell_quote_path(&path))
    }).await
}

#[tauri::command]
pub(crate) async fn clipboard_write(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move || {
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            app.run_on_main_thread(move || {
                let cb = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
                cb.set_text(&text);
                cb.store();
                let _ = tx.send(());
            })
            .map_err(|e| format!("failed to write clipboard: {e}"))?;
            rx.recv().map_err(|e| e.to_string())
        }).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        blocking(move || {
            run_cmd_stdin("pbcopy", &[], text.as_bytes())?;
            Ok(())
        }).await
    }
}

#[tauri::command]
pub(crate) async fn clipboard_write_image(
    app: AppHandle,
    bytes_b64: Option<String>,
    path: Option<String>,
    machine: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let bytes: Vec<u8> = if let Some(b64) = bytes_b64.filter(|s| !s.trim().is_empty()) {
            B64.decode(b64.trim())
                .map_err(|e| format!("invalid image base64: {e}"))?
        } else if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
            if let Some(m) = machine.filter(|s| !s.trim().is_empty()) {
                let hc = find_hc();
                run_cmd_bytes(
                    &hc,
                    &["file".into(), "read".into(), "--on".into(), m, "--".into(), p],
                )?
            } else {
                let local = expand_local_path(&p);
                std::fs::read(&local).map_err(|e| format!("{}: {e}", local.display()))?
            }
        } else {
            return Err("no image bytes or path provided".into());
        };

        if bytes.is_empty() {
            return Err("image is empty".into());
        }

        #[cfg(target_os = "linux")]
        {
            use gdk_pixbuf::prelude::PixbufLoaderExt;
            let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
            app.run_on_main_thread(move || {
                let res = (|| -> Result<(), String> {
                    let loader = gdk_pixbuf::PixbufLoader::new();
                    loader
                        .write(&bytes)
                        .map_err(|e| format!("failed to decode image: {e}"))?;
                    loader
                        .close()
                        .map_err(|e| format!("failed to finalize image: {e}"))?;
                    let pixbuf = loader
                        .pixbuf()
                        .ok_or_else(|| "decoded image was empty".to_string())?;
                    let cb = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
                    cb.set_image(&pixbuf);
                    cb.store();
                    Ok(())
                })();
                let _ = tx.send(res);
            })
            .map_err(|e| format!("failed to write image clipboard: {e}"))?;
            rx.recv().map_err(|e| e.to_string())?
        }

        #[cfg(target_os = "macos")]
        {
            let _ = app;
            let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = std::env::temp_dir().join(format!("sash-clip-{}-{seq}.png", std::process::id()));
            std::fs::write(&tmp, &bytes).map_err(|e| format!("write temp image: {e}"))?;
            let script = format!(
                r#"set the clipboard to (read (POSIX file "{}") as «class PNGf»)"#,
                tmp.to_string_lossy().replace('"', "\\\"")
            );
            let res = run_cmd("osascript", &["-e".into(), script]);
            let _ = std::fs::remove_file(&tmp);
            res.map(|_| ())
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = (app, bytes);
            Err("image clipboard copy is not supported on this platform".into())
        }
    }).await
}
