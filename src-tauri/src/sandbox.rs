//! Sandbox: programs that may change one folder of this computer (Linux, bubblewrap).
//!
//! hc reaches a sandbox as a machine, with `sash --sandbox <name> sh -c ...` as its connect command.
//! One long-lived bwrap, the holder, keeps the sandbox's hc and its programs alive. Every connection
//! is a short bwrap with the same view, which finds that hc through its socket.

use super::*;
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;

/// Tools and shell setup in the home folder that programs in a sandbox may read, not change.
/// No folder here is a place for logins or keys: `.npmrc`, `.config/gh`, `.ssh` stay hidden.
/// The logins of agents are the exception, see AGENT_SHARED.
const READABLE: &[&str] = &[
    ".local/bin", ".local/lib", ".local/opt", ".local/share/claude", ".local/share/uv", ".local/share/pnpm",
    ".local/share/fnm", ".local/share/mise", ".codex/packages", ".opencode/bin", ".pi/agent/bin",
    ".nvm", ".volta", ".bun", ".deno/bin", ".npm-global", ".cargo/bin", ".rustup", "go/bin", ".pyenv",
    ".asdf", ".sdkman", ".dotnet", ".venv", ".gitconfig", ".config/git/config", ".config/git/ignore",
    ".bashrc", ".bash_aliases", ".profile", ".zshrc", ".zshenv", ".zprofile", ".oh-my-zsh", ".shell", ".dotfiles",
];
/// Folders of the agents, shared with the outside, so that one login serves both. A login file alone
/// cannot be shared: agents replace it when they renew the login, and a mounted file refuses that.
/// Antigravity is not here: its login is in the desktop keyring, so it asks once in the sandbox.
const AGENT_SHARED: &[&str] = &[".claude", ".codex", ".local/share/opencode"];
/// Parts of them that the sandbox has for itself: chats of other projects, and sockets of programs
/// that run outside and would obey.
const AGENT_OWN: &[&str] =
    &[".claude/projects", ".claude/sessions", ".codex/ipc", ".codex/app-server-control", ".codex/app-server-daemon"];
/// Parts that decide what agents run or obey outside too: readable, not changeable.
const AGENT_READABLE: &[&str] = &[
    ".claude/settings.json", ".claude/CLAUDE.md", ".claude/skills", ".claude/commands", ".claude/agents",
    ".claude/hooks", ".claude/plugins",
    ".codex/config.toml", ".codex/hooks.json", ".codex/AGENTS.md", ".codex/skills", ".codex/plugins", ".codex/rules",
    ".gemini/settings.json", ".gemini/GEMINI.md", ".gemini/config", ".gemini/antigravity-cli/settings.json",
    ".config/opencode",
];
/// From ~/.claude.json: enough to start without the first-start questions. The rest names other projects.
const CLAUDE_START_KEYS: &[&str] = &["hasCompletedOnboarding", "lastOnboardingVersion", "oauthAccount", "theme"];

const KEPT_ENV: &[&str] = &[
    "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "COLORTERM",
    "http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
];

fn home_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    std::fs::canonicalize(home).map_err(|e| e.to_string())
}

fn sandbox_root(home: &Path) -> PathBuf {
    home.join(".local/share/sash/sandbox")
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

pub(crate) fn check_sandbox_folder(folder: &Path, home: &Path) -> Result<(), String> {
    let root = sandbox_root(home);
    if home.starts_with(folder) {
        return Err("Choose a project folder. This one contains your home folder.".into());
    }
    if root.starts_with(folder) || folder.starts_with(&root) {
        return Err("Sash keeps its sandboxes in this folder. Choose another one.".into());
    }
    if folder.join(".git").is_file() {
        return Err("This is a git worktree. Its git data is in another folder, so git would not work here.".into());
    }
    Ok(())
}

/// The name Claude Code gives the chat folder of a project: "/home/dev/a.b" -> "-home-dev-a-b".
fn claude_project_dir(folder: &Path) -> String {
    folder.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// A free port and a password for the OpenCode server of this sandbox.
fn prepare_opencode(dir: &Path) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    std::fs::create_dir_all(dir.join("opencode")).map_err(err)?;
    let port = std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(err)?.port();
    let mut key = [0u8; 24];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut key)).map_err(err)?;
    let text = serde_json::json!({ "port": port, "password": B64.encode(key) }).to_string();
    let file = dir.join("opencode-service.json");
    std::fs::write(&file, text).map_err(err)?;
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o600)).map_err(err)
}

