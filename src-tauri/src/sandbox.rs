//! Sandbox: a Docker container that sees one folder of this computer. hc reaches it as a machine.

use super::*;

const IMAGE: &str = "sash-sandbox";
/// The home folder of all sandboxes: agents, their logins and settings. Never the user's own home.
const HOME_VOLUME: &str = "sash-sandbox-home";
const FOLDER_LABEL: &str = "sash.folder";

/// Built once. A user who needs other tools builds their own image with the name `sash-sandbox`.
/// hc keeps its state in /state, because the home folder is shared between containers.
const DOCKERFILE: &str = r#"FROM node:22-bookworm-slim
ARG UID=1000
ARG GID=1000
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential ca-certificates curl git less openssh-client procps python3 ripgrep \
 && rm -rf /var/lib/apt/lists/*
RUN userdel -r node; groupadd -o -g "$GID" agent \
 && useradd -o -m -u "$UID" -g "$GID" -s /bin/bash agent \
 && mkdir /state && chown "$UID:$GID" /state
USER agent
ENV HOME=/home/agent XDG_STATE_HOME=/state NPM_CONFIG_PREFIX=/home/agent/.local PATH=/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin
RUN mkdir -p ~/.local/bin && npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force
CMD ["sleep", "infinity"]
"#;

fn docker(args: &[&str]) -> Result<String, String> {
    run_cmd("docker", &args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
}

/// "My Project" -> "box-my-project". hc allows 32 characters; the rest is room for "-12".
pub(crate) fn sandbox_name(folder: &str) -> String {
    let base = folder.rsplit('/').next().unwrap_or("").to_lowercase();
    let slug: String = base.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).take(24).collect();
    let slug = slug.trim_matches('-');
    format!("box-{}", if slug.is_empty() { "folder" } else { slug })
}

pub(crate) fn is_sandbox_name(name: &str) -> bool {
    name.strip_prefix("box-")
        .is_some_and(|r| !r.is_empty() && r.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'))
}

/// A folder that holds the home folder would give away everything the sandbox should hide.
pub(crate) fn check_sandbox_folder(folder: &str, home: &str) -> Result<(), String> {
    if !folder.starts_with('/') || folder.chars().any(|c| c.is_control() || c == ',' || c == '"') {
        return Err("This folder name does not work with Docker.".into());
    }
    if std::path::Path::new(home).starts_with(folder) {
        return Err("Choose a project folder. This one contains your home folder.".into());
    }
    Ok(())
}

pub(crate) fn sandbox_run_args(name: &str, folder: &str, uid_gid: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run", "-d", "--init", "--restart", "unless-stopped",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "4096",
    ]
    .map(String::from)
    .to_vec();
    args.extend([
        "--name".into(), name.into(),
        "--hostname".into(), name.into(),
        "--user".into(), uid_gid.into(),
        "--label".into(), format!("{FOLDER_LABEL}={folder}"),
        "--mount".into(), format!("type=volume,source={HOME_VOLUME},target=/home/agent"),
        "--mount".into(), format!("type=bind,source={folder},target={folder}"),
        "--workdir".into(), folder.into(),
        IMAGE.into(),
    ]);
    args
}

/// The folder of a sandbox made by Sash; None for a free name or somebody else's container.
fn sandbox_folder(name: &str) -> Option<String> {
    let format = format!("{{{{index .Config.Labels \"{FOLDER_LABEL}\"}}}}");
    let out = docker(&["container", "inspect", "--format", &format, "--", name]).ok()?;
    Some(out.trim().to_string()).filter(|s| !s.is_empty())
}

fn container_exists(name: &str) -> bool {
    docker(&["container", "inspect", "--format", "ok", "--", name]).is_ok()
}

fn via(name: &str) -> String {
    format!("docker exec -i {name} sh -c")
}

#[derive(Serialize)]
pub(crate) struct Sandbox {
    pub(crate) machine: String,
    pub(crate) folder: String,
}

pub(crate) fn create_sandbox(path: &str) -> Result<Sandbox, String> {
    use std::os::unix::fs::MetadataExt;
    let folder = std::fs::canonicalize(expand_local_path(path)).map_err(|e| format!("{path}: {e}"))?;
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let home_meta = std::fs::metadata(&home).map_err(|e| e.to_string())?;
    let home = std::fs::canonicalize(&home).map_err(|e| e.to_string())?;
    let folder = folder.to_str().ok_or("This folder name does not work with Docker.")?;
    check_sandbox_folder(folder, &home.to_string_lossy())?;
    let (uid, gid) = (home_meta.uid(), home_meta.gid());

    let base = sandbox_name(folder);
    let name = (1..100)
        .map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") })
        .find(|n| !container_exists(n) || sandbox_folder(n).as_deref() == Some(folder))
        .ok_or("Too many sandboxes with this name.")?;

    let is_new = !container_exists(&name);
    if is_new {
        if docker(&["image", "inspect", "--format", "ok", IMAGE]).is_err() {
            let args = [
                "build".into(), "-t".into(), IMAGE.into(),
                "--build-arg".into(), format!("UID={uid}"),
                "--build-arg".into(), format!("GID={gid}"),
                "-".into(),
            ];
            run_cmd_stdin("docker", &args, DOCKERFILE.as_bytes()).map_err(|e| {
                let tail: Vec<&str> = e.trim().lines().rev().take(3).collect();
                format!("Docker could not build the image: {}", tail.into_iter().rev().collect::<Vec<_>>().join(" "))
            })?;
        }
        if let Err(e) = run_cmd("docker", &sandbox_run_args(&name, folder, &format!("{uid}:{gid}"))) {
            let _ = docker(&["rm", "-f", "--", &name]); // created but not started
            return Err(e);
        }
    } else {
        docker(&["start", "--", &name])?;
        let known = run_cmd(&find_hc(), &["machine".into(), "ls".into(), "--json".into()])?;
        if known.contains(&format!("\"{}\"", via(&name))) {
            return Ok(Sandbox { machine: name, folder: folder.into() });
        }
    }
    let add = ["machine", "add", "--temp", "--install", "--name", &name, "--via", &via(&name)].map(String::from);
    if let Err(e) = run_cmd(&find_hc(), &add) {
        if is_new {
            let _ = docker(&["rm", "-f", "--", &name]);
        }
        return Err(e);
    }
    Ok(Sandbox { machine: name, folder: folder.into() })
}

/// Deletes the container and forgets the machine. The folder and the shared home volume stay.
pub(crate) fn remove_sandbox(name: &str, machine: &str) -> Result<(), String> {
    if !is_sandbox_name(name) {
        return Err("not a sandbox".into());
    }
    validate_non_flag(machine, "machine name")?;
    if container_exists(name) {
        if sandbox_folder(name).is_none() {
            return Err(format!("{name} was not made by Sash"));
        }
        docker(&["rm", "-f", "--", name])?;
    }
    run_cmd(&find_hc(), &["machine".into(), "rm".into(), "--".into(), machine.into()]).map(|_| ())
}

/// True when Docker runs and this user may use it.
#[tauri::command]
pub(crate) async fn sandbox_available() -> Result<bool, String> {
    blocking(|| Ok(docker(&["version", "--format", "{{.Server.Version}}"]).is_ok())).await
}

#[tauri::command]
pub(crate) async fn sandbox_create(path: String) -> Result<Sandbox, String> {
    blocking(move || create_sandbox(&path)).await
}

#[tauri::command]
pub(crate) async fn sandbox_remove(name: String, machine: String) -> Result<(), String> {
    blocking(move || remove_sandbox(&name, &machine)).await
}
