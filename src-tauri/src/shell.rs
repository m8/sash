//! Running programs and shell scripts, here and on hc machines, and validating what goes into argv.

use super::*;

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

pub(crate) fn run_cmd_bytes(program: &str, args: &[String]) -> Result<Vec<u8>, String> {
    let out = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run {program}: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !err.is_empty() { err } else { stdout };
        return Err(if detail.is_empty() {
            format!("{program} exited with {}", out.status)
        } else {
            detail
        });
    }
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

pub(crate) fn run_cmd_stdin(program: &str, args: &[String], input: &[u8]) -> Result<String, String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn {program}: {e}"))?;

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
    .map_err(|e| format!("failed waiting for {program}: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{program} exited with {}", out.status)
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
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
