//! Docker containers of this computer or of a machine, for the Docker extension. Nothing here removes one.

use super::*;

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Container {
    pub(crate) name: String,
    pub(crate) image: String,
    /// "running", "exited", "paused", ...
    pub(crate) state: String,
    /// "Up 3 hours (healthy)"
    pub(crate) status: String,
    pub(crate) ports: String,
    /// The Compose project, or "".
    pub(crate) project: String,
}

const FORMAT: &str =
    "{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}\t{{.Label \"com.docker.compose.project\"}}";

pub(crate) fn parse_containers(out: &str) -> Vec<Container> {
    out.lines()
        .filter_map(|line| {
            let mut f = line.split('\t').map(str::to_string);
            Some(Container {
                name: f.next().filter(|n| !n.is_empty())?,
                image: f.next()?,
                state: f.next()?,
                status: f.next()?,
                ports: f.next()?,
                project: f.next()?,
            })
        })
        .collect()
}

pub(crate) fn validate_container(name: &str) -> Result<(), String> {
    let fine = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-');
    if name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.chars().all(fine) {
        Ok(())
    } else {
        Err("invalid container name".into())
    }
}

#[tauri::command]
pub(crate) async fn docker_ps(machine: Option<String>) -> Result<Vec<Container>, String> {
    blocking(move || {
        run_at(&["docker", "ps", "--all", "--format", FORMAT], None, machine.as_deref()).map(|out| parse_containers(&out))
    }).await
}

/// Docker deletes such a container, with its files, as soon as it stops ("docker run --rm").
#[tauri::command]
pub(crate) async fn docker_gone_after_stop(name: String, machine: Option<String>) -> Result<bool, String> {
    blocking(move || {
        validate_container(&name)?;
        let argv = ["docker", "container", "inspect", "--format", "{{.HostConfig.AutoRemove}}", &name];
        run_at(&argv, None, machine.as_deref()).map(|out| out.trim() != "false")
    }).await
}

#[tauri::command]
pub(crate) async fn docker_action(action: String, name: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        validate_container(&name)?;
        if !["start", "stop", "restart"].contains(&action.as_str()) {
            return Err("unknown Docker action".into());
        }
        run_at(&["docker", "container", &action, &name], None, machine.as_deref()).map(|_| ())
    }).await
}
