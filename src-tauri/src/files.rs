//! File operations: list, read, write, create, delete, rename, upload and download.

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
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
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
                    if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                        return Ok(text.to_string());
                    }
                }
            }
            run_cmd(
                &hc,
                &["file".into(), "read".into(), "--on".into(), m, "--".into(), path],
            )
        } else {
            let p = expand_local_path(&path);
            std::fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()))
        }
    }).await
}

#[tauri::command]
pub(crate) async fn file_write_text(
    path: String,
    content: String,
    machine: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        if let Some(m) = machine.filter(|s| !s.is_empty()) {
            let hc = find_hc();
            if content.len() <= 8 * 1024 * 1024 {
                if let Some(client) = GLOBAL_HC_CLIENT.get() {
                    return client
                        .rpc(
                            &hc,
                            GLOBAL_APP_HANDLE.get(),
                            "file.write",
                            serde_json::json!({
                                "path": path,
                                "on": m,
                                "data": B64.encode(content.as_bytes()),
                            }),
                            Duration::from_secs(20),
                        )
                        .map(|_| ());
                }
            }
            run_cmd_stdin(
                &hc,
                &["file".into(), "write".into(), "--on".into(), m, "--".into(), path],
                content.as_bytes(),
            )?;
            Ok(())
        } else {
            let p = expand_local_path(&path);
            write_user_file(&p, content.as_bytes())
        }
    }).await
}

/// Makes a new empty folder in the machine's temporary directory and returns its path.
pub(crate) fn create_temp_dir(machine: Option<&str>) -> Result<String, String> {
    let out = run_shell_at(
        "/",
        machine,
        r#"cd -- "${TMPDIR:-/tmp}" && mktemp -d "$(pwd)/tmp-XXXXXX""#,
        &[],
    )?;
    let path = out.trim();
    if !path.starts_with('/') || path.contains('\n') {
        return Err(format!("unexpected answer from mktemp: {path}"));
    }
    Ok(path.to_string())
}

#[tauri::command]
pub(crate) async fn temp_dir_create(machine: Option<String>) -> Result<String, String> {
    blocking(move || create_temp_dir(machine.as_deref())).await
}

#[tauri::command]
pub(crate) async fn file_create(path: String, is_dir: bool, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        if machine.as_deref().filter(|s| !s.is_empty()).is_none() {
            let p = expand_local_path(&path);
            if is_dir {
                std::fs::create_dir_all(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            } else {
                if let Some(parent) = p.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&p)
                    .map_err(|e| format!("{}: {e}", p.display()))?;
            }
            return Ok(());
        }
        // The path goes in as run_shell_at's cwd ($1), which expands a leading "~" on the remote side.
        let script = if is_dir {
            r#"mkdir -p -- "$1""#
        } else {
            r#"mkdir -p -- "$(dirname -- "$1")" && : >> "$1""#
        };
        run_shell_at(&path, machine.as_deref(), script, &[])?;
        Ok(())
    }).await
}

/// Deletes "$1" on a remote machine, but never the home folder or a folder above it, such as /home.
/// `pwd -P` follows links in the path; a link itself is only removed as a link.
pub(crate) const REMOTE_DELETE: &str = r#"if [ -d "$1" ] && [ ! -L "$1" ]; then
  real=$(cd -- "$1" && pwd -P) || exit 1
  home=$(cd -- "$HOME" && pwd -P) || exit 1
  case "$home/" in "${real%/}/"*) echo "refusing to delete a folder that holds the home directory" >&2; exit 1 ;; esac
fi
rm -rf -- "$1""#;

/// True for the home folder and every folder above it.
pub(crate) fn holds_home(path: &std::path::Path, home: &std::path::Path) -> bool {
    let real = |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    real(home).starts_with(real(path))
}

#[tauri::command]
pub(crate) async fn file_delete(path: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        let trimmed = path.trim().trim_end_matches('/');
        let home = std::env::var("HOME").unwrap_or_default();
        // "dir/." and "dir/.." name the folder itself or its parent, whatever the text looks like.
        let last = trimmed.rsplit('/').next().unwrap_or("");
        if trimmed.is_empty()
            || trimmed == "/"
            || trimmed == "~"
            || last == "."
            || last == ".."
            || (!home.is_empty() && trimmed == home.trim_end_matches('/'))
        {
            return Err("refusing to delete root or home directory".into());
        }
        if machine.as_deref().filter(|s| !s.is_empty()).is_none() {
            let p = expand_local_path(&path);
            let meta = std::fs::symlink_metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            if meta.is_dir() {
                if home.is_empty() || holds_home(&p, std::path::Path::new(&home)) {
                    return Err("refusing to delete a folder that holds the home directory".into());
                }
                std::fs::remove_dir_all(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            } else {
                std::fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            }
            return Ok(());
        }
        run_shell_at(&path, machine.as_deref(), REMOTE_DELETE, &[])?;
        Ok(())
    }).await
}

