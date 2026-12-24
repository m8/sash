//! File operations: list, read, upload and download. What changes files goes through `fs`.

use super::*;

pub(crate) fn expand_local_path(path: &str) -> PathBuf {
    if path == "~" {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home);
        }
    } else if let Some(rest) = path.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(path)
}

#[tauri::command]
pub(crate) async fn file_stat(path: String, machine: Option<String>) -> Result<String, String> {
    blocking(move || {
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            let hc = find_hc();
            if let Some(client) = GLOBAL_HC_CLIENT.get() {
                let bytes = client.machine_exec(
                    &hc,
                    GLOBAL_APP_HANDLE.get(),
                    &m,
                    vec!["stat".into(), "-c".into(), "%Y:%s".into(), "--".into(), path],
                    None,
                    Duration::from_secs(15),
                )?;
                return Ok(String::from_utf8_lossy(&bytes).trim().to_string());
            }
            let out = run_cmd(
                &hc,
                &[
                    "exec".into(),
                    "--on".into(),
                    m,
                    "--".into(),
                    "stat".into(),
                    "-c".into(),
                    "%Y:%s".into(),
                    "--".into(),
                    path,
                ],
            )?;
            Ok(out.trim().to_string())
        } else {
            let p = expand_local_path(&path);
            let meta = std::fs::metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            let nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos()) // whole seconds would miss two quick changes of the same length
                .unwrap_or(0);
            Ok(format!("{nanos}:{}", meta.len()))
        }
    }).await
}

#[tauri::command]
pub(crate) async fn file_read_b64(path: String, machine: Option<String>) -> Result<String, String> {
    blocking(move || {
        const MAX_BYTES: usize = 64 * 1024 * 1024;
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            // Stream directly via `hc exec --on <m> -- cat -- <path>`: works on `--via` machines too,
            // avoids `/tmp` exposure, and eliminates `scp` glob/command injection!
            let hc = find_hc();
            let bytes = run_cmd_bytes(
                &hc,
                &[
                    "exec".into(),
                    "--on".into(),
                    m,
                    "--".into(),
                    "cat".into(),
                    "--".into(),
                    path,
                ],
            )?;
            if bytes.len() > MAX_BYTES {
                return Err(format!("file too large ({} bytes)", bytes.len()));
            }
            Ok(B64.encode(bytes))
        } else {
            let p = expand_local_path(&path);
            let meta = std::fs::metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            if meta.len() as usize > MAX_BYTES {
                return Err(format!("file too large ({} bytes)", meta.len()));
            }
            let bytes = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            Ok(B64.encode(bytes))
        }
    }).await
}

#[tauri::command]
pub(crate) async fn list_dir(
    path: String,
    machine: Option<String>,
    newest_first: Option<bool>,
) -> Result<Vec<String>, String> {
    let newest = newest_first.unwrap_or(false);
    blocking(move || {
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            let hc = find_hc();
            let out = run_cmd(
                &hc,
                &[
                    "exec".into(),
                    "--on".into(),
                    m,
                    "--".into(),
                    "sh".into(),
                    "-c".into(),
                    r#"p="$1"; case "$p" in "~") p="$HOME" ;; "~/"*) p="$HOME/${p#"~/"}" ;; esac; ls "$2" -- "$p""#.into(),
                    "sash".into(),
                    path,
                    ls_flags(newest).into(),
                ],
            )?;
            Ok(out
                .lines()
                .map(str::to_string) // a name may begin or end with a space
                .collect())
        } else {
            list_local_dir(&path, newest)
        }
    }).await
}

/// One name per line, dotfiles included, "/" after folders; optionally the last changed first.
pub(crate) fn ls_flags(newest_first: bool) -> &'static str {
    if newest_first { "-1Apt" } else { "-1Ap" }
}

pub(crate) fn list_local_dir(path: &str, newest_first: bool) -> Result<Vec<String>, String> {
    let p = expand_local_path(path);
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&p).map_err(|e| format!("{}: {e}", p.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let mut name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            name.push('/');
        }
        // Like `ls -t`: a link counts with its own time. Without a sort by time, no file is read.
        let time = newest_first.then(|| entry.metadata().and_then(|m| m.modified()).ok()).flatten();
        entries.push((std::cmp::Reverse(time), name));
    }
    entries.sort();
    Ok(entries.into_iter().map(|(_, name)| name).collect())
}

