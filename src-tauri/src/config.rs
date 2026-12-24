//! Config files in ~/.config/sash and user extensions.

use super::*;

#[derive(Serialize)]
pub(crate) struct UserExtensionFile {
    pub(crate) id: String,
    pub(crate) path: String,
    pub(crate) code: String,
}

#[tauri::command]
pub(crate) async fn list_user_extensions() -> Result<(String, Vec<UserExtensionFile>), String> {
    blocking(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let dir = PathBuf::from(&home).join(".config/sash/extensions");
        let _ = std::fs::create_dir_all(&dir);
        let readme = dir.join("README.md");
        if !readme.exists() {
            let sample = r#"# Sash User Extensions

Drop any ES module at `<name>/index.js` (or `<name>.js`) in this folder and click **Reload Extensions** in Settings (`Ctrl+,`).

```js
export default {
  id: "hello",
  name: "Hello Pane",
  description: "Example user extension",
  defaultEnabled: true,
  activate(ctx) {
    ctx.registerPane({
      type: "ext:hello",
      label: "Hello",
      mount(container) {
        container.innerHTML = `<div style="padding:16px">Hello from user extension!</div>`;
        return { dispose() {} };
      },
    });
    ctx.registerTopBarButton({
      id: "hello-btn",
      label: "Hello",
      title: "Open Hello pane",
      onClick: () => ctx.openPane("ext:hello", "Hello", {}, { dir: "row" }),
    });
  },
};
```
"#;
            let _ = std::fs::write(&readme, sample);
        }

        let mut list = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_dir() {
                    let entry_js = p.join("index.js");
                    if entry_js.is_file() {
                        if let Ok(code) = std::fs::read_to_string(&entry_js) {
                            let id = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
                            list.push(UserExtensionFile {
                                id,
                                path: entry_js.to_string_lossy().into_owned(),
                                code,
                            });
                        }
                    }
                } else if p.extension().and_then(|s| s.to_str()) == Some("js") {
                    if let Ok(code) = std::fs::read_to_string(&p) {
                        let id = p.file_stem().unwrap_or_default().to_string_lossy().into_owned();
                        list.push(UserExtensionFile {
                            id,
                            path: p.to_string_lossy().into_owned(),
                            code,
                        });
                    }
                }
            }
        }
        list.sort_by(|a, b| a.id.cmp(&b.id));
        Ok((dir.to_string_lossy().into_owned(), list))
    }).await
}

pub(crate) fn workbench_config_path(name: &str) -> Result<PathBuf, String> {
    if !matches!(name, "state.json" | "settings.json" | "keys.json" | "sash.log") {
        return Err(format!("invalid sash config file: {name}"));
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    Ok(PathBuf::from(&home).join(".config/sash").join(name))
}

#[tauri::command]
pub(crate) async fn workbench_load_file(name: String) -> Result<Option<String>, String> {
    blocking(move || {
        let path = workbench_config_path(&name)?;
        match std::fs::read_to_string(&path) {
            Ok(s) => Ok(Some(s)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Seamless one-time migration from legacy ~/.config/workbench/
                let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
                let legacy = PathBuf::from(&home).join(".config/workbench").join(&name);
                if let Ok(s) = std::fs::read_to_string(&legacy) {
                    let _ = atomic_write_file(&path, s.as_bytes());
                    return Ok(Some(s));
                }
                Ok(None)
            }
            Err(e) => Err(e.to_string()),
        }
    }).await
}

/// The user's tmux.conf, from the places where tmux looks for it. Only the first MB.
pub(crate) fn read_tmux_conf(home: &std::path::Path, xdg: Option<PathBuf>) -> Option<String> {
    use std::io::Read;
    let mut places = vec![home.join(".tmux.conf")];
    places.extend(xdg.map(|x| x.join("tmux/tmux.conf")));
    places.push(home.join(".config/tmux/tmux.conf"));
    let path = places.into_iter().find(|p| p.is_file())?;
    let mut raw = Vec::new();
    std::fs::File::open(path).ok()?.take(1 << 20).read_to_end(&mut raw).ok()?;
    Some(String::from_utf8_lossy(&raw).into_owned())
}

#[tauri::command]
pub(crate) async fn tmux_conf() -> Result<Option<String>, String> {
    blocking(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let xdg = std::env::var("XDG_CONFIG_HOME").ok().filter(|x| !x.is_empty()).map(PathBuf::from);
        Ok(read_tmux_conf(std::path::Path::new(&home), xdg))
    }).await
}

/// Saves a user's file so that a crash or a full disk never leaves it cut short: writes a temporary
/// file next to it, then renames. Keeps symlinks and permissions. Writes in place when a rename would
/// change more than the content (hard links, another owner) or the folder is not writable.
pub(crate) fn write_user_file(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("{}: {e}", path.display());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Follow symlinks, so that the link stays and its target is replaced.
        let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let old = std::fs::metadata(&target).ok();
        // Must fail for a read-only file, as a direct write would.
        if old.is_some() {
            std::fs::OpenOptions::new().write(true).open(&target).map_err(fail)?;
        }
        let simple = old.as_ref().map(|m| m.is_file() && m.nlink() == 1).unwrap_or(false);
        if let (true, Some(old), Some(dir), Some(name)) = (simple, old, target.parent(), target.file_name()) {
            let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = dir.join(format!(".{}.{}.{seq}.sash-tmp", name.to_string_lossy(), std::process::id()));
            if let Ok(mut f) = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
                let same_owner = f
                    .metadata()
                    .map(|m| m.uid() == old.uid() && m.gid() == old.gid())
                    .unwrap_or(false);
                if same_owner {
                    let res = f
                        .set_permissions(old.permissions())
                        .and_then(|_| f.write_all(content))
                        .and_then(|_| f.sync_all())
                        .and_then(|_| std::fs::rename(&tmp, &target));
                    if res.is_err() {
                        let _ = std::fs::remove_file(&tmp);
                    }
                    return res.map_err(fail);
                }
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
    std::fs::write(path, content).map_err(fail)
}

pub(crate) fn atomic_write_file(path: &PathBuf, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// A JSON file that cannot be read, such as keys.json after a typing mistake, is kept as `<name>.bad`
/// before the app writes its own version over it.
pub(crate) fn keep_broken_json(path: &std::path::Path) {
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
        return;
    }
    let Ok(old) = std::fs::read(path) else { return };
    if !old.is_empty() && serde_json::from_slice::<serde::de::IgnoredAny>(&old).is_err() {
        let _ = std::fs::rename(path, path.with_extension("json.bad"));
    }
}

#[tauri::command]
pub(crate) async fn workbench_save_file(name: String, content: String) -> Result<(), String> {
    blocking(move || {
        let path = workbench_config_path(&name)?;
        keep_broken_json(&path);
        atomic_write_file(&path, content.as_bytes())
    }).await
}
