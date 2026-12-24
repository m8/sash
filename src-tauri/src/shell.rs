//! Running programs and shell scripts, here and on hc machines, and validating what goes into argv.

use super::*;
use std::ffi::{OsStr, OsString};

pub(crate) fn validate_non_flag(val: &str, label: &str) -> Result<(), String> {
    let t = val.trim();
    if t.is_empty() || t.starts_with('-') || t.chars().any(|c| c.is_control()) {
        return Err(format!("invalid {label}"));
    }
    Ok(())
}

pub(crate) fn validate_rev(rev: &str) -> Result<(), String> {
    let t = rev.trim();
    if t.is_empty()
        || t.starts_with('-')
        || t.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("invalid revision".into());
    }
    Ok(())
}

pub(crate) fn validate_repo_rel_path(path: &str) -> Result<(), String> {
    let t = path.trim();
    if t.is_empty() || t.starts_with('/') || t.starts_with('~') {
        return Err("path must be relative to repository".into());
    }
    for comp in std::path::Path::new(t).components() {
        if matches!(
            comp,
            std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_)
        ) {
            return Err("path escapes repository".into());
        }
    }
    Ok(())
}

pub(crate) fn shell_quote_path(p: &str) -> String {
    let safe = !p.is_empty()
        && p.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | '_' | '@' | '+' | ':' | '=')
        });
    if safe {
        p.to_string()
    } else {
        format!("'{}'", p.replace('\'', "'\\''"))
    }
}

/// The file to start for another Sash: the program itself, or the AppImage file it was unpacked from.
/// The program inside an AppImage has a path that is gone when Sash ends.
pub(crate) fn own_exe(exe: PathBuf, var: impl Fn(&str) -> Option<OsString>) -> (PathBuf, Option<String>) {
    match (var("APPDIR"), var("APPIMAGE")) {
        // Another AppImage may have started this Sash: its variables then say nothing about us.
        (Some(dir), Some(image)) if !dir.is_empty() && exe.starts_with(&dir) => {
            (image.into(), Some(dir.to_string_lossy().into_owned()))
        }
        _ => (exe, None),
    }
}

/// An AppImage starts Sash with its own libraries and settings in the environment. A shell, git or Python
/// that Sash starts must not get them. Returns the variables to change: a new value, or None to remove it.
pub(crate) fn appimage_env_changes(
    appdir: &str,
    vars: impl Iterator<Item = (OsString, OsString)>,
) -> Vec<(OsString, Option<OsString>)> {
    const ALWAYS: [&str; 7] =
        ["APPDIR", "APPIMAGE", "APPIMAGE_EXTRACT_AND_RUN", "ARGV0", "OWD", "GTK_THEME", "PYTHONDONTWRITEBYTECODE"];
    vars.filter_map(|(key, value)| {
        if ALWAYS.iter().any(|k| key == *k) {
            return Some((key, None));
        }
        let text = value.to_str()?;
        if !text.contains(appdir) {
            return None;
        }
        let rest: Vec<&str> = text.split(':').filter(|p| !p.is_empty() && !p.starts_with(appdir)).collect();
        Some((key, (!rest.is_empty()).then(|| rest.join(":").into())))
    })
    .collect()
}

/// What to change in the environment of started programs; empty unless Sash runs from an AppImage.
pub(crate) fn env_changes() -> &'static [(OsString, Option<OsString>)] {
    static CHANGES: OnceLock<Vec<(OsString, Option<OsString>)>> = OnceLock::new();
    CHANGES.get_or_init(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        match own_exe(exe, |k| std::env::var_os(k)).1 {
            Some(dir) => appimage_env_changes(&dir, std::env::vars_os()),
            None => Vec::new(),
        }
    })
}

/// Use this instead of `Command::new`: it gives the program the user's own environment.
pub(crate) fn program(name: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(name);
    for (key, value) in env_changes() {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
    cmd
}

pub(crate) const CUT: &str = "The answer of the machine is over 8 MB and arrived only in part";

/// `hc exec` keeps the first 8 MB and still reports success; only a note on stderr tells.
fn whole(stderr: &[u8]) -> Result<(), String> {
    let cut = stderr.split(|b| *b == b'\n').any(|l| l.starts_with(b"[hc] output cut"));
    if cut { Err(CUT.into()) } else { Ok(()) }
}

pub(crate) fn run_cmd_bytes(name: &str, args: &[String]) -> Result<Vec<u8>, String> {
    let out = program(name)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run {name}: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !err.is_empty() { err } else { stdout };
        return Err(if detail.is_empty() {
            format!("{name} exited with {}", out.status)
        } else {
            detail
        });
    }
    whole(&out.stderr)?;
    Ok(out.stdout)
}

pub(crate) fn run_cmd(program: &str, args: &[String]) -> Result<String, String> {
    let bytes = run_cmd_bytes(program, args)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Runs blocking work (files, processes, hc) off the async runtime's threads.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn run_cmd_stdin(name: &str, args: &[String], input: &[u8]) -> Result<String, String> {
    run_child(name, program(name).args(args), input)
}

fn run_child(name: &str, cmd: &mut Command, input: &[u8]) -> Result<String, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn {name}: {e}"))?;

    // Write stdin on a scoped thread while draining stdout/stderr so >64 KiB payloads can NEVER deadlock!
    let stdin = child.stdin.take();
    let out = std::thread::scope(|s| {
        let writer = s.spawn(move || {
            if let Some(mut sin) = stdin {
                let _ = sin.write_all(input);
            }
        });
        let res = child.wait_with_output();
        let _ = writer.join();
        res
    })
    .map_err(|e| format!("failed waiting for {name}: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{name} exited with {}", out.status)
        } else {
            err
        });
    }
    whole(&out.stderr)?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Runs one program with its arguments, without a shell, from the home folder of this computer or of a
