//! Every operation that writes, moves or deletes the user's files, on this computer and on a machine.
//! Other files call these and never `std::fs` or `rm` themselves; the test `only_fs_changes_files` checks it.
//!
//! - `fs_rm` moves to the trash. Only `delete_forever` deletes, and the user must have been asked for that.
//! - `fs_mv` and `fs_cp` never replace a file, unless the caller says `overwrite`.
//! - `fs_write` never leaves a half-written file.

use super::*;
use std::path::Path;

/// Starts the error when nothing was moved because there is no usable trash. The frontend looks for it.
pub(crate) const NO_TRASH: &str = "Cannot move to the trash";

fn at(path: &Path, e: impl std::fmt::Display) -> String {
    format!("{}: {e}", path.display())
}

// ---- rm ----

/// For tests: is this really inside the temporary folder, also after links and ".."?
#[cfg(test)]
fn in_temp(p: &Path) -> bool {
    let real = |p: &Path| std::fs::canonicalize(p).ok();
    matches!((p.parent().and_then(real), real(&std::env::temp_dir())), (Some(dir), Some(tmp)) if dir.starts_with(&tmp))
}

/// True for the home folder and every folder above it.
pub(crate) fn holds_home(path: &Path, home: &Path) -> bool {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    real(home).starts_with(real(path))
}

/// The path without a slash at the end, so that a link is taken as the link and not as its target.
/// Refuses what is never meant, such as "/", "~" and "dir/..".
fn rm_path(path: &str) -> Result<String, String> {
    let p = path.trim_end_matches('/');
    let last = p.rsplit('/').next().unwrap_or("").trim();
    if !(p.starts_with('/') || p.starts_with("~/")) || matches!(last, "" | "." | ".." | "~") {
        return Err(format!("refusing to delete \"{path}\""));
    }
    Ok(p.to_string())
}

