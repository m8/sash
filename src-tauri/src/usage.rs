use crate::shell::program;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct QuotaBucket {
    pub id: String,
    pub group: String,
    pub window: String, // "5h" | "weekly"
    pub remaining_pct: f64,
    pub resets_at_ms: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SubscriptionProvider {
    pub id: String,
    pub name: String,
    pub plan: Option<String>,
    pub status: String, // "ok" | "cached" | "expired" | "unavailable"
    pub detail: Option<String>,
    pub buckets: Vec<QuotaBucket>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SubscriptionUsageReport {
    pub fetched_at_ms: i64,
    pub providers: Vec<SubscriptionProvider>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Converts civil Y-M-D to days since 1970-01-01 (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m_adj = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * m_adj + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

/// Parses RFC-3339 / ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SS(.sss)?(Z|+HH:MM|-HH:MM)`).
pub fn parse_iso_utc_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    let t_pos = s.find(['T', 't', ' '])?;
    let date_part = &s[..t_pos];
    let rest = &s[t_pos + 1..];

    let mut dp = date_part.split('-');
    let year: i64 = dp.next()?.parse().ok()?;
    let month: u32 = dp.next()?.parse().ok()?;
    let day: u32 = dp.next()?.parse().ok()?;
    if dp.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (time_part, offset_secs) = if let Some(stripped) = rest.strip_suffix(['Z', 'z']) {
        (stripped, 0i64)
    } else if let Some(idx) = rest.rfind(['+', '-']) {
        let sign = if rest.as_bytes()[idx] == b'-' { -1i64 } else { 1i64 };
        let off_str = &rest[idx + 1..];
        let mut op = off_str.split(':');
        let oh: i64 = op.next()?.parse().ok()?;
        let om: i64 = op.next().unwrap_or("0").parse().ok()?;
        (&rest[..idx], sign * (oh * 3600 + om * 60))
    } else {
        (rest, 0i64)
    };

    let (hms_part, millis) = match time_part.split_once('.') {
        Some((hms, frac)) => {
            let digits: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
            let mut padded = format!("{:0<3}", digits);
            padded.truncate(3);
            let ms: i64 = padded.parse().unwrap_or(0);
            (hms, ms)
        }
        None => (time_part, 0i64),
    };

    let mut tp = hms_part.split(':');
    let hour: i64 = tp.next()?.parse().ok()?;
    let min: i64 = tp.next()?.parse().ok()?;
    let sec: i64 = tp.next()?.parse().ok()?;
    if tp.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }

    let days = days_from_civil(year, month, day);
    let secs = days * 86400 + hour * 3600 + min * 60 + sec - offset_secs;
    Some(secs * 1000 + millis)
}

fn run_command_with_timeout(cmd: &mut Command, timeout: Duration) -> Result<Vec<u8>, String> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("spawn failed: {e}"))?;

    let stdout = child.stdout.take();
    let handle = std::thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout {
            let _ = std::io::Read::read_to_end(&mut out, &mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = handle.join().unwrap_or_default();
                if status.success() {
                    return Ok(bytes);
                }
                return Err(format!("exit status {status}"));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = handle.join();
                    return Err("command timed out".to_string());
                }
                std::thread::sleep(Duration::from_millis(30));
            }
            Err(e) => {
                let _ = handle.join();
                return Err(format!("wait failed: {e}"));
            }
        }
    }
}

