//! The herdr-core (`hc`) bridge: terminal list and actions, server, install, known agents.

use super::*;

pub(crate) fn find_hc() -> String {
    if let Ok(home) = std::env::var("HOME") {
        let local = PathBuf::from(&home).join(".local/bin/hc");
        if local.is_file() {
            return local.to_string_lossy().into_owned();
        }
    }
    "hc".to_string()
}

/// One request to hc over the open connection.
pub(crate) async fn hc_rpc(
    app: AppHandle,
    client: &HcClient,
    method: impl Into<String>,
    params: Value,
    secs: u64,
) -> Result<Value, String> {
    let (client, method) = (client.clone(), method.into());
    blocking(move || client.rpc(&find_hc(), Some(&app), &method, params, Duration::from_secs(secs))).await
}

/// Asks hc to connect to a machine. The result shows in the machine list, so errors are not reported here.
pub(crate) fn dial_machine(client: &HcClient, app: &AppHandle, machine: &str) {
    let params = serde_json::json!({ "machine": machine });
    let _ = client.rpc(&find_hc(), Some(app), "machine.connect", params, Duration::from_secs(20));
}

#[tauri::command]
pub(crate) async fn hc_ls(app: AppHandle, hc_client: State<'_, HcClient>) -> Result<Value, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let hc = find_hc();
        if let Ok(val) = client.rpc(
            &hc,
            Some(&app),
            "terminal.list",
            serde_json::json!({}),
            Duration::from_secs(8),
        ) {
            return Ok(normalize_terminal_list(val));
        }
        let out = run_cmd(&hc, &["ls".into(), "--json".into()])?;
        serde_json::from_str(&out).map_err(|e| format!("invalid hc ls json: {e}"))
    }).await
}

#[tauri::command]
pub(crate) async fn hc_machines(app: AppHandle, hc_client: State<'_, HcClient>) -> Result<Value, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let hc = find_hc();
        if let Ok(val) = client.rpc(
            &hc,
            Some(&app),
            "machine.list",
            serde_json::json!({}),
            Duration::from_secs(8),
        ) {
            return Ok(val);
        }
        let out = run_cmd(&hc, &["machine".into(), "ls".into(), "--json".into()])?;
        serde_json::from_str(&out).map_err(|e| format!("invalid hc machine ls json: {e}"))
    }).await
}

#[tauri::command]
pub(crate) async fn hc_new_terminal(
    machine: Option<String>,
    cwd: Option<String>,
    argv: Option<Vec<String>>,
) -> Result<Value, String> {
    blocking(move || {
        let hc = find_hc();
        let mut args = vec!["run".into(), "--bg".into(), "--json".into(), "--no-parent".into()];
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            args.push("--on".into());
            args.push(m);
        }
        if let Some(d) = cwd.filter(|s| !s.is_empty()) {
            args.push("--cwd".into());
            args.push(d);
        }
        if let Some(cmd) = argv {
            if !cmd.is_empty() {
                args.push("--".into());
                args.extend(cmd);
            }
        }
        let out = run_cmd(&hc, &args)?;
        serde_json::from_str(&out).map_err(|e| format!("invalid hc run json: {e}"))
    }).await
}

/// Runs `terminal.<action>` over the open connection, or `hc <action>` when that fails.
pub(crate) async fn hc_terminal_action(
    action: &'static str,
    secs: u64,
    address: String,
    app: AppHandle,
    client: &HcClient,
) -> Result<(), String> {
    validate_non_flag(&address, "terminal address")?;
    let params = serde_json::json!({ "terminal": address });
    if hc_rpc(app, client, format!("terminal.{action}"), params, secs).await.is_ok() {
        return Ok(());
    }
    blocking(move || run_cmd(&find_hc(), &[action.into(), "--".into(), address]).map(|_| ())).await
}

#[tauri::command]
pub(crate) async fn hc_kill(
    address: String,
    app: AppHandle,
    hc_client: State<'_, HcClient>,
) -> Result<(), String> {
    hc_terminal_action("kill", 10, address, app, &hc_client).await
}

#[tauri::command]
pub(crate) async fn hc_interrupt(
    address: String,
    app: AppHandle,
    hc_client: State<'_, HcClient>,
) -> Result<(), String> {
    hc_terminal_action("interrupt", 8, address, app, &hc_client).await
}

fn terminal_get(app: &AppHandle, client: &HcClient, address: String) -> Result<Value, String> {
    validate_non_flag(&address, "terminal address")?;
    let hc = find_hc();
    let params = serde_json::json!({ "terminal": address });
    if let Ok(v) = client.rpc(&hc, Some(app), "terminal.get", params, Duration::from_secs(5)) {
        return Ok(v);
    }
    let out = run_cmd(&hc, &["get".into(), "--json".into(), "--".into(), address])?;
    serde_json::from_str(&out).map_err(|e| format!("invalid hc get json: {e}"))
}