/// Lists up to 200 folders in one command. A remote command costs about 80 ms however small it is, so
/// one command per folder is slow. An entry is None when the folder cannot be read, or when it has
/// more than `limit` names (0 = no limit).
#[tauri::command]
pub(crate) async fn list_dirs(
    paths: Vec<String>,
    limit: u32,
    machine: Option<String>,
    newest_first: Option<bool>,
) -> Result<Vec<Option<Vec<String>>>, String> {
    let newest = newest_first.unwrap_or(false);
    if paths.len() > 200 {
        return Err("too many folders in one request".into());
    }
    blocking(move || {
        let fits = |v: &Vec<String>| limit == 0 || v.len() <= limit as usize;
        if paths.is_empty() || machine.as_deref().filter(|s| !s.is_empty()).is_none() {
            return Ok(paths.iter().map(|p| list_local_dir(p, newest).ok().filter(fits)).collect());
        }
        let mut args = vec![ls_flags(newest)];
        args.extend(paths.iter().map(String::as_str));
        let out = run_shell_at("/", machine.as_deref(), LIST_DIRS_SCRIPT, &args)?;
        Ok(parse_list_dirs(&out, paths.len())
            .into_iter()
            .map(|d| d.filter(fits))
            .collect())
    }).await
}

/// Prints every name with a leading "/", which no file name contains, then "OK" or "ERR" per folder.
pub(crate) const LIST_DIRS_SCRIPT: &str = r#"shift; flags="$1"; shift
for p in "$@"; do
  case "$p" in "~") p="$HOME" ;; "~/"*) p="$HOME/${p#"~/"}" ;; esac
  if [ -d "$p" ] && [ -r "$p" ]; then ls "$flags" -- "$p" 2>/dev/null | sed 's|^|/|'; echo OK; else echo ERR; fi
done"#;

pub(crate) fn parse_list_dirs(out: &str, count: usize) -> Vec<Option<Vec<String>>> {
    let mut dirs = Vec::with_capacity(count);
    let mut cur = Vec::new();
    for line in out.lines() {
        if let Some(name) = line.strip_prefix('/') {
            cur.push(name.to_string());
        } else {
            let names = std::mem::take(&mut cur);
            dirs.push((line == "OK").then_some(names));
        }
    }
    dirs.resize(count, None);
    dirs
}

/// The text of an `hc file read`, only when it is the whole file. hc stops at about 8 MB and still reports
/// success; saving such a text would delete the rest of the file.
pub(crate) fn whole_text(answer: &Value) -> Result<String, String> {
    let n = |key| answer.get(key).and_then(Value::as_u64);
    match (answer.get("text").and_then(Value::as_str), n("last"), n("lines")) {
        (Some(text), Some(last), Some(lines)) if last >= lines => Ok(text.to_string()),
        (Some(_), Some(last), Some(lines)) => {
            Err(format!("This file is too large to open from a machine: only {last} of {lines} lines arrived. Download it instead"))
        }
        _ => Err("hc did not say if this is the whole file, so it was not opened".into()),
    }
}

#[tauri::command]
pub(crate) async fn file_read_text(path: String, machine: Option<String>) -> Result<String, String> {
    blocking(move || {
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            let hc = find_hc();
            if let Some(client) = GLOBAL_HC_CLIENT.get() {
                if let Ok(val) = client.rpc(
                    &hc,
                    GLOBAL_APP_HANDLE.get(),
                    "file.read",
                    serde_json::json!({ "path": path, "on": m }),
                    Duration::from_secs(15),
                ) {
                    return whole_text(&val);
                }
            }
            let out = run_cmd(&hc, &["file", "read", "--json", "--on", &m, "--", &path].map(String::from))?;
            whole_text(&serde_json::from_str(&out).map_err(|e| format!("invalid hc file json: {e}"))?)
        } else {
            let p = expand_local_path(&path);
            std::fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))
        }
    }).await
}

/// scp reads `[a]`, `*` and `?` in a path on a machine as a pattern, and could bring another file.
pub(crate) fn scp_literal(path: &str) -> String {
    path.chars().flat_map(|c| "\\*?[]".contains(c).then_some('\\').into_iter().chain([c])).collect()
}