#[tauri::command]
pub(crate) async fn file_rename(from: String, to: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        if machine.as_deref().filter(|s| !s.is_empty()).is_none() {
            let src = expand_local_path(&from);
            let dst = expand_local_path(&to);
            // rename(2) replaces an existing target without a word.
            if std::fs::symlink_metadata(&dst).is_ok() {
                return Err(format!("{} already exists", dst.display()));
            }
            std::fs::rename(&src, &dst)
                .map_err(|e| format!("{} -> {}: {e}", src.display(), dst.display()))?;
            return Ok(());
        }
        // `from` goes in as run_shell_at's cwd ($1), which expands a leading "~"; `to` is expanded here.
        let script = r#"to="$2"; case "$to" in "~/"*) to="$HOME/${to#"~/"}" ;; esac
if [ -e "$to" ] || [ -L "$to" ]; then printf '%s already exists\n' "$to" >&2; exit 1; fi
mv -- "$1" "$to""#;
        run_shell_at(&from, machine.as_deref(), script, &[&to])?;
        Ok(())
    }).await
}

pub(crate) fn unique_download_path(dir: &std::path::Path, raw_name: &str) -> Result<PathBuf, String> {
    let base = std::path::Path::new(raw_name)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .ok_or_else(|| "invalid file name".to_string())?;

    let first = dir.join(base);
    if !first.exists() && first.symlink_metadata().is_err() {
        return Ok(first);
    }

    let (stem, ext) = match base.rfind('.') {
        Some(idx) if idx > 0 => (&base[..idx], Some(&base[idx..])),
        _ => (base, None),
    };
    for i in 1..=9999u32 {
        let candidate_name = match ext {
            Some(e) => format!("{stem} ({i}){e}"),
            None => format!("{stem} ({i})"),
        };
        let cand = dir.join(&candidate_name);
        if !cand.exists() && cand.symlink_metadata().is_err() {
            return Ok(cand);
        }
    }
    Err("could not allocate unique download filename".into())
}