/// Fetches JSON via curl passing headers through `--config -` stdin so tokens never appear in argv.
fn curl_get_json_with_headers(
    url: &str,
    headers: &[(&str, &str)],
    timeout_secs: u64,
) -> Result<(u16, Value), String> {
    let mut child = program("curl")
        .args([
            "-sS",
            "--max-time",
            &timeout_secs.to_string(),
            "-w",
            "\n%{http_code}",
            "--config",
            "-",
            url,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("curl spawn failed: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        for (k, v) in headers {
            let clean_k: String = k.chars().filter(|c| *c != '\r' && *c != '\n').collect();
            let clean_v: String = v.chars().filter(|c| *c != '\r' && *c != '\n').collect();
            let escaped = format!("{clean_k}: {clean_v}")
                .replace('\\', "\\\\")
                .replace('"', "\\\"");
            let _ = writeln!(stdin, "header = \"{escaped}\"");
        }
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("curl wait failed: {e}"))?;
    if !output.status.success() && output.stdout.is_empty() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let trimmed = text.trim_end_matches(['\r', '\n']);
    let (body, code_str) = match trimmed.rsplit_once('\n') {
        Some((b, c)) => (b, c.trim()),
        None => ("", trimmed.trim()),
    };
    let status: u16 = code_str.parse().unwrap_or(0);
    if !(200..300).contains(&status) {
        return Ok((status, Value::Null));
    }
    let val = serde_json::from_str::<Value>(body).map_err(|e| format!("invalid json: {e}"))?;
    Ok((status, val))
}

fn find_agy() -> Option<PathBuf> {
    if let Some(home) = home_dir() {
        let local = home.join(".local/bin/agy");
        if local.is_file() {
            return Some(local);
        }
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let p = dir.join("agy");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

pub fn parse_agy_usage_json(val: &Value) -> Vec<QuotaBucket> {
    let mut out = Vec::new();
    let Some(groups) = val
        .get("command")
        .and_then(|c| c.get("data"))
        .and_then(|d| d.get("groups"))
        .and_then(|g| g.as_array())
    else {
        return out;
    };

    for g in groups {
        let raw_name = g.get("name").and_then(|v| v.as_str()).unwrap_or("AGY");
        let group_label = match raw_name {
            "Gemini Models" => "AGY Gemini".to_string(),
            "Claude and GPT models" => "AGY Cl/GPT".to_string(),
            other => other.to_string(),
        };
        let Some(buckets) = g.get("buckets").and_then(|v| v.as_array()) else {
            continue;
        };
        for b in buckets {
            let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let window = b.get("window").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if id.is_empty() || (window != "5h" && window != "weekly") {
                continue;
            }
            let frac = b
                .get("remaining_fraction")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let remaining_pct = (frac * 100.0).clamp(0.0, 100.0);
            let resets_at_ms = b
                .get("reset_time")
                .and_then(|v| v.as_str())
                .and_then(parse_iso_utc_ms);
            out.push(QuotaBucket {
                id,
                group: group_label.clone(),
                window,
                remaining_pct,
                resets_at_ms,
            });
        }
    }
    out
}

fn probe_antigravity() -> SubscriptionProvider {
    let Some(agy_bin) = find_agy() else {
        return no_quota("antigravity", "Antigravity", None, "unavailable", None);
    };

    let mut cmd = program(agy_bin);
    cmd.args(["usage", "--json"]);
    match run_command_with_timeout(&mut cmd, Duration::from_secs(10)) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(val) => {
                let buckets = parse_agy_usage_json(&val);
                let ok = !buckets.is_empty();
                SubscriptionProvider {
                    id: "antigravity".to_string(),
                    name: "Antigravity".to_string(),
                    plan: None,
                    status: if ok { "ok" } else { "unavailable" }.to_string(),
                    detail: None,
                    buckets,
                }
            }
            Err(e) => no_quota("antigravity", "Antigravity", None, "unavailable", Some(format!("parse error: {e}"))),
        },
        Err(e) => no_quota("antigravity", "Antigravity", None, "unavailable", Some(e)),
    }
}

/// A provider without quota numbers: not installed, signed out or not reachable.
fn no_quota(
    id: &str,
    name: &str,
    plan: Option<String>,
    status: &str,
    detail: Option<String>,
) -> SubscriptionProvider {
    SubscriptionProvider {
        id: id.to_string(),
        name: name.to_string(),
        plan,
        status: status.to_string(),
        detail,
        buckets: Vec::new(),
    }
}

/// The plan name in a Codex answer, and the title of its quota group.
fn codex_plan(val: &Value) -> (Option<String>, String) {
    let plan = val
        .get("plan_type")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(capitalize_word);
    let group = match &plan {
        Some(p) => format!("Codex {p}"),
        None => "Codex".to_string(),
    };
    (plan, group)
}

fn capitalize_word(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str().to_lowercase()),
        None => String::new(),
    }
}