#[tauri::command]
pub(crate) async fn file_download(
    path: String,
    machine: Option<String>,
    dest_dir: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        let src_trimmed = path.trim_end_matches('/');
        if src_trimmed.is_empty() || src_trimmed == "/" || src_trimmed == "~" {
            return Err("refusing to download root or empty path".into());
        }

        let target_dir = match dest_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(d) => expand_local_path(d),
            None => expand_local_path("~/Downloads"),
        };
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("cannot create {}: {e}", target_dir.display()))?;
        if !target_dir.is_dir() {
            return Err(format!("{} is not a directory", target_dir.display()));
        }

        let name = src_trimmed.rsplit('/').next().unwrap_or(src_trimmed);
        // Downloaded into a folder of our own and then moved: a failure removes nothing else.
        let part = Part::new(&target_dir)?;
        let done = |item: PathBuf, name: &str| Ok(part.place(&item, &target_dir, name)?.to_string_lossy().into_owned());

        let remote = machine.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if remote.is_none() {
            // A link is followed: the download is the file itself.
            let src = expand_local_path(src_trimmed);
            let real = std::fs::canonicalize(&src).map_err(|e| format!("{}: {e}", src.display()))?;
            return done(cp(&real, &part.path(""), false)?, name);
        }

        let m_name = remote.unwrap();

        // Fast path: direct scp for plain SSH machines (handles arbitrarily large files & folders)
        if let Some(ssh_target) = resolve_hc_ssh_target(m_name) {
            let remote_spec = format!("{ssh_target}:{}", scp_literal(src_trimmed));
            let out = program("scp")
                .args([
                    "-r",
                    "-p",
                    "-q",
                    "-o",
                    "BatchMode=yes",
                    "-o",
                    "ConnectTimeout=10",
                    "-o",
                    "ServerAliveInterval=5",
                    "-o",
                    "ServerAliveCountMax=2",
                    "--",
                    &remote_spec,
                    &part.path(name).to_string_lossy(),
                ])
                .output();
            if let Ok(o) = out {
                if o.status.success() && part.path(name).symlink_metadata().is_ok() {
                    return done(part.path(name), name);
                }
            }
        }

        // Fallback path (works for --via machines too): stream via `hc exec --on <machine>`
        let hc = find_hc();
        let kind = run_shell_at(
            "/",
            Some(m_name),
            r#"if [ -d "$2" ]; then printf dir; elif [ -f "$2" ]; then printf file; else printf missing; fi"#,
            &[src_trimmed],
        )?;
        let remote_bytes = |script: &str, block: &str| {
            let args = ["exec", "--timeout", "600", "--on", m_name, "--", "sh", "-c", script, "_", src_trimmed, block];
            run_cmd_bytes(&hc, &args.map(String::from))
        };
        match kind.trim() {
            "missing" => return Err(format!("{m_name}:{src_trimmed} not found")),
            "dir" => {
                let tar_bytes = remote_bytes(r#"cd -- "$1" && d=$(pwd -P) && tar -czf - -C "$(dirname -- "$d")" -- "$(basename -- "$d")""#, "")?;
                done(part.write("folder.tar.gz", &tar_bytes)?, &format!("{name}.tar.gz"))
            }
            _ => {
                let whole = Part::new(&target_dir)?; // scp may have left a cut file in the other one
                let file = whole.write("file", b"")?;
                fetch_blocks(&file, |block| remote_bytes(r#"dd if="$1" bs=4194304 skip="$2" count=1 2>/dev/null"#, &block.to_string()))?;
                let size = remote_bytes(r#"wc -c < "$1""#, "")?;
                let got = std::fs::metadata(&file).map_err(|e| e.to_string())?.len();
                if String::from_utf8_lossy(&size).trim() != got.to_string() {
                    return Err(format!("{name} changed or arrived only in part, so nothing was saved. Try again"));
                }
                done(file, name)
            }
        }
    }).await
}

#[tauri::command]
pub(crate) async fn pick_local_paths(directory: Option<bool>) -> Result<Vec<String>, String> {
    let pick_dir = directory.unwrap_or(false);
    blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let script = if pick_dir {
                r#"set fs to choose folder with multiple selections allowed
set out to {}
repeat with f in fs
  set end of out to POSIX path of f
end repeat
set AppleScript's text item delimiters to linefeed
return out as text"#
            } else {
                r#"set fs to choose file with multiple selections allowed
set out to {}
repeat with f in fs
  set end of out to POSIX path of f
end repeat
set AppleScript's text item delimiters to linefeed
return out as text"#
            };
            let out = program("osascript")
                .args(["-e", script])
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("failed to launch file picker: {e}"))?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stderr.contains("-128") || stderr.to_lowercase().contains("cancel") {
                    return Ok(vec![]);
                }
                return Err(stderr.trim().to_string());
            }
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Ok(stdout
                .lines()
                .map(|l| l.trim_end_matches('/').to_string())
                .filter(|l| !l.is_empty())
                .collect());
        }

        #[cfg(not(target_os = "macos"))]
        {
            // Prefer zenity (standard on GNOME/GTK Linux); fall back to kdialog.
            let mut zenity_args = vec![
                "--file-selection",
                "--multiple",
                "--separator=\n",
            ];
            if pick_dir {
                zenity_args.push("--directory");
                zenity_args.push("--title=Upload Folder(s)");
            } else {
                zenity_args.push("--title=Upload File(s)");
            }
            let picked = |out: &std::process::Output| {
                String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(String::from)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
            };
            match program("zenity")
                .args(&zenity_args)
                .stdin(Stdio::null())
                .output()
            {
                Ok(out) => {
                    if out.status.success() {
                        return Ok(picked(&out));
                    }
                    // Exit code 1 means user cancelled.
                    if out.status.code() == Some(1) {
                        return Ok(vec![]);
                    }
                    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if err.is_empty() {
                        return Ok(vec![]);
                    }
                }
                Err(_) => {}
            }

            let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
            let kdialog_args: &[&str] = if pick_dir {
                &["--getexistingdirectory", &home]
            } else {
                &["--getopenfilename", &home, "--multiple", "--separate-output"]
            };
            let kdialog_res = program("kdialog").args(kdialog_args).stdin(Stdio::null()).output();
            if let Ok(out) = kdialog_res {
                if out.status.success() {
                    return Ok(picked(&out));
                }
                return Ok(vec![]);
            }

            Err("No native file picker (zenity or kdialog) found; drag and drop files into the Explorer instead.".into())
        }
    }).await
}