/// The local item to remove, and if it is a folder. Only looks; `rm` calls it before it changes anything.
pub(crate) fn rm_target(path: &str, home: &Path) -> Result<(PathBuf, bool), String> {
    let p = expand_local_path(&rm_path(path)?);
    let is_dir = std::fs::symlink_metadata(&p).map_err(|e| at(&p, e))?.is_dir();
    if is_dir && (home.as_os_str().is_empty() || holds_home(&p, home)) {
        return Err("refusing to delete a folder that holds the home directory".into());
    }
    Ok((p, is_dir))
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

/// `rm` for a machine: the same rules, with plain commands. Returns the trash folder.
pub(crate) fn rm_by_command(path: &str, delete_forever: bool, machine: Option<&str>) -> Result<String, String> {
    let p = from_home(&rm_path(path)?);
    // The folder without links; the item itself may be a link. Without a clear answer nothing is removed.
    let (dir, name) = p.rsplit_once('/').ok_or("no such item")?;
    let real = run_at(&["realpath", if dir.is_empty() { "/" } else { dir }, "."], None, machine)?;
    let [dir, home] = real.lines().collect::<Vec<_>>()[..] else { return Err(format!("refusing to delete \"{path}\"")) };
    let item = Path::new(dir).join(name);
    if Path::new(home).starts_with(&item) {
        return Err("refusing to delete a folder that holds the home directory".into());
    }
    // As in `rm`: a test removes only in the temporary folder, whatever the checks above say.
    #[cfg(test)]
    assert!(machine.is_none() && in_temp(&item));
    if delete_forever {
        return run_at(&["rm", "-rf", "--", &p], None, machine);
    }
    let trash = "./.local/share/Trash/files";
    // The time keeps two items with one name apart.
    let to = format!("{trash}/{name}.{}", now_ms());
    run_at(&["mkdir", "-p", "--", trash], None, machine).map_err(|e| format!("{NO_TRASH}: {e}"))?;
    // Not NO_TRASH: on another file system `mv` copies, and may have stopped halfway.
    run_at(&["mv", "--", &p, &to], None, machine)
        .map_err(|e| format!("The move to the trash did not finish. Look at the item and at {to}: {e}"))?;
    Ok(trash.replacen('.', "~", 1))
}

/// The trash of the desktop. A rename, so the item moves whole or stays.
#[cfg(target_os = "linux")]
fn trash_local(p: &Path) -> Result<(), String> {
    use gtk::prelude::FileExt;
    // A test must never fill the user's own trash: see `in_test_home`.
    #[cfg(test)]
    assert!(in_temp(Path::new(&get_home())) && std::env::var("XDG_DATA_HOME").unwrap().starts_with(&get_home()), "this test needs in_test_home");
    // GIO reads "link/../f" as text, so the folder is resolved first. The item itself may be a link.
    let (Some(dir), Some(name)) = (p.parent(), p.file_name()) else { return Err(at(p, "no such item")) };
    let real = std::fs::canonicalize(dir).map_err(|e| at(dir, e))?.join(name);
    gtk::gio::File::for_path(real).trash(None::<&gtk::gio::Cancellable>).map_err(|e| format!("{NO_TRASH}: {}", e.message()))
}

/// Moves to the trash, or deletes with `delete_forever`. Never does the second when the first fails.
/// Returns the trash folder on a machine; empty on this computer.
pub(crate) fn rm(paths: &[String], delete_forever: bool, machine: Option<&str>) -> Result<String, String> {
    let paths = paths.iter().map(|p| rm_path(p)).collect::<Result<Vec<_>, _>>()?;
    let machine = machine.filter(|m| !m.is_empty());
    #[cfg(target_os = "linux")]
    if machine.is_none() {
        let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
        let mut items = Vec::with_capacity(paths.len());
        for p in &paths {
            // After the trash failed halfway, the first items are already there.
            if delete_forever && paths.len() > 1 && std::fs::symlink_metadata(expand_local_path(p)).is_err() {
                continue;
            }
            items.push(rm_target(p, &home)?);
        }
        // A wrong check must not cost a developer their files: tests remove only in the temporary folder.
        #[cfg(test)]
        assert!(items.iter().all(|(p, _)| in_temp(p)));
        for (p, is_dir) in &items {
            match (delete_forever, *is_dir) {
                (false, _) => trash_local(p)?,
                (true, true) => std::fs::remove_dir_all(p).map_err(|e| at(p, e))?,
                (true, false) => std::fs::remove_file(p).map_err(|e| at(p, e))?,
            }
        }
        return Ok(String::new());
    }
    let mut place = String::new();
    for p in &paths {
        place = rm_by_command(p, delete_forever, machine)?;
    }
    Ok(place)
}

#[tauri::command]
pub(crate) async fn fs_rm(path: String, delete_forever: Option<bool>, machine: Option<String>) -> Result<String, String> {
    blocking(move || rm(&[path], delete_forever.unwrap_or(false), machine.as_deref())).await
}

// ---- mv, cp ----

/// Renames a local item. Without `overwrite` it fails when the target exists, also when that
/// appeared only now.
pub(crate) fn mv(src: &Path, dst: &Path, overwrite: bool) -> std::io::Result<()> {
    if overwrite {
        return std::fs::rename(src, dst);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(std::io::Error::other);
        let (a, b) = (c(src)?, c(dst)?);
        // SAFETY: both are C strings that live until the call returns.
        let r = unsafe { libc::renameat2(libc::AT_FDCWD, a.as_ptr(), libc::AT_FDCWD, b.as_ptr(), libc::RENAME_NOREPLACE) };
        if r == 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        // Some file systems, such as NFS, do not know the flag.
        if !matches!(e.raw_os_error(), Some(libc::EINVAL) | Some(libc::ENOSYS)) {
            return Err(e);
        }
    }
    if std::fs::symlink_metadata(dst).is_ok() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(src, dst)
}

#[tauri::command]
pub(crate) async fn fs_mv(from: String, to: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        if machine.as_deref().filter(|s| !s.is_empty()).is_none() {
            let (src, dst) = (expand_local_path(&from), expand_local_path(&to));
            return mv(&src, &dst, false).map_err(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => format!("{} already exists", dst.display()),
                _ => format!("{} -> {}: {e}", src.display(), dst.display()),
            });
        }
        let on = machine.as_deref();
        let (src, dst) = (from_home(&from), from_home(&to));
        run_at(&["test", "!", "-e", &dst, "-a", "!", "-L", &dst], None, on).map_err(|_| format!("{to} already exists"))?;
        run_at(&["mv", "-n", "--", &src, &dst], None, on)?;
        // `mv -n` says nothing when the target appeared only now.
        run_at(&["test", "!", "-e", &src, "-a", "!", "-L", &src], None, on).map(|_| ()).map_err(|_| format!("{to} already exists"))
    }).await
}

