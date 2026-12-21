//! Remote machines: add, remove, reconnect, Tailscale login, SSH config hosts.

use super::*;

pub(crate) fn extract_ssh_target_from_machines(val: &Value, machine: &str) -> Option<String> {
    let list = val.get("machines")?.as_array()?;
    for m in list {
        if m.get("name").and_then(|v| v.as_str()) == Some(machine) {
            if m.get("via").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).is_some() {
                return None;
            }
            let target = m
                .get("target")
                .or_else(|| m.get("host"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            return target;
        }
    }
    None
}

pub(crate) fn resolve_hc_ssh_target(machine: &str) -> Option<String> {
    let hc = find_hc();
    let out = run_cmd(&hc, &["machine".into(), "ls".into(), "--json".into()]).ok()?;
    let val: Value = serde_json::from_str(&out).ok()?;
    extract_ssh_target_from_machines(&val, machine)
}

pub(crate) fn resolve_hc_ssh_target_via_client(app: &AppHandle, client: &HcClient, machine: &str) -> Option<String> {
    let hc = find_hc();
    if let Ok(val) = client.rpc(
        &hc,
        Some(app),
        "machine.list",
        serde_json::json!({}),
        Duration::from_secs(5),
    ) {
        if let Some(target) = extract_ssh_target_from_machines(&val, machine) {
            return Some(target);
        }
    }
    resolve_hc_ssh_target(machine)
}

#[tauri::command]
pub(crate) async fn hc_machine_add(
    target: String,
    name: Option<String>,
    via: Option<String>,
    install: bool,
    temp: bool,
) -> Result<String, String> {
    blocking(move || {
        let mut args: Vec<String> = vec!["machine".into(), "add".into()];
        if install {
            args.push("--install".into());
        }
        if temp {
            args.push("--temp".into());
        }
        if let Some(n) = name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            args.push("--name".into());
            args.push(n.into());
        }
        if let Some(v) = via.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            args.push("--via".into());
            args.push(v.into());
        }
        let t = target.trim();
        if !t.is_empty() {
            validate_non_flag(t, "SSH target")?;
            args.push("--".into());
            args.push(t.into());
        }
        run_cmd(&find_hc(), &args)
    }).await
}

#[tauri::command]
pub(crate) async fn hc_machine_remove(name: String) -> Result<String, String> {
    validate_non_flag(&name, "machine name")?;
    blocking(move || {
        run_cmd(&find_hc(), &["machine".into(), "rm".into(), "--".into(), name])
    }).await
}

#[tauri::command]
pub(crate) async fn hc_machine_rename(old_name: String, new_name: String) -> Result<String, String> {
    validate_non_flag(&old_name, "machine name")?;
    validate_non_flag(&new_name, "machine name")?;
    blocking(move || {
        run_cmd(
            &find_hc(),
            &[
                "machine".into(),
                "rename".into(),
                "--".into(),
                old_name,
                new_name,
            ],
        )
    }).await
}

#[tauri::command]
pub(crate) async fn hc_machine_update(name: String) -> Result<String, String> {
    validate_non_flag(&name, "machine name")?;
    blocking(move || {
        run_cmd(
            &find_hc(),
            &["machine".into(), "update".into(), "--".into(), name],
        )
    }).await
}

#[derive(Default)]
pub(crate) struct AuthProbeEntry {
    pub(crate) in_flight: bool,
    pub(crate) last_auto_probe: Option<Instant>,
    pub(crate) last_auto_open: Option<Instant>,
    pub(crate) active_url: Option<String>,
}

pub(crate) static AUTH_PROBES: OnceLock<Mutex<HashMap<String, AuthProbeEntry>>> = OnceLock::new();
/// Minimum time before Sash opens the login page by itself again.
pub(crate) const AUTO_AUTH_COOLDOWN: Duration = Duration::from_secs(180);
/// Minimum time between automatic probes. Keep it below RETRY_GAP_MS in `machine_retry.ts`.
pub(crate) const AUTO_PROBE_COOLDOWN: Duration = Duration::from_secs(8);

