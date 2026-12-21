//! Sync of Spaces with Herdr's `herdr-app` document.

use super::*;

pub(crate) fn hc_rpc_batch(hc_bin: &str, requests: &[Value]) -> Result<Vec<Value>, String> {
    if requests.is_empty() {
        return Ok(Vec::new());
    }
    let mut payload = String::new();
    for req in requests {
        payload.push_str(&serde_json::to_string(req).map_err(|e| e.to_string())?);
        payload.push('\n');
    }
    let stdout = run_cmd_stdin(hc_bin, &["connect".into()], payload.as_bytes())?;
    let mut responses = Vec::new();
    for line in stdout.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(t) {
            responses.push(v);
        }
    }
    if responses.is_empty() {
        return Err("hc connect returned no JSON-RPC responses".into());
    }
    Ok(responses)
}

#[tauri::command]
pub(crate) async fn hc_herdr_spaces() -> Result<Value, String> {
    blocking(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let hc_bin = find_hc();

        let machines = run_cmd(&hc_bin, &["machine".into(), "ls".into(), "--json".into()])
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("machines").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default();

        let mut remote_names: Vec<String> = Vec::new();
        for m in machines {
            let state = m.get("state").and_then(|v| v.as_str()).unwrap_or("");
            if state == "connected" || state == "online" {
                if let Some(name) = m.get("name").and_then(|v| v.as_str()) {
                    remote_names.push(name.to_string());
                }
            }
        }

        // Batch all doc.get("herdr-app") calls over a single fast `hc connect` pipe!
        let mut reqs: Vec<Value> = vec![serde_json::json!({
            "jsonrpc": "2.0",
            "id": 0,
            "method": "doc.get",
            "params": { "name": "herdr-app" }
        })];
        for (i, m) in remote_names.iter().enumerate() {
            reqs.push(serde_json::json!({
                "jsonrpc": "2.0",
                "id": i + 1,
                "method": "doc.get",
                "params": { "name": "herdr-app", "on": m }
            }));
        }

        let resps = hc_rpc_batch(&hc_bin, &reqs).unwrap_or_default();
        let mut local_spaces: Vec<Value> = Vec::new();
        let mut remotes = serde_json::Map::new();
        let mut versions = serde_json::Map::new();

        for resp in resps {
            let Some(id) = resp.get("id").and_then(|v| v.as_u64()) else {
                continue;
            };
            let Some(res) = resp.get("result") else {
                continue;
            };
            let ver = res.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
            let spaces = res
                .get("value")
                .and_then(|v| v.get("spaces"))
                .and_then(|s| s.as_array())
                .cloned()
                .unwrap_or_default();
            if id == 0 {
                versions.insert("__local__".into(), Value::Number(ver.into()));
                local_spaces = spaces;
            } else if let Some(m) = remote_names.get((id - 1) as usize) {
                versions.insert(m.clone(), Value::Number(ver.into()));
                remotes.insert(m.clone(), Value::Array(spaces));
            }
        }

        // Collect all terminal addresses referenced in Herdr spaces and fetch their live foreground.cwd
        fn collect_terms(node: &Value, machine: Option<&str>, out: &mut Vec<String>) {
            if let Some(t) = node
                .get("content")
                .and_then(|c| c.get("terminal"))
                .and_then(|v| v.as_str())
            {
                let addr = match machine {
                    Some(m) if !t.contains('/') => format!("{m}/{t}"),
                    _ => t.to_string(),
                };
                if !out.contains(&addr) {
                    out.push(addr);
                }
            }
            if let Some(children) = node.get("children").and_then(|v| v.as_array()) {
                for ch in children {
                    collect_terms(ch, machine, out);
                }
            }
        }

        let mut term_addrs: Vec<String> = Vec::new();
        for sp in &local_spaces {
            if let Some(tabs) = sp.get("tabs").and_then(|v| v.as_array()) {
                for tab in tabs {
                    if let Some(root) = tab.get("root") {
                        collect_terms(root, None, &mut term_addrs);
                    }
                }
            }
        }
        for (mach, list_val) in &remotes {
            if let Some(list) = list_val.as_array() {
                for sp in list {
                    if let Some(tabs) = sp.get("tabs").and_then(|v| v.as_array()) {
                        for tab in tabs {
                            if let Some(root) = tab.get("root") {
                                collect_terms(root, Some(mach.as_str()), &mut term_addrs);
                            }
                        }
                    }
                }
            }
        }

        let mut live_cwds = serde_json::Map::new();
        if !term_addrs.is_empty() {
            let t_reqs: Vec<Value> = term_addrs
                .iter()
                .enumerate()
                .map(|(i, addr)| {
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": i,
                        "method": "terminal.get",
                        "params": { "terminal": addr }
                    })
                })
                .collect();
            if let Ok(t_resps) = hc_rpc_batch(&hc_bin, &t_reqs) {
                for resp in t_resps {
                    let Some(id) = resp.get("id").and_then(|v| v.as_u64()) else {
                        continue;
                    };
                    let Some(addr) = term_addrs.get(id as usize) else {
                        continue;
                    };
                    let Some(res) = resp.get("result") else {
                        continue;
                    };
                    let fg_cwd = res
                        .get("foreground")
                        .and_then(|f| f.get("cwd"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .or_else(|| res.get("cwd").and_then(|v| v.as_str()).filter(|s| !s.is_empty()));
                    if let Some(cwd) = fg_cwd {
                        live_cwds.insert(addr.clone(), Value::String(cwd.to_string()));
                    }
                }
            }
        }

        // Space colors from ~/.config/herdr-app/shared.json
        let shared_path = PathBuf::from(&home).join(".config/herdr-app/shared.json");
        let colors = std::fs::read_to_string(&shared_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("space.colors").cloned())
            .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

        Ok(serde_json::json!({
            "local": local_spaces,
            "remotes": Value::Object(remotes),
            "versions": Value::Object(versions),
            "liveCwds": Value::Object(live_cwds),
            "colors": colors,
        }))
    }).await
}