pub(crate) fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    matches!((std::fs::metadata(a), std::fs::metadata(b)), (Ok(x), Ok(y)) if x.dev() == y.dev() && x.ino() == y.ino())
}

/// Copies a local file or folder into the folder `dir`, under the same name. With `overwrite`, a file
/// is replaced and a folder is merged into the one that is there.
pub(crate) fn cp(src: &Path, dir: &Path, overwrite: bool) -> Result<PathBuf, String> {
    if let (Ok(s), Ok(d)) = (std::fs::canonicalize(src), std::fs::canonicalize(dir)) {
        if s.is_dir() && d.starts_with(&s) {
            return Err(format!("cannot copy folder {} into itself", src.display()));
        }
    }
    let name = src.file_name().ok_or_else(|| at(src, "no file name"))?;
    let dst = dir.join(name);
    // Also through a symlink or a hard link: a copy onto itself would empty the file.
    if same_file(src, &dst) {
        return Ok(dst);
    }
    let is_real_dir = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    if !overwrite && std::fs::symlink_metadata(&dst).is_ok() {
        return Err(format!("{} already exists", dst.display()));
    }
    if is_real_dir(src) && is_real_dir(&dst) {
        for entry in std::fs::read_dir(src).map_err(|e| at(src, e))? {
            cp(&entry.map_err(|e| at(src, e))?.path(), &dst, true)?;
        }
        return Ok(dst);
    }
    // Beside the target and then renamed: a failed copy leaves the old file whole, and a link in the
    // target folder is replaced, not written through.
    let part = Part::new(dir)?;
    let out = program("cp").args(["-Rp", "--"]).arg(src).arg(part.path("")).output().map_err(|e| at(src, e))?;
    if !out.status.success() {
        return Err(format!("copy failed ({} -> {}): {}", src.display(), dst.display(), String::from_utf8_lossy(&out.stderr).trim()));
    }
    take(&part.0.join(name), &dst, overwrite).map_err(|e| at(&dst, e))?;
    Ok(dst)
}

/// `mv` for a finished copy. A read-only folder cannot be moved, so it is writable for that moment.
fn take(src: &Path, dst: &Path, overwrite: bool) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::symlink_metadata(src)?.permissions();
    if !std::fs::symlink_metadata(src)?.is_dir() || mode.mode() & 0o200 != 0 {
        return mv(src, dst, overwrite);
    }
    std::fs::set_permissions(src, PermissionsExt::from_mode(mode.mode() | 0o700))?;
    mv(src, dst, overwrite)?;
    std::fs::set_permissions(dst, mode)
}

/// Replaces or makes a file on a machine. `fill` writes the new text to a file beside the target, which is
/// then renamed, so a broken connection leaves the old file whole. Links and permissions stay.
pub(crate) fn put(path: &str, machine: Option<&str>, fill: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    let p = from_home(path);
    run_at(&["test", "!", "-d", &p], None, machine).map_err(|_| format!("{path} is a folder"))?;
    let old = match run_at(&["test", "-e", &p], None, machine) {
        Ok(_) => Some(run_at(&["realpath", &p], None, machine)?.trim_end_matches('\n').to_string()),
        Err(_) => None,
    };
    let target = old.as_deref().unwrap_or(&p);
    let dir = target.rsplit_once('/').map_or(".", |(dir, _)| dir);
    let part = format!("{dir}/.sash-part-{}", now_ms());
    let work = || {
        if old.is_some() {
            run_at(&["cp", "-p", "--", target, &part], None, machine)?; // for its permissions
        }
        fill(&part)?;
        run_at(&["mv", "-f", "--", &part, target], None, machine).map(|_| ())
    };
    work().inspect_err(|_| {
        let _ = run_at(&["rm", "-f", "--", &part], None, machine);
    })
}