pub(crate) fn auth_probes() -> &'static Mutex<HashMap<String, AuthProbeEntry>> {
    AUTH_PROBES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn clear_auth_probe(machine: &str, reset_cooldown: bool) {
    if let Ok(mut map) = auth_probes().lock() {
        let entry = map.entry(machine.to_string()).or_default();
        entry.in_flight = false;
        entry.active_url = None;
        if reset_cooldown {
            entry.last_auto_probe = None;
        }
    }
}

pub(crate) fn extract_tailscale_auth_url(text: &str) -> Option<String> {
    const PREFIX: &str = "https://login.tailscale.com/";
    let start = text.find(PREFIX)?;
    let rest = &text[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c.is_control())
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches(|c: char| {
        matches!(c, '.' | ',' | ';' | ')' | ']' | '\'' | '"')
    });
    let path = candidate.strip_prefix(PREFIX)?;
    if path.is_empty()
        || candidate
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '\''))
    {
        return None;
    }
    Some(candidate.to_string())
}

pub(crate) fn open_url_external(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err("invalid URL".into());
    }
    #[cfg(target_os = "linux")]
    let spawn_res = Command::new("xdg-open")
        .arg(trimmed)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "macos")]
    let spawn_res = Command::new("open")
        .arg(trimmed)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "windows")]
    let spawn_res = Command::new("cmd")
        .args(["/C", "start", "", trimmed])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    spawn_res
        .map(|_| ())
        .map_err(|e| format!("failed to open browser: {e}"))
}

#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> Result<(), String> {
    blocking(move || open_url_external(&url)).await
}