#[tauri::command]
pub(crate) async fn hc_herdr_sync_space(
    action: String,
    machine: Option<String>,
    herdr_id: String,
    name: String,
    folder: String,
) -> Result<String, String> {
    blocking(move || {
        let hc_bin = find_hc();
        let mut get_params = serde_json::Map::new();
        get_params.insert("name".into(), Value::String("herdr-app".into()));
        if let Some(m) = machine.as_deref().filter(|s| !s.is_empty()) {
            get_params.insert("on".into(), Value::String(m.into()));
        }

        let get_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "doc.get",
            "params": Value::Object(get_params.clone()),
        });
        let resps = hc_rpc_batch(&hc_bin, &[get_req])?;
        let res = resps
            .first()
            .and_then(|r| r.get("result"))
            .ok_or_else(|| "doc.get returned no result".to_string())?;
        let version = res.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let mut doc_val = res
            .get("value")
            .cloned()
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({ "spaces": [] }));

        let spaces = doc_val
            .as_object_mut()
            .unwrap()
            .entry("spaces")
            .or_insert_with(|| Value::Array(Vec::new()))
            .as_array_mut()
            .ok_or_else(|| "herdr-app spaces is not an array".to_string())?;

        let trimmed_f = folder.trim_end_matches('/');
        let norm_folder = if trimmed_f.is_empty() && folder.starts_with('/') {
            "/".to_string()
        } else {
            trimmed_f.to_string()
        };
        if action == "delete" {
            spaces.retain(|s| s.get("id").and_then(|v| v.as_str()) != Some(herdr_id.as_str()));
        } else {
            let existing = spaces
                .iter_mut()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(herdr_id.as_str()));
            if let Some(sp_obj) = existing.and_then(|v| v.as_object_mut()) {
                sp_obj.insert("name".into(), Value::String(name));
                sp_obj.insert("folder".into(), Value::String(norm_folder));
            } else {
                spaces.push(serde_json::json!({
                    "id": herdr_id,
                    "name": name,
                    "folder": norm_folder,
                    "tabs": [],
                }));
            }
        }

        let mut set_params = get_params;
        set_params.insert("value".into(), doc_val);
        set_params.insert("version".into(), Value::Number(version.into()));

        let set_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "doc.set",
            "params": Value::Object(set_params),
        });
        let set_resps = hc_rpc_batch(&hc_bin, &[set_req])?;
        if let Some(err) = set_resps.first().and_then(|r| r.get("error")) {
            return Err(format!("doc.set failed: {err}"));
        }
        if set_resps.first().and_then(|r| r.get("result")).is_none() {
            return Err("doc.set returned no result".into());
        }
        Ok(herdr_id)
    }).await
}