#[tauri::command]
pub(crate) async fn hc_live_cwd(address: String, app: AppHandle, hc_client: State<'_, HcClient>) -> Result<String, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let val = terminal_get(&app, &client, address)?;
        let cwd = val.pointer("/foreground/cwd").or_else(|| val.get("cwd"));
        Ok(cwd.and_then(Value::as_str).unwrap_or("").to_string())
    }).await
}

/// The program that runs in front in a terminal now, such as "zsh" or "make".
#[tauri::command]
pub(crate) async fn hc_foreground(address: String, app: AppHandle, hc_client: State<'_, HcClient>) -> Result<String, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let val = terminal_get(&app, &client, address)?;
        Ok(val.pointer("/foreground/name").and_then(Value::as_str).unwrap_or("").to_string())
    }).await
}

/// What would end with this terminal: the program in front, or one that its shell started in the background or
/// stopped. "" for an idle shell. An error when that is not known.
#[tauri::command]
pub(crate) async fn hc_busy(address: String, app: AppHandle, hc_client: State<'_, HcClient>) -> Result<String, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let val = terminal_get(&app, &client, address.clone())?;
        if val.get("state").and_then(Value::as_str) != Some("live") {
            return Ok(String::new());
        }
        let machine = address.rsplit_once('/').map(|(m, _)| m);
        let ps = run_at(&["ps", "-A", "-o", "ppid=", "-o", "comm="], None, machine)?;
        busy_with(&val, &ps).ok_or_else(|| "hc did not say what runs in this terminal".into())
    }).await
}

/// `ps`: lines of "parent-pid program". None when hc gave no answer about the foreground.
pub(crate) fn busy_with(terminal: &Value, ps: &str) -> Option<String> {
    let shell = terminal.get("pid").and_then(Value::as_i64)?;
    if terminal.pointer("/foreground/pid").and_then(Value::as_i64)? != shell {
        // "bash build.sh", not only "bash".
        let argv = terminal.pointer("/foreground/argv").and_then(Value::as_array)?;
        let words: Vec<_> = argv.iter().filter_map(Value::as_str).take(2).collect();
        let name = terminal.pointer("/foreground/name").and_then(Value::as_str).unwrap_or("a program");
        return Some(if words.is_empty() { name.into() } else { words.join(" ").chars().take(40).collect() });
    }
    // The helper of a zsh theme is always there.
    let child = ps.lines().find_map(|l| {
        let (parent, name) = l.trim_start().split_once(' ')?;
        let name = name.trim().rsplit('/').next()?;
        (parent.parse() == Ok(shell) && !name.starts_with("gitstatusd")).then(|| name.to_string())
    });
    // The program itself is not a shell: `hc run make`.
    let own = terminal.pointer("/foreground/name").and_then(Value::as_str).unwrap_or("").trim_start_matches('-').to_string();
    let shells = ["sh", "bash", "zsh", "fish", "dash", "ksh", "nu", "tcsh", "csh", "login"];
    Some(if shells.contains(&own.as_str()) { child.map_or(String::new(), |c| format!("{c} in the background")) } else { own })
}

#[derive(Serialize)]
pub(crate) struct HcInfo {
    pub(crate) cli_version: String,
    pub(crate) hc_bin: String,
    pub(crate) server: Option<Value>,
    pub(crate) machines: Vec<Value>,
    pub(crate) config_path: String,
    pub(crate) config_toml: String,
}

#[tauri::command]
pub(crate) async fn hc_info() -> Result<HcInfo, String> {
    blocking(|| {
        let hc_bin = find_hc();
        let cli_version = run_cmd(&hc_bin, &["--version".into()])
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| "unknown".into());

        let server = run_cmd(&hc_bin, &["server".into(), "status".into(), "--json".into()])
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok());

        let machines = run_cmd(&hc_bin, &["machine".into(), "ls".into(), "--json".into()])
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("machines").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default();

        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let cfg_path = PathBuf::from(&home).join(".config/herdr-core/config.toml");
        let config_toml = std::fs::read_to_string(&cfg_path).unwrap_or_default();

        Ok(HcInfo {
            cli_version,
            hc_bin,
            server,
            machines,
            config_path: cfg_path.to_string_lossy().into_owned(),
            config_toml,
        })
    }).await
}

#[tauri::command]
pub(crate) async fn hc_server_action(action: String, hc_client: State<'_, HcClient>) -> Result<String, String> {
    if !matches!(action.as_str(), "start" | "stop" | "restart") {
        return Err(format!("invalid server action: {action}"));
    }
    let client = hc_client.inner().clone();
    blocking(move || {
        if action != "start" {
            client.reset();
        }
        run_cmd(&find_hc(), &["server".into(), action])
    }).await
}