#[tauri::command]
pub(crate) async fn hc_machine_reconnect(
    app: AppHandle,
    hc_client: State<'_, HcClient>,
    machine: String,
    auto_open: bool,
    manual: bool,
) -> Result<Value, String> {
    validate_non_flag(&machine, "machine name")?;
    let client = hc_client.inner().clone();
    blocking(move || {
        let Some(target) = resolve_hc_ssh_target_via_client(&app, &client, &machine) else {
            if manual {
                dial_machine(&client, &app, &machine);
                return Ok(serde_json::json!({ "status": "dialed" }));
            }
            return Ok(serde_json::json!({ "status": "skipped" }));
        };
        validate_non_flag(&target, "SSH target")?;

        {
            let mut map = auth_probes().lock().map_err(|e| e.to_string())?;
            let entry = map.entry(machine.clone()).or_default();
            if entry.in_flight {
                if manual {
                    if let Some(url) = entry.active_url.clone() {
                        let opened = auto_open && open_url_external(&url).is_ok();
                        return Ok(serde_json::json!({
                            "status": "auth_required",
                            "url": url,
                            "opened": opened,
                        }));
                    }
                }
                return Ok(serde_json::json!({
                    "status": "in_flight",
                    "url": entry.active_url,
                }));
            }
            if !manual
                && entry
                    .last_auto_probe
                    .map(|t| t.elapsed() < AUTO_PROBE_COOLDOWN)
                    .unwrap_or(false)
            {
                return Ok(serde_json::json!({ "status": "cooldown" }));
            }
            entry.in_flight = true;
            entry.active_url = None;
            if !manual {
                entry.last_auto_probe = Some(Instant::now());
            }
        }

        let mut child = match Command::new("ssh")
            .args([
                "-o",
                "ControlPath=none",
                "-o",
                "ControlMaster=no",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=6",
                "-T",
                "--",
                &target,
                "true",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                clear_auth_probe(&machine, false);
                return Err(format!("failed to start ssh probe: {e}"));
            }
        };

        let stderr = match child.stderr.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                clear_auth_probe(&machine, false);
                return Err("ssh stderr pipe unavailable".into());
            }
        };

        let (tx, rx) = mpsc::channel::<String>();
        std::thread::Builder::new()
            .name(format!("ssh-auth-stderr-{machine}"))
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            })
            .ok();

        // The ssh probe ended: release it, dial when that can help, and report.
        let finish = |connected: bool, detail: Option<String>| {
            clear_auth_probe(&machine, connected);
            if connected || manual {
                dial_machine(&client, &app, &machine);
            }
            if !connected {
                return serde_json::json!({ "status": "unreachable", "detail": detail });
            }
            let _ = app.emit("machine-auth-done", serde_json::json!({ "machine": machine, "ok": true }));
            serde_json::json!({ "status": "connected" })
        };

        let deadline = Instant::now() + Duration::from_secs(8);
        let mut last_stderr: Option<String> = None;

        loop {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let wait_slice = deadline.saturating_duration_since(now).min(Duration::from_millis(150));
            match rx.recv_timeout(wait_slice) {
                Ok(line) => {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        last_stderr = Some(trimmed.to_string());
                    }
                    if let Some(url) = extract_tailscale_auth_url(&line) {
                        let opened = {
                            let mut map = auth_probes().lock().map_err(|e| e.to_string())?;
                            let entry = map.entry(machine.clone()).or_default();
                            entry.active_url = Some(url.clone());
                            let should_open = auto_open
                                && (manual
                                    || entry
                                        .last_auto_open
                                        .map(|t| t.elapsed() >= AUTO_AUTH_COOLDOWN)
                                        .unwrap_or(true));
                            if should_open {
                                let ok = open_url_external(&url).is_ok();
                                if ok {
                                    entry.last_auto_open = Some(Instant::now());
                                }
                                ok
                            } else {
                                false
                            }
                        };

                        let _ = app.emit(
                            "machine-auth-url",
                            serde_json::json!({
                                "machine": machine,
                                "url": url,
                                "opened": opened,
                            }),
                        );

                        // Keep the probing ssh process alive so Tailscale's browser check stays bound to this session.
                        let app_bg = app.clone();
                        let client_bg = client.clone();
                        let machine_bg = machine.clone();
                        std::thread::Builder::new()
                            .name(format!("ssh-auth-wait-{machine}"))
                            .spawn(move || {
                                let bg_deadline = Instant::now() + Duration::from_secs(180);
                                let mut succeeded = false;
                                loop {
                                    while rx.try_recv().is_ok() {}
                                    match child.try_wait() {
                                        Ok(Some(status)) => {
                                            succeeded = status.success();
                                            break;
                                        }
                                        Ok(None) => {
                                            if Instant::now() >= bg_deadline {
                                                let _ = child.kill();
                                                let _ = child.wait();
                                                break;
                                            }
                                            std::thread::sleep(Duration::from_millis(200));
                                        }
                                        Err(_) => {
                                            let _ = child.kill();
                                            let _ = child.wait();
                                            break;
                                        }
                                    }
                                }
                                if succeeded {
                                    dial_machine(&client_bg, &app_bg, &machine_bg);
                                }
                                clear_auth_probe(&machine_bg, succeeded);
                                let _ = app_bg.emit(
                                    "machine-auth-done",
                                    serde_json::json!({
                                        "machine": machine_bg,
                                        "ok": succeeded,
                                    }),
                                );
                            })
                            .ok();

                        return Ok(serde_json::json!({
                            "status": "auth_required",
                            "url": url,
                            "opened": opened,
                        }));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        while let Ok(line) = rx.recv_timeout(Duration::from_millis(40)) {
                            let trimmed = line.trim();
                            if !trimmed.is_empty() {
                                last_stderr = Some(trimmed.to_string());
                            }
                            if let Some(url) = extract_tailscale_auth_url(&line) {
                                // Process exited right after printing URL; clear probe cleanly and report.
                                clear_auth_probe(&machine, false);
                                return Ok(serde_json::json!({
                                    "status": "unreachable",
                                    "detail": last_stderr.unwrap_or(url),
                                }));
                            }
                        }
                        return Ok(finish(status.success(), last_stderr));
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let status = child.wait().map_err(|e| e.to_string())?;
                    return Ok(finish(status.success(), last_stderr));
                }
            }
        }

        let _ = child.kill();
        let _ = child.wait();
        Ok(finish(false, last_stderr))
    }).await
}