/// Makes the sandbox's own home folder ready for a start.
pub(crate) fn prepare_sandbox_home(home: &Path) -> Result<(), String> {
    let own = sandbox_root(home).join("home");
    for rel in AGENT_OWN.iter().chain(&[".local/state/herdr-core"]) {
        std::fs::create_dir_all(own.join(rel)).map_err(|e| e.to_string())?;
    }
    let read = |p: PathBuf| -> Option<serde_json::Map<String, Value>> {
        serde_json::from_slice(&std::fs::read(p).ok()?).ok()
    };
    let Some(outside) = read(home.join(".claude.json")) else { return Ok(()) };
    let mut inside = read(own.join(".claude.json")).unwrap_or_default();
    for key in CLAUDE_START_KEYS {
        if let Some(v) = outside.get(*key) {
            inside.insert(key.to_string(), v.clone());
        }
    }
    let text = serde_json::to_vec_pretty(&inside).map_err(|e| e.to_string())?;
    // Swapped in whole: Claude may run in another sandbox and read it now.
    let tmp = own.join(".claude.json.sash");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, own.join(".claude.json")).map_err(|e| e.to_string())
}

/// What a sandbox sees: the system read-only, an own home folder, and the project folder.
/// /run is empty, so sockets of Docker, the desktop and the SSH agent are out of reach.
pub(crate) fn sandbox_bwrap_args(home: &Path, name: &str, folder: &Path) -> Vec<std::ffi::OsString> {
    let root = sandbox_root(home);
    let mut a: Vec<std::ffi::OsString> = ["--unshare-pid", "--unshare-ipc", "--unshare-uts", "--hostname", name]
        .map(Into::into)
        .to_vec();
    let mut add = |parts: &[&std::ffi::OsStr]| a.extend(parts.iter().map(|p| p.to_os_string()));
    let s = std::ffi::OsStr::new;
    add(&[s("--ro-bind"), s("/"), s("/"), s("--dev"), s("/dev"), s("--proc"), s("/proc")]);
    for dir in ["/tmp", "/var/tmp", "/run", "/home", "/mnt", "/media"] {
        if std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
            add(&[s("--tmpfs"), s(dir)]);
        }
    }
    // /etc/resolv.conf is often a link into /run.
    for dir in ["/run/systemd/resolve", "/run/NetworkManager", "/run/resolvconf"] {
        add(&[s("--ro-bind-try"), s(dir), s(dir)]);
    }
    add(&[s("--bind"), root.join("home").as_os_str(), home.as_os_str()]);
    for rel in AGENT_SHARED {
        let path = home.join(rel);
        if path.is_dir() {
            add(&[s("--bind"), path.as_os_str(), path.as_os_str()]);
        }
    }
    for rel in AGENT_OWN {
        let path = home.join(rel);
        if path.is_dir() {
            add(&[s("--bind"), root.join("home").join(rel).as_os_str(), path.as_os_str()]);
        }
    }
    let chats = home.join(".claude/projects").join(claude_project_dir(folder));
    if chats.is_dir() {
        add(&[s("--bind"), chats.as_os_str(), chats.as_os_str()]);
    }
    for rel in AGENT_READABLE.iter().chain(READABLE) {
        let path = home.join(rel);
        // In a shared folder a link stays a link, so its target is what must be there.
        let is_link = AGENT_SHARED.iter().any(|d| Path::new(rel).starts_with(d)) && std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_symlink());
        let shown = if is_link { std::fs::canonicalize(&path).unwrap_or_default() } else { path };
        if shown.starts_with(home) && shown.exists() {
            add(&[s("--ro-bind"), shown.as_os_str(), shown.as_os_str()]);
        }
    }
    let own = root.join("boxes").join(name);
    add(&[s("--bind"), own.join("state").as_os_str(), home.join(".local/state/herdr-core").as_os_str()]);
    // OpenCode works through one server. With the outside port and password, it would use the outside one.
    add(&[s("--bind"), own.join("opencode").as_os_str(), home.join(".local/state/opencode").as_os_str()]);
    let service = home.join(".config/opencode/service.json");
    if service.exists() {
        add(&[s("--ro-bind"), own.join("opencode-service.json").as_os_str(), service.as_os_str()]);
    }
    add(&[s("--bind"), folder.as_os_str(), folder.as_os_str(), s("--chdir"), folder.as_os_str()]);

    add(&[s("--clearenv"), s("--setenv"), s("HOME"), home.as_os_str()]);
    let path = env_changes()
        .iter()
        .find(|(key, _)| key == "PATH")
        .and_then(|(_, value)| value.as_ref()?.to_str().map(String::from))
        .or_else(|| std::env::var("PATH").ok())
        .unwrap_or_else(|| "/usr/local/bin:/usr/bin:/bin".into());
    add(&[s("--setenv"), s("PATH"), s(&format!("{}:{path}", home.join(".local/bin").display()))]);
    for key in KEPT_ENV {
        if let Some(v) = std::env::var_os(key) {
            add(&[s("--setenv"), s(key), &v]);
        }
    }
    a
}