#[tauri::command]
pub(crate) async fn file_download(
    path: String,
    machine: Option<String>,
    dest_dir: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        let src_trimmed = path.trim().trim_end_matches('/');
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

        let dst_path = unique_download_path(&target_dir, src_trimmed)?;

        // Local Space: copy directly into destination folder
        let remote = machine.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if remote.is_none() {
            let src = expand_local_path(src_trimmed);
            let meta = std::fs::metadata(&src).map_err(|e| format!("{}: {e}", src.display()))?;
            if meta.is_dir() {
                let status = program("cp")
                    .args([
                        "-rp",
                        "--",
                        &src.to_string_lossy(),
                        &dst_path.to_string_lossy(),
                    ])
                    .status()
                    .map_err(|e| format!("cp failed: {e}"))?;
                if !status.success() {
                    return Err("failed to copy directory".into());
                }
            } else {
                std::fs::copy(&src, &dst_path)
                    .map_err(|e| format!("copy failed ({} -> {}): {e}", src.display(), dst_path.display()))?;
            }
            return Ok(dst_path.to_string_lossy().into_owned());
        }

        let m_name = remote.unwrap();

        // Fast path: direct scp for plain SSH machines (handles arbitrarily large files & folders)
        if let Some(ssh_target) = resolve_hc_ssh_target(m_name) {
            let remote_spec = format!("{ssh_target}:{src_trimmed}");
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
                    &dst_path.to_string_lossy(),
                ])
                .output();
            if let Ok(o) = out {
                if o.status.success() && (dst_path.exists() || dst_path.symlink_metadata().is_ok()) {
                    return Ok(dst_path.to_string_lossy().into_owned());
                }
            }
            let _ = std::fs::remove_file(&dst_path);
            let _ = std::fs::remove_dir_all(&dst_path);
        }

        // Fallback path (works for --via machines too): stream via `hc exec --on <machine>`
        let hc = find_hc();
        let kind = run_shell_at(
            "/",
            Some(m_name),
            r#"if [ -d "$2" ]; then printf dir; elif [ -f "$2" ]; then printf file; else printf missing; fi"#,
            &[src_trimmed],
        )?;
        let remote_bytes = |script: &str| {
            let args = ["exec", "--on", m_name, "--", "sh", "-c", script, "_", src_trimmed];
            run_cmd_bytes(&hc, &args.map(String::from))
        };
        match kind.trim() {
            "missing" => return Err(format!("{m_name}:{src_trimmed} not found")),
            "dir" => {
                let tar_bytes = remote_bytes(r#"tar -czf - -C "$(dirname -- "$1")" -- "$(basename -- "$1")" 2>/dev/null"#)?;
                let tar_name = format!("{}.tar.gz", dst_path.file_name().unwrap().to_string_lossy());
                let tar_dst = unique_download_path(&target_dir, &tar_name)?;
                std::fs::write(&tar_dst, &tar_bytes)
                    .map_err(|e| format!("write {}: {e}", tar_dst.display()))?;
                return Ok(tar_dst.to_string_lossy().into_owned());
            }
            _ => {
                let bytes = remote_bytes(r#"cat -- "$1""#)?;
                let part = target_dir.join(format!(".sash-dl-{}.part", std::process::id()));
                std::fs::write(&part, &bytes)
                    .map_err(|e| format!("write {}: {e}", part.display()))?;
                if let Err(e) = std::fs::rename(&part, &dst_path) {
                    let _ = std::fs::remove_file(&part);
                    return Err(format!("finalize {}: {e}", dst_path.display()));
                }
                return Ok(dst_path.to_string_lossy().into_owned());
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
                .map(|l| l.trim().trim_end_matches('/').to_string())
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
                    .map(|l| l.trim().to_string())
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

fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    matches!((std::fs::metadata(a), std::fs::metadata(b)), (Ok(x), Ok(y)) if x.dev() == y.dev() && x.ino() == y.ino())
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
        let dest_raw = dest_dir.trim();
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
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let src = expand_local_path(trimmed);
            let meta = std::fs::metadata(&src)
                .map_err(|e| format!("cannot access {}: {e}", src.display()))?;
            let base = src
                .file_name()
                .and_then(|s| s.to_str())
                .map(str::trim)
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
            let target_canon = std::fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone());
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
            for (src, base, is_dir) in &sources {
                let dst = target_dir.join(base);
                // Also through a symlink or a hard link: a copy onto itself would empty the file.
                if same_file(src, &dst) {
                    uploaded.push(dst.to_string_lossy().into_owned());
                    continue;
                }
                if let Ok(src_canon) = std::fs::canonicalize(src) {
                    if *is_dir && target_canon.starts_with(&src_canon) {
                        return Err(format!("cannot copy folder {} into itself", src.display()));
                    }
                }
                if *is_dir {
                    let target_slash = format!("{}/", target_dir.to_string_lossy().trim_end_matches('/'));
                    let status = program("cp")
                        .args(["-rp", "--", &src.to_string_lossy(), &target_slash])
                        .status()
                        .map_err(|e| format!("cp failed: {e}"))?;
                    if !status.success() {
                        return Err(format!("failed to copy directory {}", src.display()));
                    }
                } else {
                    // Beside the target and then renamed: a failed copy leaves the old file whole.
                    let part = target_dir.join(format!(".{base}.{}.part", std::process::id()));
                    std::fs::copy(src, &part).and_then(|_| std::fs::rename(&part, &dst)).map_err(|e| {
                        let _ = std::fs::remove_file(&part);
                        format!("copy failed ({} -> {}): {e}", src.display(), dst.display())
                    })?;
                }
                uploaded.push(dst.to_string_lossy().into_owned());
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
        .trim()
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
            let remote_spec = format!("{ssh_target}:{remote_dir}/");
            let mut scp_args: Vec<String> = vec![
                "-r".into(),
                "-p".into(),
                "-q".into(),
                "-o".into(),
                "BatchMode=yes".into(),
                "-o".into(),
                "ConnectTimeout=10".into(),
                "-o".into(),
                "ServerAliveInterval=5".into(),
                "-o".into(),
                "ServerAliveCountMax=2".into(),
                "--".into(),
            ];
            for (src, _, _) in &sources {
                scp_args.push(src.to_string_lossy().into_owned());
            }
            scp_args.push(remote_spec);
            if let Ok(o) = program("scp").args(&scp_args).stdin(Stdio::null()).output() {
                if o.status.success() {
                    let uploaded = sources.iter().map(|(_, base, _)| join_remote(base)).collect();
                    return Ok(UploadResult { uploaded, existing: vec![] });
                }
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
                run_cmd_stdin(
                    &hc,
                    &[
                        "exec".into(),
                        "-i".into(),
                        "--on".into(),
                        m_name.to_string(),
                        "--".into(),
                        "sh".into(),
                        "-c".into(),
                        r#"tar -xzf - -C "$1""#.into(),
                        "_".into(),
                        remote_dir.clone(),
                    ],
                    &tar_bytes,
                )?;
            } else {
                let bytes = std::fs::read(src)
                    .map_err(|e| format!("read {}: {e}", src.display()))?;
                let remote_file = join_remote(base);
                run_cmd_stdin(
                    &hc,
                    &[
                        "exec".into(),
                        "-i".into(),
                        "--on".into(),
                        m_name.to_string(),
                        "--".into(),
                        "sh".into(),
                        "-c".into(),
                        r#"cat > "$1""#.into(),
                        "_".into(),
                        remote_file.clone(),
                    ],
                    &bytes,
                )?;
            }
            uploaded.push(join_remote(base));
        }
        Ok(UploadResult { uploaded, existing: vec![] })
    }).await
}