#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
pub(crate) struct SshConfigHost {
    pub(crate) alias: String,
    pub(crate) hostname: Option<String>,
    pub(crate) user: Option<String>,
}

pub(crate) fn expand_ssh_include_pattern(
    pattern: &str,
    base_dir: &std::path::Path,
) -> Vec<PathBuf> {
    let p_str = if pattern == "~" {
        std::env::var("HOME").unwrap_or_else(|_| "/".into())
    } else if let Some(rest) = pattern.strip_prefix("~/") {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        PathBuf::from(home).join(rest).to_string_lossy().into_owned()
    } else if pattern.starts_with('/') {
        pattern.to_string()
    } else {
        base_dir.join(pattern).to_string_lossy().into_owned()
    };

    let pb = PathBuf::from(&p_str);
    if !p_str.contains('*') && !p_str.contains('?') {
        return if pb.is_file() { vec![pb] } else { Vec::new() };
    }
    let Some(parent) = pb.parent() else {
        return Vec::new();
    };
    let Some(file_pat) = pb.file_name().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut matched = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some((prefix, suffix)) = file_pat.split_once('*') {
            if !suffix.contains('*') && fname.starts_with(prefix) && fname.ends_with(suffix) {
                matched.push(path);
            }
        } else if fname == file_pat {
            matched.push(path);
        }
    }
    matched.sort();
    matched
}

pub(crate) fn tokenize_ssh_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for c in s.chars() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if c.is_whitespace() && !in_quotes {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub(crate) fn parse_ssh_config_text(
    text: &str,
    base_dir: &std::path::Path,
    depth: u8,
    out: &mut Vec<SshConfigHost>,
) {
    let mut cur_indices: Vec<usize> = Vec::new();
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // Strip inline comments outside quotes conservatively
        let line = trimmed.split('#').next().unwrap_or(trimmed).trim();
        if line.is_empty() {
            continue;
        }
        let Some((k_raw, v_raw)) = line
            .split_once(|c: char| c.is_whitespace() || c == '=')
            .map(|(k, v)| (k.trim(), v.trim().trim_start_matches('=').trim()))
        else {
            continue;
        };
        let key = k_raw.to_ascii_lowercase();
        if key == "host" {
            cur_indices.clear();
            for alias in v_raw.split_whitespace() {
                if alias.is_empty()
                    || alias.contains('*')
                    || alias.contains('?')
                    || alias.starts_with('!')
                {
                    continue;
                }
                if !out.iter().any(|h| h.alias == alias) {
                    out.push(SshConfigHost {
                        alias: alias.to_string(),
                        hostname: None,
                        user: None,
                    });
                    cur_indices.push(out.len() - 1);
                }
            }
        } else if key == "match" {
            cur_indices.clear();
        } else if key == "include" && depth < 8 {
            for tok in tokenize_ssh_args(v_raw) {
                for inc_path in expand_ssh_include_pattern(&tok, base_dir) {
                    if let Ok(inc_text) = std::fs::read_to_string(&inc_path) {
                        parse_ssh_config_text(&inc_text, base_dir, depth + 1, out);
                    }
                }
            }
        } else if key == "hostname" && !v_raw.is_empty() {
            let val = v_raw.trim_matches('"').to_string();
            for &idx in &cur_indices {
                if out[idx].hostname.is_none() {
                    out[idx].hostname = Some(val.clone());
                }
            }
        } else if key == "user" && !v_raw.is_empty() {
            let val = v_raw.trim_matches('"').to_string();
            for &idx in &cur_indices {
                if out[idx].user.is_none() {
                    out[idx].user = Some(val.clone());
                }
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn ssh_config_hosts() -> Result<Vec<SshConfigHost>, String> {
    blocking(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let ssh_dir = PathBuf::from(&home).join(".ssh");
        let cfg_path = ssh_dir.join("config");
        let Ok(text) = std::fs::read_to_string(&cfg_path) else {
            return Ok(Vec::new());
        };
        let mut hosts = Vec::new();
        parse_ssh_config_text(&text, &ssh_dir, 0, &mut hosts);
        Ok(hosts)
    }).await
}