/// machine. Give paths through `from_home`.
pub(crate) fn run_at(argv: &[&str], input: Option<&[u8]>, machine: Option<&str>) -> Result<String, String> {
    run_in(".", argv, input, machine)
}

/// `run_at`, from the folder `dir`.
pub(crate) fn run_in(dir: &str, argv: &[&str], input: Option<&[u8]>, machine: Option<&str>) -> Result<String, String> {
    // A big folder may take minutes; stopping halfway is worse than waiting.
    let quick = matches!(argv[0], "test" | "realpath" | "mkdir" | "pwd");
    let timeout = if quick { Duration::from_secs(45) } else { REMOTE_SLOW_TIMEOUT };
    let words = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
    let dir = from_home(dir);
    if let Some(m) = machine.filter(|m| !m.is_empty()) {
        let hc = find_hc();
        if let (".", None, Some(client)) = (dir.as_str(), input, GLOBAL_HC_CLIENT.get()) {
            let out = client.machine_exec(&hc, GLOBAL_APP_HANDLE.get(), m, words(argv), None, timeout)?;
            return Ok(String::from_utf8_lossy(&out).into_owned());
        }
        let mut args = words(&["exec", "--timeout", &timeout.as_secs().to_string(), "--on", m]);
        if dir != "." {
            args.extend(words(&["--cwd", &dir]));
        }
        args.extend(input.map(|_| "-i".to_string()));
        args.push("--".into());
        args.extend(words(argv));
        return run_cmd_stdin(&hc, &args, input.unwrap_or_default());
    }
    let mut cmd = program(argv[0]);
    cmd.current_dir(PathBuf::from(get_home()).join(dir));
    run_child(argv[0], cmd.args(&argv[1..]), input.unwrap_or_default())
}

/// "~/x" as "./x", because no shell expands the "~" for `run_at`.
pub(crate) fn from_home(path: &str) -> String {
    match path.strip_prefix('~') {
        Some("") => ".".into(),
        Some(rest) if rest.starts_with('/') => format!(".{rest}"),
        _ => path.into(),
    }
}

/// Runs git in a repository, without a shell.
pub(crate) fn git(repo: &str, args: &[&str], machine: Option<&str>) -> Result<String, String> {
    git_input(repo, args, None, machine)
}

pub(crate) fn git_input(repo: &str, args: &[&str], input: Option<&[u8]>, machine: Option<&str>) -> Result<String, String> {
    let repo = from_home(repo);
    let mut argv = vec!["git", "-C", &repo];
    argv.extend(args);
    run_at(&argv, input, machine)
}

/// Prefixes a remote script so that a leading "~" in $1 becomes $HOME. The "~/" in the pattern
/// must be quoted: unquoted, sh expands it, the prefix never matches, and "~/x" became "$HOME/~/x".
pub(crate) fn remote_home_wrapper(script: &str) -> String {
    format!(
        "case \"$1\" in '~') __p=\"$HOME\" ;; '~/'*) __p=\"$HOME/${{1#\"~/\"}}\" ;; *) __p=\"$1\" ;; esac; shift; set -- \"$__p\" \"$@\"\n{script}"
    )
}

pub(crate) fn run_shell_at(cwd: &str, machine: Option<&str>, script: &str, extra_args: &[&str]) -> Result<String, String> {
    run_shell_at_timeout(cwd, machine, script, extra_args, Duration::from_secs(45))
}

/// Push, pull and commit (with its hooks) may take minutes. hc allows at most 600 s.
pub(crate) const REMOTE_SLOW_TIMEOUT: Duration = Duration::from_secs(600);

/// `timeout` applies to remote machines only; a local command runs until it ends.
pub(crate) fn run_shell_at_timeout(
    cwd: &str,
    machine: Option<&str>,
    script: &str,
    extra_args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    if let Some(m) = machine.filter(|s| !s.is_empty()) {
        let hc = find_hc();
        let wrapped = remote_home_wrapper(script);
        if let Some(client) = GLOBAL_HC_CLIENT.get() {
            let mut exec_argv: Vec<String> = vec![
                "sh".into(),
                "-c".into(),
                wrapped,
                "sash".into(),
                cwd.into(),
            ];
            exec_argv.extend(extra_args.iter().map(|s| (*s).to_string()));
            let bytes = client.machine_exec(
                &hc,
                GLOBAL_APP_HANDLE.get(),
                m,
                exec_argv,
                None,
                timeout,
            )?;
            return Ok(String::from_utf8_lossy(&bytes).into_owned());
        }
        let mut args: Vec<String> = vec![
            "exec".into(),
            "--timeout".into(),
            timeout.as_secs().to_string(),
            "--on".into(),
            m.into(),
            "--".into(),
            "sh".into(),
            "-c".into(),
            wrapped,
            "sash".into(),
            cwd.into(),
        ];
        args.extend(extra_args.iter().map(|s| (*s).to_string()));
        run_cmd(&hc, &args)
    } else {
        let local_cwd = expand_local_path(cwd).to_string_lossy().into_owned();
        let mut args: Vec<String> = vec!["-c".into(), script.into(), "sash".into(), local_cwd];
        args.extend(extra_args.iter().map(|s| (*s).to_string()));
        run_cmd("sh", &args)
    }
}

#[tauri::command]
pub(crate) fn get_home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".into())
}