struct SandboxBox {
    home: PathBuf,
    name: String,
    dir: PathBuf,
}

impl SandboxBox {
    fn new(name: &str) -> Result<Self, String> {
        if !is_sandbox_name(name) {
            return Err("not a sandbox".into());
        }
        let home = home_dir()?;
        let dir = sandbox_root(&home).join("boxes").join(name);
        Ok(Self { home, name: name.into(), dir })
    }

    fn folder(&self) -> Option<PathBuf> {
        use std::os::unix::ffi::OsStringExt;
        std::fs::read(self.dir.join("folder")).ok().map(|b| std::ffi::OsString::from_vec(b).into())
    }

    /// The first process inside the holder, seen from outside. The command line is compared,
    /// because after a restart of the computer the number can belong to another program.
    fn holder_pid(&self) -> Option<i32> {
        let info: Value = serde_json::from_slice(&std::fs::read(self.dir.join("holder.json")).ok()?).ok()?;
        let pid = i32::try_from(info.get("child-pid")?.as_i64()?).ok().filter(|p| *p > 1)?;
        let cmd = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let state = self.dir.join("state");
        let mut args = cmd.split(|b| *b == 0);
        args.any(|a| a == state.as_os_str().as_encoded_bytes()).then_some(pid)
    }

    fn start_holder(&self, folder: &Path) -> Result<(), String> {
        let ready = self.dir.join("state/ready");
        let _ = std::fs::remove_file(&ready);
        prepare_sandbox_home(&self.home)?;
        prepare_opencode(&self.dir)?;
        let file = |name: &str| std::fs::File::create(self.dir.join(name)).map_err(|e| e.to_string());
        let start = r#"hc=$(command -v herdr-core || command -v hc) || { echo "hc is not installed" >&2; exit 127; }
"$hc" server start >/dev/null && : > "$HOME/.local/state/herdr-core/ready" && exec sleep infinity"#;
        program("bwrap")
            .args(["--info-fd", "1"])
            .args(sandbox_bwrap_args(&self.home, &self.name, folder))
            .args(["sh", "-c", start])
            .stdin(Stdio::null())
            .stdout(file("holder.json")?)
            .stderr(file("holder.log")?)
            .process_group(0)
            .spawn()
            .map_err(|e| format!("failed to run bwrap: {e}"))?;
        for _ in 0..200 {
            if ready.exists() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        self.stop_holder();
        let log = std::fs::read_to_string(self.dir.join("holder.log")).unwrap_or_default();
        Err(format!("The sandbox did not start. {}", log.trim()))
    }

    /// Ends every program in the sandbox: the kernel stops them with the first process.
    fn stop_holder(&self) {
        let Some(pid) = self.holder_pid() else { return };
        unsafe { libc::kill(pid, libc::SIGKILL) };
        for _ in 0..40 {
            if self.holder_pid().is_none() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Replaces this process with `cmd` inside the sandbox. Returns only on failure.
    fn enter(&self, cmd: &[std::ffi::OsString]) -> Result<(), String> {
        let folder = self.folder().ok_or("This sandbox was removed.")?;
        if !folder.is_dir() {
            return Err(format!("{} does not exist.", folder.display()));
        }
        {
            // Two connections at once must not start two holders.
            let lock = std::fs::File::create(self.dir.join("lock")).map_err(|e| e.to_string())?;
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            if self.holder_pid().is_none() {
                self.start_holder(&folder)?;
            }
        }
        let err = program("bwrap")
            .arg("--die-with-parent")
            .args(sandbox_bwrap_args(&self.home, &self.name, &folder))
            .args(cmd)
            .exec();
        Err(format!("failed to run bwrap: {err}"))
    }
}

/// `sash --sandbox <name> <command>...`: runs before the window starts and never returns to it.
pub(crate) fn run_sandbox_argument() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some("--sandbox".as_ref()) {
        return;
    }
    let name = args.next().unwrap_or_default().to_string_lossy().into_owned();
    let cmd: Vec<_> = args.collect();
    if let Err(e) = SandboxBox::new(&name).and_then(|b| b.enter(&cmd)) {
        eprintln!("sash: {e}");
    }
    std::process::exit(127);
}

#[derive(Serialize)]
pub(crate) struct Sandbox {
    pub(crate) machine: String,
    pub(crate) folder: String,
}

/// `exe` is the Sash program that hc runs to reach the sandbox.
pub(crate) fn create_sandbox(path: &str, exe: &str) -> Result<Sandbox, String> {
    let folder = std::fs::canonicalize(expand_local_path(path)).map_err(|e| format!("{path}: {e}"))?;
    let home = home_dir()?;
    check_sandbox_folder(&folder, &home)?;
    let text = folder.to_str().ok_or("This folder name is not valid text.")?.to_string();

    let base = sandbox_name(&text);
    let mut found = None;
    for n in 1..100 {
        let b = SandboxBox::new(&if n == 1 { base.clone() } else { format!("{base}-{n}") })?;
        if !b.dir.exists() || b.folder().as_deref() == Some(&folder) {
            found = Some(b);
            break;
        }
    }
    let b = found.ok_or("Too many sandboxes with this name.")?;
    let is_new = !b.dir.exists();
    let via = format!("{} --sandbox {} sh -c", shell_quote_path(exe), b.name);
    if !is_new {
        let known = run_cmd(&find_hc(), &["machine".into(), "ls".into(), "--json".into()])?;
        if known.contains(&format!("--sandbox {} sh -c\"", b.name)) {
            return Ok(Sandbox { machine: b.name, folder: text });
        }
    }
    std::fs::create_dir_all(b.dir.join("state")).map_err(|e| e.to_string())?;
    std::fs::write(b.dir.join("folder"), &text).map_err(|e| e.to_string())?;
    let add = ["machine", "add", "--temp", "--name", &b.name, "--via", &via].map(String::from);
    if let Err(e) = run_cmd(&find_hc(), &add) {
        if is_new {
            b.stop_holder();
            let _ = std::fs::remove_dir_all(&b.dir);
        }
        return Err(e);
    }
    Ok(Sandbox { machine: b.name, folder: text })
}

/// Stops the programs and forgets the machine. The project folder and the shared home folder stay.
pub(crate) fn remove_sandbox(name: &str, machine: &str) -> Result<(), String> {
    let b = SandboxBox::new(name)?;
    validate_non_flag(machine, "machine name")?;
    // First the machine: while hc knows it, hc connects again and starts a new holder.
    let forgotten = run_cmd(&find_hc(), &["machine".into(), "rm".into(), "--".into(), machine.into()]);
    b.stop_holder();
    if b.dir.exists() {
        std::fs::remove_dir_all(&b.dir).map_err(|e| e.to_string())?;
    }
    forgotten.map(|_| ())
}

/// True when bwrap is installed and the system lets it work. Bubblewrap is Linux only, so on macOS the
/// switch "Only this folder" never shows.
#[tauri::command]
pub(crate) async fn sandbox_available() -> Result<bool, String> {
    if !cfg!(target_os = "linux") {
        return Ok(false);
    }
    blocking(|| {
        let args = ["--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"];
        Ok(run_cmd("bwrap", &args.map(String::from)).is_ok())
    })
    .await
}

#[tauri::command]
pub(crate) async fn sandbox_create(path: String, watch: State<'_, BinaryWatchState>) -> Result<Sandbox, String> {
    if !cfg!(target_os = "linux") {
        return Err("\"Only this folder\" needs bubblewrap, which exists only on Linux.".into());
    }
    let exe = watch.exe_path.to_string_lossy().into_owned();
    blocking(move || create_sandbox(&path, &exe)).await
}

#[tauri::command]
pub(crate) async fn sandbox_remove(name: String, machine: String) -> Result<(), String> {
    blocking(move || remove_sandbox(&name, &machine)).await
}