/// Whether hc can be run. Without it Sash cannot start a terminal, so the first screen offers to install it.
#[tauri::command]
pub(crate) async fn hc_installed() -> Result<bool, String> {
    blocking(|| Ok(run_cmd(&find_hc(), &["--version".into()]).is_ok())).await
}

/// Herdr's own installer: it puts hc into ~/.local/bin and checks the download's sha256.
pub(crate) const HC_INSTALL_CMD: &str = "curl -fsSL https://releases.herdr.dev/core/install.sh | sh";

#[tauri::command]
pub(crate) fn hc_install_command() -> &'static str {
    HC_INSTALL_CMD
}

#[tauri::command]
pub(crate) async fn hc_install() -> Result<String, String> {
    blocking(|| run_cmd("sh", &["-c".into(), HC_INSTALL_CMD.into()])).await
}

#[tauri::command]
pub(crate) async fn hc_update_cli() -> Result<String, String> {
    blocking(|| run_cmd(&find_hc(), &["update".into()])).await
}

#[tauri::command]
pub(crate) async fn hc_terminal_keep(
    app: AppHandle,
    hc_client: State<'_, HcClient>,
    address: String,
    keep: bool,
) -> Result<Value, String> {
    validate_non_flag(&address, "terminal address")?;
    hc_rpc(app, &hc_client, "terminal.keep", serde_json::json!({ "terminal": address, "keep": keep }), 8).await
}

#[derive(Clone, Serialize)]
pub(crate) struct KnownAgent {
    pub(crate) cmd: String,
    pub(crate) label: String,
    pub(crate) installed: bool,
    pub(crate) is_template: bool,
    pub(crate) description: Option<String>,
}

pub(crate) static KNOWN_AGENTS_CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<KnownAgent>)>>> =
    OnceLock::new();

#[tauri::command]
pub(crate) async fn known_agents(
    app: AppHandle,
    hc_client: State<'_, HcClient>,
    machine: Option<String>,
) -> Result<Vec<KnownAgent>, String> {
    let client = hc_client.inner().clone();
    blocking(move || {
        let m_opt = machine
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let cache_key = m_opt.clone().unwrap_or_else(|| "__local__".to_string());
        let cache = KNOWN_AGENTS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));

        let mut base_agents: Option<Vec<KnownAgent>> = cache.lock().ok().and_then(|map| {
            map.get(&cache_key).and_then(|(ts, items)| {
                if ts.elapsed() < Duration::from_secs(60) {
                    Some(items.clone())
                } else {
                    None
                }
            })
        });

        if base_agents.is_none() {
            const PRESETS: &[(&str, &str)] = &[
                ("claude", "Claude"),
                ("agy", "Antigravity"),
                ("codex", "Codex"),
                ("gemini", "Gemini"),
                ("opencode", "OpenCode"),
            ];
            let probe = r#"for c in claude agy codex gemini opencode; do if command -v "$c" >/dev/null 2>&1; then printf '%s\n' "$c"; fi; done"#;
            let raw = if let Some(ref m) = m_opt {
                // Login shell first on remote host so ~/.local/bin / nvm / cargo PATH entries are present.
                run_shell_at(
                    "~",
                    Some(m.as_str()),
                    &format!("sh -lc '{}' 2>/dev/null || {{ {probe}; }}", probe.replace('\'', "'\\''")),
                    &[],
                )?
            } else {
                program("sh")
                    .args(["-lc", probe])
                    .stdin(Stdio::null())
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
                    .unwrap_or_else(|| run_shell_at("~", None, probe, &[]).unwrap_or_default())
            };
            let found: std::collections::HashSet<&str> = raw
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            let list: Vec<KnownAgent> = PRESETS
                .iter()
                .map(|(cmd, label)| KnownAgent {
                    cmd: (*cmd).to_string(),
                    label: (*label).to_string(),
                    installed: found.contains(*cmd),
                    is_template: false,
                    description: None,
                })
                .collect();
            if let Ok(mut map) = cache.lock() {
                map.insert(cache_key, (Instant::now(), list.clone()));
            }
            base_agents = Some(list);
        }

        let mut out = base_agents.unwrap_or_default();
        if let Ok(tpl_val) = client.rpc(
            &find_hc(),
            Some(&app),
            "templates.list",
            serde_json::json!({}),
            Duration::from_secs(5),
        ) {
            if let Some(arr) = tpl_val.get("templates").and_then(|v| v.as_array()) {
                for t in arr {
                    let Some(name) = t.get("name").and_then(|v| v.as_str()).map(str::trim) else {
                        continue;
                    };
                    if name.is_empty() {
                        continue;
                    }
                    let desc = t
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    out.push(KnownAgent {
                        cmd: name.to_string(),
                        label: name.to_string(),
                        installed: true,
                        is_template: true,
                        description: desc,
                    });
                }
            }
        }
        Ok(out)
    }).await
}