/// `put` with the bytes themselves.
pub(crate) fn put_bytes(path: &str, bytes: &[u8], machine: Option<&str>) -> Result<(), String> {
    put(path, machine, |part| run_at(&["dd", &format!("of={part}")], Some(bytes), machine).map(|_| ()))
}

/// A new folder of our own for files that are not complete yet. It is deleted with what is left in it,
/// so a failed copy can never remove something of the user's.
pub(crate) struct Part(PathBuf);

impl Part {
    pub(crate) fn new(dir: &Path) -> Result<Self, String> {
        let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let own = dir.join(format!(".sash-part-{}-{seq}", std::process::id()));
        std::fs::create_dir(&own).map_err(|e| at(&own, e))?; // fails when it exists
        Ok(Self(own))
    }

    pub(crate) fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    pub(crate) fn write(&self, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
        let p = self.path(name);
        std::fs::write(&p, bytes).map_err(|e| at(&p, e))?;
        Ok(p)
    }

    /// Moves a complete item into `dir`, under the first free name: "a.txt", then "a (1).txt".
    pub(crate) fn place(&self, item: &Path, dir: &Path, name: &str) -> Result<PathBuf, String> {
        loop {
            let dst = unique_download_path(dir, name)?;
            match take(item, &dst, false) {
                Ok(()) => return Ok(dst),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue, // taken just now
                Err(e) => return Err(at(&dst, e)),
            }
        }
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        // A copied read-only folder cannot be emptied before this. Links are not followed.
        fn open(dir: &Path) {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, PermissionsExt::from_mode(0o700));
            for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                if e.file_type().is_ok_and(|t| t.is_dir()) {
                    open(&e.path());
                }
            }
        }
        open(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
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

// ---- write ----

#[tauri::command]
pub(crate) async fn fs_write(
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
            write_file(&p, content.as_bytes())
        }
    }).await
}

/// Saves a user's file so that a crash or a full disk never leaves it cut short: writes a temporary
/// file next to it, then renames. Keeps symlinks and permissions. Writes in place when a rename would
/// change more than the content (hard links, another owner) or the folder is not writable.
pub(crate) fn write_file(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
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
    let is_new = std::fs::symlink_metadata(path).is_err();
    std::fs::write(path, content).map_err(|e| {
        if is_new {
            let _ = std::fs::remove_file(path); // no empty file on a full disk
        }
        fail(e)
    })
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

// ---- mkdir, touch, mktemp ----

#[tauri::command]
pub(crate) async fn fs_mkdir(path: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || run_at(&["mkdir", "-p", "--", &from_home(&path)], None, machine.as_deref()).map(|_| ())).await
}

/// Makes an empty file. A file that is there keeps its text.
#[tauri::command]
pub(crate) async fn fs_touch(path: String, machine: Option<String>) -> Result<(), String> {
    blocking(move || {
        let (p, on) = (from_home(&path), machine.as_deref());
        if let Some((dir, _)) = p.rsplit_once('/').filter(|(dir, _)| !dir.is_empty()) {
            run_at(&["mkdir", "-p", "--", dir], None, on)?;
        }
        run_at(&["touch", "--", &p], None, on).map(|_| ())
    }).await
}

/// Makes a new empty folder in the machine's temporary directory and returns its path.
pub(crate) fn create_temp_dir(machine: Option<&str>) -> Result<String, String> {
    let out = run_at(&["mktemp", "-d", "-t", "tmp-XXXXXX"], None, machine)?;
    let path = out.trim();
    if !path.starts_with('/') || path.contains('\n') {
        return Err(format!("unexpected answer from mktemp: {path}"));
    }
    Ok(path.to_string())
}

#[tauri::command]
pub(crate) async fn fs_mktemp(machine: Option<String>) -> Result<String, String> {
    blocking(move || create_temp_dir(machine.as_deref())).await
}