#[derive(Serialize)]
pub(crate) struct UploadResult {
    pub(crate) uploaded: Vec<String>,
    /// Names that are already there. Then nothing was copied: ask, and call again with `overwrite`.
    pub(crate) existing: Vec<String>,
}

/// Copies local files and folders into a folder of this computer or of a machine.
#[tauri::command]
pub(crate) async fn file_upload(
    local_paths: Vec<String>,
    dest_dir: String,
    overwrite: bool,
    machine: Option<String>,
) -> Result<UploadResult, String> {
    blocking(move || {
        if local_paths.is_empty() {
            return Err("no local files specified to upload".into());
        }
        let dest_raw = dest_dir.as_str();
        if dest_raw.is_empty() {
            return Err("destination directory is empty".into());
        }
        let dest_clean = if dest_raw == "/" {
            "/"
        } else {
            dest_raw.trim_end_matches('/')
        };

        let mut sources: Vec<(PathBuf, String, bool)> = Vec::with_capacity(local_paths.len());
        for raw in &local_paths {
            if raw.is_empty() {
                continue;
            }
            let src = expand_local_path(raw);
            let meta = std::fs::metadata(&src)
                .map_err(|e| format!("cannot access {}: {e}", src.display()))?;
            let base = src
                .file_name()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty() && *s != "." && *s != "..")
                .ok_or_else(|| format!("invalid source filename: {}", src.display()))?
                .to_string();
            if sources.iter().any(|(_, b, _)| *b == base) {
                return Err(format!("two of the files are named {base}"));
            }
            sources.push((src, base, meta.is_dir()));
        }
        if sources.is_empty() {
            return Err("no valid local paths to upload".into());
        }

        let remote = machine.as_deref().map(str::trim).filter(|s| !s.is_empty());

        // Local Space: copy directly into target directory
        if remote.is_none() {
            let target_dir = expand_local_path(dest_clean);
            std::fs::create_dir_all(&target_dir)
                .map_err(|e| format!("cannot create {}: {e}", target_dir.display()))?;
            if !target_dir.is_dir() {
                return Err(format!("{} is not a directory", target_dir.display()));
            }
            if !overwrite {
                let existing: Vec<String> = sources
                    .iter()
                    .filter(|(src, base, _)| {
                        let dst = target_dir.join(base);
                        std::fs::symlink_metadata(&dst).is_ok() && !same_file(src, &dst)
                    })
                    .map(|(_, base, _)| base.clone())
                    .collect();
                if !existing.is_empty() {
                    return Ok(UploadResult { uploaded: vec![], existing });
                }
            }
            let mut uploaded = Vec::with_capacity(sources.len());
            for (src, _, _) in &sources {
                uploaded.push(cp(src, &target_dir, overwrite)?.to_string_lossy().into_owned());
            }
            return Ok(UploadResult { uploaded, existing: vec![] });
        }

        let m_name = remote.unwrap();
        // Ensure destination directory exists on remote and resolve ~ to absolute path
        let remote_dir = run_shell_at(
            "/",
            Some(m_name),
            r#"d="$2"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/${d#"~/"}";; esac; mkdir -p -- "$d" && cd -- "$d" && pwd"#,
            &[dest_clean],
        )?
        .trim_end_matches('\n')
        .to_string();
        if remote_dir.is_empty() {
            return Err(format!("failed to resolve remote directory {dest_clean}"));
        }

        if !overwrite {
            let names: Vec<&str> = sources.iter().map(|(_, base, _)| base.as_str()).collect();
            let script = r#"cd -- "$1" || exit 1; shift; for n; do if [ -e "$n" ] || [ -L "$n" ]; then printf '%s\n' "$n"; fi; done"#;
            let found = run_shell_at(&remote_dir, Some(m_name), script, &names)?;
            let existing: Vec<String> = found.lines().map(String::from).collect();
            if !existing.is_empty() {
                return Ok(UploadResult { uploaded: vec![], existing });
            }
        }

        let join_remote = |base: &str| -> String {
            if remote_dir == "/" {
                format!("/{base}")
            } else {
                format!("{remote_dir}/{base}")
            }
        };

        // Fast path: direct scp for plain SSH machines (handles arbitrarily large files & folders)
        if let Some(ssh_target) = resolve_hc_ssh_target(m_name) {
            let scp = |flags: &[&str], from: Vec<&PathBuf>, to: &str| {
                let out = program("scp")
                    .args(flags)
                    .args(["-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"])
                    .args(["-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2", "--"])
                    .args(from)
                    .arg(format!("{ssh_target}:{to}"))
                    .stdin(Stdio::null())
                    .output()
                    .map_err(|e| e.to_string())?;
                out.status.success().then_some(()).ok_or_else(|| String::from_utf8_lossy(&out.stderr).trim().to_string())
            };
            // What replaces something goes beside it first. The rest can go in one connection.
            let (replaced, rest): (Vec<_>, Vec<_>) = sources.iter().partition(|_| overwrite);
            let done = replaced
                .iter()
                .try_for_each(|(src, base, is_dir)| match is_dir {
                    true => put_folder(&remote_dir, base, Some(m_name), |part| scp(&["-r", "-p"], vec![src], &format!("{part}/"))),
                    false => put(&join_remote(base), Some(m_name), |part| scp(&[], vec![src], part)),
                })
                .and_then(|_| match rest.is_empty() {
                    true => Ok(()),
                    false => scp(&["-r", "-p"], rest.iter().map(|(src, _, _)| src).collect(), &format!("{remote_dir}/")),
                });
            if done.is_ok() {
                let uploaded = sources.iter().map(|(_, base, _)| join_remote(base)).collect();
                return Ok(UploadResult { uploaded, existing: vec![] });
            }
        }

        // Fallback path (also works for --via machines & special characters): stream via `hc exec -i --on <machine>`
        let hc = find_hc();
        let mut uploaded = Vec::with_capacity(sources.len());
        for (src, base, is_dir) in &sources {
            if *is_dir {
                let parent = src.parent().unwrap_or_else(|| std::path::Path::new("/"));
                let tar_bytes = run_cmd_bytes(
                    "tar",
                    &[
                        "-czf".into(),
                        "-".into(),
                        "-C".into(),
                        parent.to_string_lossy().into_owned(),
                        "--".into(),
                        base.clone(),
                    ],
                )?;
                put_folder(&remote_dir, base, Some(m_name), |part| run_cmd_stdin(
                    &hc,
                    &[
                        "exec".into(),
                        "-i".into(),
                        "--timeout".into(),
                        "600".into(),
                        "--on".into(),
                        m_name.to_string(),
                        "--".into(),
                        "sh".into(),
                        "-c".into(),
                        r#"tar -xzf - -C "$1""#.into(),
                        "_".into(),
                        part.to_string(),
                    ],
                    &tar_bytes,
                ).map(|_| ()))?;
            } else {
                let bytes = std::fs::read(src)
                    .map_err(|e| format!("read {}: {e}", src.display()))?;
                let remote_file = join_remote(base);
                put_bytes(&remote_file, &bytes, Some(m_name))?;
            }
            uploaded.push(join_remote(base));
        }
        Ok(UploadResult { uploaded, existing: vec![] })
    }).await
}