pub fn parse_codex_wham_json(val: &Value) -> SubscriptionProvider {
    let (plan, group) = codex_plan(val);
    let mut buckets = Vec::new();
    if let Some(rl) = val.get("rate_limit") {
        for (key, win, id) in [
            ("primary_window", "5h", "codex-5h"),
            ("secondary_window", "weekly", "codex-weekly"),
        ] {
            if let Some(w) = rl.get(key) {
                let used = w
                    .get("used_percent")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let resets_at_ms = w
                    .get("reset_at")
                    .and_then(|v| v.as_i64())
                    .map(|sec| sec * 1000);
                buckets.push(QuotaBucket {
                    id: id.to_string(),
                    group: group.clone(),
                    window: win.to_string(),
                    remaining_pct: (100.0 - used).clamp(0.0, 100.0),
                    resets_at_ms,
                });
            }
        }
    }
    SubscriptionProvider {
        id: "codex".to_string(),
        name: "Codex".to_string(),
        plan,
        status: if buckets.is_empty() {
            "unavailable"
        } else {
            "ok"
        }
        .to_string(),
        detail: None,
        buckets,
    }
}

pub fn parse_codex_session_rate_limits(val: &Value, now_epoch_ms: i64) -> Option<SubscriptionProvider> {
    let rl = val.get("payload")?.get("rate_limits")?;
    let (plan, group) = codex_plan(rl);

    let mut buckets = Vec::new();
    for (key, win, id) in [
        ("primary", "5h", "codex-5h"),
        ("secondary", "weekly", "codex-weekly"),
    ] {
        if let Some(w) = rl.get(key) {
            if w.is_null() {
                continue;
            }
            let used = w
                .get("used_percent")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let reset_ms = w
                .get("resets_at")
                .and_then(|v| v.as_i64())
                .map(|sec| sec * 1000);
            let (remaining_pct, resets_at_ms) = match reset_ms {
                Some(ms) if ms <= now_epoch_ms => (100.0, None),
                other => ((100.0 - used).clamp(0.0, 100.0), other),
            };
            buckets.push(QuotaBucket {
                id: id.to_string(),
                group: group.clone(),
                window: win.to_string(),
                remaining_pct,
                resets_at_ms,
            });
        }
    }
    if buckets.is_empty() {
        return None;
    }
    Some(SubscriptionProvider {
        id: "codex".to_string(),
        name: "Codex".to_string(),
        plan,
        status: "cached".to_string(),
        detail: Some("From latest local Codex session".to_string()),
        buckets,
    })
}

fn collect_jsonl_files(dir: &Path, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_jsonl_files(&p, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let mtime = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            out.push((mtime, p));
        }
    }
}

fn probe_codex_cached_session(home: &Path, now_epoch_ms: i64) -> Option<SubscriptionProvider> {
    let sessions_dir = home.join(".codex/sessions");
    if !sessions_dir.is_dir() {
        return None;
    }
    let mut files = Vec::new();
    collect_jsonl_files(&sessions_dir, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    for (_, path) in files.into_iter().take(5) {
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let mut latest_rl: Option<Value> = None;
        for line in content.lines() {
            if line.contains("\"rate_limits\"") {
                if let Ok(val) = serde_json::from_str::<Value>(line) {
                    if val
                        .get("payload")
                        .and_then(|p| p.get("rate_limits"))
                        .map(|r| !r.is_null())
                        .unwrap_or(false)
                    {
                        latest_rl = Some(val);
                    }
                }
            }
        }
        if let Some(val) = latest_rl {
            if let Some(prov) = parse_codex_session_rate_limits(&val, now_epoch_ms) {
                return Some(prov);
            }
        }
    }
    None
}

fn probe_codex(now_epoch_ms: i64) -> SubscriptionProvider {
    let Some(home) = home_dir() else {
        return no_quota("codex", "Codex", None, "unavailable", None);
    };

    let auth_path = home.join(".codex/auth.json");
    if let Ok(raw) = fs::read_to_string(&auth_path) {
        if let Ok(auth) = serde_json::from_str::<Value>(&raw) {
            let token = auth
                .get("tokens")
                .and_then(|t| t.get("access_token"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let account_id = auth
                .get("tokens")
                .and_then(|t| t.get("account_id"))
                .and_then(|v| v.as_str());
            if !token.is_empty() {
                let auth_hdr = format!("Bearer {token}");
                let mut hdrs = vec![
                    ("Authorization", auth_hdr.as_str()),
                    ("Accept", "application/json"),
                    ("User-Agent", "codex-cli"),
                ];
                if let Some(acc) = account_id.filter(|s| !s.is_empty()) {
                    hdrs.push(("ChatGPT-Account-Id", acc));
                }
                if let Ok((200..300, body)) = curl_get_json_with_headers(
                    "https://chatgpt.com/backend-api/wham/usage",
                    &hdrs,
                    6,
                ) {
                    let parsed = parse_codex_wham_json(&body);
                    if !parsed.buckets.is_empty() {
                        return parsed;
                    }
                }
            }
        }
    }

    if let Some(cached) = probe_codex_cached_session(&home, now_epoch_ms) {
        return cached;
    }

    no_quota("codex", "Codex", None, "unavailable", None)
}

pub fn format_claude_plan_label(sub_type: Option<&str>, tier: Option<&str>) -> Option<String> {
    let sub = sub_type.map(str::trim).filter(|s| !s.is_empty())?;
    let base = capitalize_word(sub);
    if let Some(t) = tier {
        for part in t.split('_') {
            if part.ends_with('x') && part[..part.len() - 1].chars().all(|c| c.is_ascii_digit()) {
                return Some(format!("{base} {part}"));
            }
        }
    }
    Some(base)
}

pub fn parse_claude_usage_json(val: &Value, plan: Option<String>) -> SubscriptionProvider {
    let group = match &plan {
        Some(p) => format!("Claude {p}"),
        None => "Claude".to_string(),
    };
    let mut buckets = Vec::new();
    for (key, win, id) in [
        ("five_hour", "5h", "claude-5h"),
        ("seven_day", "weekly", "claude-weekly"),
    ] {
        if let Some(w) = val.get(key) {
            if w.is_null() {
                continue;
            }
            let used = w
                .get("utilization")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let resets_at_ms = w
                .get("resets_at")
                .and_then(|v| v.as_str())
                .and_then(parse_iso_utc_ms);
            buckets.push(QuotaBucket {
                id: id.to_string(),
                group: group.clone(),
                window: win.to_string(),
                remaining_pct: (100.0 - used).clamp(0.0, 100.0),
                resets_at_ms,
            });
        }
    }
    SubscriptionProvider {
        id: "claude".to_string(),
        name: "Claude".to_string(),
        plan,
        status: if buckets.is_empty() {
            "unavailable"
        } else {
            "ok"
        }
        .to_string(),
        detail: None,
        buckets,
    }
}

fn probe_claude(now_epoch_ms: i64) -> SubscriptionProvider {
    let Some(home) = home_dir() else {
        return no_quota("claude", "Claude", None, "unavailable", None);
    };

    let cred_path = home.join(".claude/.credentials.json");
    let Ok(raw) = fs::read_to_string(&cred_path) else {
        return no_quota("claude", "Claude", None, "unavailable", None);
    };

    let Ok(cred) = serde_json::from_str::<Value>(&raw) else {
        return no_quota("claude", "Claude", None, "unavailable", None);
    };

    let Some(oauth) = cred.get("claudeAiOauth") else {
        return no_quota("claude", "Claude", None, "unavailable", None);
    };

    let plan = format_claude_plan_label(
        oauth.get("subscriptionType").and_then(|v| v.as_str()),
        oauth.get("rateLimitTier").and_then(|v| v.as_str()),
    );
    let token = oauth
        .get("accessToken")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let expires_at = oauth.get("expiresAt").and_then(|v| v.as_i64()).unwrap_or(0);

    // Never touch or rotate Claude refresh tokens cleanly from a passive status widget.
    if token.is_empty() || (expires_at > 0 && expires_at <= now_epoch_ms) {
        return no_quota("claude", "Claude", plan, "expired", Some("Open claude to refresh".to_string()));
    }

    let auth_hdr = format!("Bearer {token}");
    let hdrs = [
        ("Authorization", auth_hdr.as_str()),
        ("anthropic-beta", "oauth-2025-04-20"),
        ("Accept", "application/json"),
        ("User-Agent", "claude-code/2.1"),
    ];
    match curl_get_json_with_headers("https://api.anthropic.com/api/oauth/usage", &hdrs, 6) {
        Ok((200..300, body)) => parse_claude_usage_json(&body, plan),
        Ok((401 | 403, _)) => no_quota("claude", "Claude", plan, "expired", Some("Open claude to refresh".to_string())),
        Ok((code, _)) => no_quota("claude", "Claude", plan, "unavailable", Some(format!("HTTP {code}"))),
        Err(e) => no_quota("claude", "Claude", plan, "unavailable", Some(e)),
    }
}

/// A provider that is not set up here is left out. One that failed to answer has a `detail` and stays.
fn is_shown(p: &SubscriptionProvider) -> bool {
    p.status != "unavailable" || !p.buckets.is_empty() || p.detail.is_some()
}

pub fn collect_subscription_usage() -> SubscriptionUsageReport {
    let t0 = now_ms();
    let (agy, codex, claude) = std::thread::scope(|s| {
        let h_agy = s.spawn(probe_antigravity);
        let h_codex = s.spawn(|| probe_codex(t0));
        let h_claude = s.spawn(|| probe_claude(t0));
        (
            h_agy.join().unwrap_or_else(|_| no_quota("antigravity", "Antigravity", None, "unavailable", None)),
            h_codex.join().unwrap_or_else(|_| no_quota("codex", "Codex", None, "unavailable", None)),
            h_claude.join().unwrap_or_else(|_| no_quota("claude", "Claude", None, "unavailable", None)),
        )
    });

    let providers = [agy, codex, claude]
        .into_iter()
        .filter(is_shown)
        .collect();

    SubscriptionUsageReport {
        fetched_at_ms: now_ms(),
        providers,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_iso_utc_ms_handles_z_fractional_and_offsets() {
        // Known epoch for 2026-12-20T17:41:26Z verified cleanly
        let ms = parse_iso_utc_ms("2026-12-20T17:41:26Z").unwrap();
        assert_eq!(ms, 1_797_788_486_000);
        let ms_frac = parse_iso_utc_ms("2026-12-20T17:41:26.250Z").unwrap();
        assert_eq!(ms_frac, 1_797_788_486_250);
        let ms_off = parse_iso_utc_ms("2026-12-20T18:41:26+01:00").unwrap();
        assert_eq!(ms_off, ms);
        assert!(parse_iso_utc_ms("invalid").is_none());
    }

    #[test]
    fn parse_agy_usage_json_extracts_gemini_and_claude_gpt_buckets() {
        let sample = json!({
            "command": {
                "name": "usage",
                "data": {
                    "groups": [
                        {
                            "name": "Gemini Models",
                            "buckets": [
                                {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.3847, "reset_time": "2026-12-20T17:41:26Z"},
                                {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.9804, "reset_time": "2026-12-16T12:46:22Z"}
                            ]
                        },
                        {
                            "name": "Claude and GPT models",
                            "buckets": [
                                {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 0.5, "reset_time": "2026-12-22T10:00:18Z"},
                                {"id": "3p-5h", "window": "5h", "remaining_fraction": 1.0}
                            ]
                        }
                    ]
                }
            }
        });
        let buckets = parse_agy_usage_json(&sample);
        assert_eq!(buckets.len(), 4);
        assert_eq!(buckets[0].group, "AGY Gemini");
        assert_eq!(buckets[0].window, "weekly");
        assert!((buckets[0].remaining_pct - 38.47).abs() < 0.01);
        assert_eq!(buckets[0].resets_at_ms, Some(1_797_788_486_000));
        assert_eq!(buckets[2].group, "AGY Cl/GPT");
        assert_eq!(buckets[3].window, "5h");
        assert_eq!(buckets[3].remaining_pct, 100.0);
        assert_eq!(buckets[3].resets_at_ms, None);
    }

    #[test]
    fn parse_codex_wham_and_session_fallback_work() {
        let wham = json!({
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": {"used_percent": 0, "reset_at": 1797425642},
                "secondary_window": {"used_percent": 25, "reset_at": 1797670863}
            }
        });
        let prov = parse_codex_wham_json(&wham);
        assert_eq!(prov.plan.as_deref(), Some("Plus"));
        assert_eq!(prov.status, "ok");
        assert_eq!(prov.buckets.len(), 2);
        assert_eq!(prov.buckets[0].group, "Codex Plus");
        assert_eq!(prov.buckets[0].remaining_pct, 100.0);
        assert_eq!(prov.buckets[1].window, "weekly");
        assert_eq!(prov.buckets[1].remaining_pct, 75.0);

        let sess = json!({
            "payload": {
                "rate_limits": {
                    "plan_type": "plus",
                    "primary": {"used_percent": 58.0, "resets_at": 1797341529},
                    "secondary": {"used_percent": 25.0, "resets_at": 1797670862}
                }
            }
        });
        // Check with now after primary reset (5h reset already elapsed) -> primary clamps to 100%
        let cached = parse_codex_session_rate_limits(&sess, 1_797_400_000_000).unwrap();
        assert_eq!(cached.status, "cached");
        assert_eq!(cached.buckets[0].remaining_pct, 100.0);
        assert_eq!(cached.buckets[0].resets_at_ms, None);
        assert_eq!(cached.buckets[1].remaining_pct, 75.0);
    }

    #[test]
    fn a_provider_that_failed_to_answer_stays_in_the_list() {
        assert!(is_shown(&no_quota("claude", "Claude", None, "unavailable", Some("HTTP 429".into()))));
        assert!(!is_shown(&no_quota("claude", "Claude", None, "unavailable", None)));
    }

    #[test]
    fn parse_claude_usage_and_plan_label() {
        assert_eq!(
            format_claude_plan_label(Some("max"), Some("default_claude_max_20x")).as_deref(),
            Some("Max 20x")
        );
        assert_eq!(
            format_claude_plan_label(Some("pro"), None).as_deref(),
            Some("Pro")
        );
        let claude = json!({
            "five_hour": {"utilization": 12.0, "resets_at": "2026-12-16T13:00:00Z"},
            "seven_day": {"utilization": 45.5, "resets_at": "2026-12-21T00:00:00Z"}
        });
        let prov = parse_claude_usage_json(&claude, Some("Max 20x".into()));
        assert_eq!(prov.status, "ok");
        assert_eq!(prov.buckets.len(), 2);
        assert_eq!(prov.buckets[0].group, "Claude Max 20x");
        assert!((prov.buckets[0].remaining_pct - 88.0).abs() < 0.01);
        assert!((prov.buckets[1].remaining_pct - 54.5).abs() < 0.01);
    }
}
