//! Git and jj: status, diff sources, stage, commit, push, branches, worktrees.

use super::*;

#[derive(Serialize)]
pub(crate) struct RepoFile {
    pub(crate) status: String,
    pub(crate) path: String,
    pub(crate) staged: bool,
}

#[derive(Serialize)]
pub(crate) struct RepoCommit {
    pub(crate) id: String,
    pub(crate) short_id: String,
    pub(crate) message: String,
    pub(crate) author: String,
    pub(crate) age: String,
    pub(crate) refs: String,
}

#[derive(Serialize)]
pub(crate) struct RepoStatus {
    /// The folder does not exist (the machine answered). An unreachable machine is an error instead.
    pub(crate) missing: bool,
    /// Folder that the file paths are relative to: the git root, or empty when it is the asked folder.
    pub(crate) root: String,
    pub(crate) branch: String,
    pub(crate) ahead: i32,
    pub(crate) behind: i32,
    pub(crate) is_jj: bool,
    pub(crate) files: Vec<RepoFile>,
    /// Paths that Git ignores, relative to the asked folder; a folder ends with "/" and stands for all below it.
    pub(crate) ignored: Vec<String>,
}

pub(crate) fn unquote_git_path(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        let inner = &t[1..t.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('r') => out.push('\r'),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => out.push('\\'),
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        t.to_string()
    }
}

#[tauri::command]
pub(crate) async fn repo_status(cwd: String, machine: Option<String>) -> Result<RepoStatus, String> {
    blocking(move || {
        let script = r#"
[ -d "$1" ] || { echo "MISSING"; exit 0; }
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  echo "KIND:jj"
  bm=$(jj --no-pager --color=never log -r 'closest_bookmark(@) | @-' --no-graph -T 'bookmarks.join(" ")' 2>/dev/null | head -n 1 | tr -s ' ')
  [ -n "$bm" ] || bm=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "@")
  echo "BRANCH:$bm"
  jj --no-pager --color=never diff --summary 2>/dev/null | sed 's/^/FILE:/'
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "KIND:git"
  [ -z "$(git rev-parse --show-prefix)" ] || echo "ROOT:$(git rev-parse --show-toplevel)"
  git --no-optional-locks -c core.fsmonitor=false -c core.quotePath=false status --porcelain=v1 -b 2>/dev/null | while IFS= read -r line; do
    case "$line" in
      '## '*) echo "HEAD:${line#\#\# }" ;;
      *)      echo "GFILE:$line" ;;
    esac
  done
fi
# Ignored paths, like VS Code shows them in grey. --directory stops at an ignored folder.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git -c core.fsmonitor=false -c core.quotePath=false ls-files --others --ignored --exclude-standard --directory 2>/dev/null \
    | head -n 2000 | sed 's/^/IGN:/'
fi
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[])?;
        let mut is_jj = false;
        let mut missing = false;
        let mut root = String::new();
        let mut branch = String::new();
        let mut ahead = 0;
        let mut behind = 0;
        let mut files = Vec::new();
        let mut ignored = Vec::new();
        for line in out.lines() {
            if let Some(p) = line.strip_prefix("IGN:") {
                if !p.is_empty() {
                    ignored.push(p.to_string());
                }
            } else if line == "MISSING" {
                missing = true;
            } else if let Some(r) = line.strip_prefix("ROOT:") {
                root = r.trim().to_string();
            } else if let Some(k) = line.strip_prefix("KIND:") {
                is_jj = k.trim() == "jj";
            } else if let Some(b) = line.strip_prefix("BRANCH:") {
                branch = b.trim().to_string();
            } else if let Some(h) = line.strip_prefix("HEAD:") {
                let parts: Vec<&str> = h.split("...").collect();
                branch = parts[0].trim().to_string();
                if let Some(rest) = parts.get(1) {
                    if let Some(a) = rest.find("ahead ") {
                        ahead = rest[a + 6..]
                            .split(|c: char| !c.is_ascii_digit())
                            .next()
                            .and_then(|n| n.parse().ok())
                            .unwrap_or(0);
                    }
                    if let Some(b) = rest.find("behind ") {
                        behind = rest[b + 7..]
                            .split(|c: char| !c.is_ascii_digit())
                            .next()
                            .and_then(|n| n.parse().ok())
                            .unwrap_or(0);
                    }
                }
            } else if let Some(f) = line.strip_prefix("FILE:") {
                let mut sp = f.trim().splitn(2, char::is_whitespace);
                if let (Some(st), Some(p)) = (sp.next(), sp.next()) {
                    files.push(RepoFile {
                        status: st.trim().to_string(),
                        path: p.trim().to_string(),
                        staged: false,
                    });
                }
            } else if let Some(f) = line.strip_prefix("GFILE:") {
                if let Some(raw_slice) = f.get(3..) {
                    let bytes = f.as_bytes();
                    let x = bytes[0] as char;
                    let y = bytes[1] as char;
                    let raw_p = raw_slice.trim();
                    let path = unquote_git_path(raw_p.split(" -> ").last().unwrap_or(raw_p));
                    if x == '?' && y == '?' {
                        files.push(RepoFile {
                            status: "U".to_string(),
                            path,
                            staged: false,
                        });
                    } else if x == 'U' || y == 'U' || (x == y && matches!(x, 'A' | 'D')) {
                        // A merge conflict. "U" is a new file here.
                        files.push(RepoFile { status: "!".to_string(), path, staged: false });
                    } else {
                        if x != ' ' && x != '?' {
                            files.push(RepoFile {
                                status: x.to_string(),
                                path: path.clone(),
                                staged: true,
                            });
                        }
                        if y != ' ' && y != '?' {
                            files.push(RepoFile {
                                status: y.to_string(),
                                path,
                                staged: false,
                            });
                        }
                    }
                }
            }
        }
        Ok(RepoStatus {
            missing,
            root,
            branch,
            ahead,
            behind,
            is_jj,
            files,
            ignored,
        })
    }).await
}

#[tauri::command]
pub(crate) async fn repo_original_file(
    cwd: String,
    rel_path: String,
    machine: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  jj --no-pager --color=never file show -r @- -- "$2" 2>/dev/null || true
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git show "HEAD:$2" -- 2>/dev/null || true
fi
"#;
        run_shell_at(&cwd, machine.as_deref(), script, &[&rel_path])
    }).await
}

#[tauri::command]
pub(crate) async fn repo_file_at(
    cwd: String,
    rev: String,
    rel_path: String,
    machine: Option<String>,
) -> Result<String, String> {
    validate_rev(&rev)?;
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  jj --no-pager --color=never file show -r "$2" -- "$3" 2>/dev/null || true
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git show "$2:$3" -- 2>/dev/null || true
fi
"#;
        run_shell_at(&cwd, machine.as_deref(), script, &[&rev, &rel_path])
    }).await
}

#[tauri::command]
pub(crate) async fn repo_stage(
    cwd: String,
    path: Option<String>,
    stage: bool,
    machine: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let p = path.unwrap_or_default();
        let script = if stage {
            r#"
cd "$1" || exit 1
top=$(git rev-parse --show-toplevel 2>/dev/null) && cd -- "$top"
if [ -n "$2" ]; then
  # `git add` marks a conflict as solved, also with the conflict markers still in the file.
  [ ! -d "$2" ] || [ -z "$(git --literal-pathspecs ls-files -u -- "$2" | head -n 1)" ] || { echo "Some files in this folder have merge conflicts. Solve and stage them one by one" >&2; exit 1; }
  git --literal-pathspecs add -- "$2" # literal: "[id].tsx" is one file, not a pattern
else
  [ -z "$(git ls-files -u | head -n 1)" ] || { echo "Some files have merge conflicts. Solve and stage them one by one" >&2; exit 1; }
  git add -u # tracked files only: a new file is staged by its own row
fi
"#
        } else {
            r#"
cd "$1" || exit 1
top=$(git rev-parse --show-toplevel 2>/dev/null) && cd -- "$top"
if git --literal-pathspecs status --porcelain -uno ${2:+-- "$2"} | grep -q '^[ARC]D'; then
  echo "A staged file is deleted on disk, so the staged text is its only copy. Discard the deletion first" >&2; exit 1
fi
if ! git rev-parse -q --verify HEAD >/dev/null; then
  git --literal-pathspecs rm --cached -rq -- "${2:-.}" # before the first commit
elif [ -n "$2" ]; then
  git --literal-pathspecs reset -q HEAD -- "$2"
else
  for open in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
    [ ! -e "$(git rev-parse --git-path $open)" ] || { echo "A merge or cherry-pick is open, and this would end it. Unstage single files" >&2; exit 1; }
  done
  git reset -q HEAD
fi
"#
        };
        run_shell_at(&cwd, machine.as_deref(), script, &[&p])?;
        Ok(())
    }).await
}

/// jj lists a rename as "src/{a => b}.rs". Both names are needed to undo it.
pub(crate) fn jj_names(path: &str) -> Vec<String> {
    let parts = path.split_once('{').and_then(|(before, rest)| {
        let (inside, after) = rest.split_once('}')?;
        let (old, new) = inside.split_once(" => ")?;
        // An empty side leaves two slashes: "a/{ => b}/c".
        Some([old, new].map(|x| format!("{before}{x}{after}").replace("//", "/")).to_vec())
    });
    parts.unwrap_or_else(|| vec![path.to_string()])
}

/// Discards changes so that they can come back: edits go to `git stash`, new files (`untracked`) to the
/// trash. `jj` is what the list came from; jj has its own undo.
#[tauri::command]
pub(crate) async fn repo_discard(
    cwd: String,
    paths: Vec<String>,
    untracked: bool,
    jj: bool,
    delete_forever: Option<bool>,
    machine: Option<String>,
) -> Result<(), String> {
    for p in &paths {
        validate_repo_rel_path(p)?;
    }
    if paths.is_empty() {
        return Err("no file given".into());
    }
    blocking(move || {
        let on = machine.as_deref();
        if jj {
            // jj is often in ~/.local/bin, which is not on every PATH.
            let own = format!("{}/.local/bin/jj", run_at(&["pwd"], None, on)?.trim());
            let jj = ["jj", &own].into_iter().find(|jj| run_in(&cwd, &[jj, "root"], None, on).is_ok()).ok_or("jj was not found")?;
            // Quoted: jj reads a bare name such as "all()" as an expression.
            let quoted = |p: String| format!("file:\"{}\"", p.replace('\\', "\\\\").replace('"', "\\\""));
            let files: Vec<String> = paths.iter().flat_map(|p| jj_names(p)).map(quoted).collect();
            let mut argv = vec![jj, "--no-pager", "restore", "--"];
            argv.extend(files.iter().map(String::as_str));
            return run_in(&cwd, &argv, None, on).map(|_| ());
        }
        // `git status` prints paths from the repository root.
        let top = git(&cwd, &["rev-parse", "--show-toplevel"], on)?;
        let top = top.trim_end_matches('\n');
        if untracked {
            for some in paths.chunks(500) {
                let mut args = vec!["--literal-pathspecs", "ls-files", "--"];
                args.extend(some.iter().map(String::as_str));
                if let Some(file) = git(top, &args, on)?.lines().next() {
                    return Err(format!("{file} is not a new file"));
                }
            }
            let files: Vec<String> = paths.iter().map(|p| format!("{top}/{p}")).collect();
            return rm(&files, delete_forever.unwrap_or(false), on).map(|_| ());
        }
        // A deleted file has no text to keep, and a stash fails when it was never committed. This writes the
        // staged text back, and never over a file that is there.
        let mut gone = Vec::new();
        for some in paths.chunks(500) {
            let mut args = vec!["--literal-pathspecs", "ls-files", "-d", "-z", "--"];
            args.extend(some.iter().map(String::as_str));
            gone.extend(git(top, &args, on)?.split('\0').filter(|p| !p.is_empty()).map(String::from));
        }
        if !gone.is_empty() {
            git_input(top, &["checkout-index", "-u", "-z", "--stdin"], Some(gone.join("\0").as_bytes()), on)?;
        }
        let paths: Vec<String> = paths.into_iter().filter(|p| !gone.contains(p)).collect();
        if paths.is_empty() {
            return Ok(());
        }
        // Always by name: without names Git resets the whole folder, and files it does not track can go.
        let label = match &paths[..] {
            [one] => format!("Discarded in Sash: {one}"),
            _ => format!("Discarded in Sash: {} files", paths.len()),
        };
        let last = || git(top, &["rev-parse", "-q", "--verify", "refs/stash"], on).unwrap_or_default();
        let before = last();
        // What is staged stays staged.
        let args = ["--literal-pathspecs", "stash", "push", "-q", "--keep-index", "-m", &label, "--pathspec-from-file=-", "--pathspec-file-nul"];
        git_input(top, &args, Some(paths.join("\0").as_bytes()), on)?;
        if last() == before {
            return Err("Git found nothing to discard, for example because the change is inside a submodule".into());
        }
        Ok(())
    }).await
}

#[tauri::command]
pub(crate) async fn repo_commit(
    cwd: String,
    message: String,
    stage_all: bool,
    machine: Option<String>,
) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Commit message is empty".into());
    }
    blocking(move || {
        let flag = if stage_all { "1" } else { "0" };
        let script = r#"
cd "$1" || exit 1
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  jj --no-pager commit -m "$2"
else
  if [ "$3" = "1" ]; then
    [ -z "$(git ls-files -u | head -n 1)" ] || { echo "Some files have merge conflicts. Solve and stage them one by one" >&2; exit 1; }
    git add -u # tracked files only: result files and notes that were never added stay out
  fi
  git commit -m "$2"
fi
"#;
        run_shell_at_timeout(&cwd, machine.as_deref(), script, &[&message, flag], REMOTE_SLOW_TIMEOUT)
    }).await
}

/// Part of a push script. These settings of the user make a plain `git push` replace other people's commits.
const NO_FORCE: &str = r#"if git config --get-regexp '^remote\..*\.push$' '^\+' >/dev/null || git config --type=bool --get-regexp '^remote\..*\.mirror$' | grep -q ' true$'; then
  echo "The settings of this repository force every push (remote.*.push or remote.*.mirror). Push in a terminal" >&2; exit 1
fi"#;

/// Commits only the changes of one file that touch the lines `from`..`to` of its saved text, and
/// pushes when asked. Everything else in the working copy stays uncommitted.
#[tauri::command]
pub(crate) async fn repo_commit_lines(
    cwd: String,
    name: String,
    from: u32,
    to: u32,
    message: String,
    push: bool,
    machine: Option<String>,
) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Commit message is empty".into());
    }
    validate_non_flag(&name, "file name")?;
    if name.contains('/') {
        return Err("invalid file name".into());
    }
    blocking(move || {
        let script = r#"
cd -- "$1" || exit 1
export PATH="$HOME/.local/bin:$PATH"
export GIT_TERMINAL_PROMPT=0
export SSH_ASKPASS_REQUIRE=never
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  echo "Committing single lines works only in a git repository; this one uses jj" >&2; exit 1
fi
top=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "Not in a git repository" >&2; exit 1; }
file=$(git --literal-pathspecs ls-files --full-name -- "./$2")
[ -n "$file" ] || { echo "This file is not in the repository yet" >&2; exit 1; }
cd -- "$top" || exit 1
git diff --cached --quiet || { echo "Other changes are already staged. Commit or unstage them first" >&2; exit 1; }
[ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || { echo "A merge is open. Commit all of it" >&2; exit 1; }
tmp=$(mktemp) || exit 1
trap 'rm -f "$tmp"' EXIT
# Keep the header and the hunks whose new lines touch the selection (a pure deletion sits between two lines).
# Without the hunks left out, the ones after them start earlier or later by `off` lines.
git --literal-pathspecs diff -U0 --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ -- "$file" | awk -v a="$3" -v b="$4" '
  /^@@/ { split($3, p, ","); lo = substr(p[1], 2) + 0; n = (p[2] == "" ? 1 : p[2] + 0)
          hi = (n == 0 ? lo + 1 : lo + n - 1); keep = (lo <= b && hi >= a)
          split($2, q, ","); m = (q[2] == "" ? 1 : q[2] + 0)
          if (!keep) off += n - m
          else { print "@@ " $2 " +" (lo - off) "," n " @@"; next } }
  /^@@/ || started { started = 1; if (keep) print; next }
  { print }' > "$tmp"
grep -q '^@@' "$tmp" || { echo "No change on these lines" >&2; exit 1; }
git apply --cached --unidiff-zero "$tmp" || exit 1
git commit -q -m "$5" || { git --literal-pathspecs reset -q -- "$file"; exit 1; }
rev=$(git log -1 --format=%h)
if [ "$6" = "1" ]; then
  NO_FORCE
  git rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1 || {
    echo "Committed $rev. Not pushed: branch $(git branch --show-current) has no upstream branch" >&2; exit 1; }
  out=$(git push -q 2>&1) || { echo "Committed $rev, but the push failed: $out" >&2; exit 1; }
  echo "Committed $rev and pushed"
else
  echo "Committed $rev"
fi
"#;
        let (from, to) = (from.to_string(), to.to_string());
        let push = if push { "1" } else { "0" };
        run_shell_at_timeout(&cwd, machine.as_deref(), &script.replace("NO_FORCE", NO_FORCE), &[&name, &from, &to, &message, push], REMOTE_SLOW_TIMEOUT)
    }).await
}

#[tauri::command]
pub(crate) async fn repo_sync(
    cwd: String,
    action: String,
    machine: Option<String>,
) -> Result<String, String> {
    if !matches!(action.as_str(), "push" | "push-new" | "pull") {
        return Err(format!("invalid sync action: {action}"));
    }
    blocking(move || {
        let script = r#"
cd -- "$1" || exit 1
export PATH="$HOME/.local/bin:$PATH"
export GIT_TERMINAL_PROMPT=0
export SSH_ASKPASS_REQUIRE=never
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  if [ "$2" = "push" ]; then
    jj --no-pager git push
  else
    jj --no-pager git fetch
  fi
else
  NO_FORCE
  if [ "$2" = "push" ]; then
    git push
  elif [ "$2" = "push-new" ]; then
    # A branch without an upstream: create it on the remote (origin, or the only one) and follow it.
    remote=$(git remote | grep -x origin || git remote | head -n 1)
    [ -n "$remote" ] || { echo "This repository has no remote" >&2; exit 1; }
    git push -u "$remote" HEAD 2>&1
  else
    # As `git pull --ff-only`, which would overwrite an ignored file such as .env without a word.
    git fetch && git -c merge.autoStash=false merge --ff-only --no-overwrite-ignore '@{u}'
  fi
fi
"#;
        run_shell_at_timeout(&cwd, machine.as_deref(), &script.replace("NO_FORCE", NO_FORCE), &[&action], REMOTE_SLOW_TIMEOUT)
    }).await
}

#[tauri::command]
pub(crate) async fn repo_log(
    cwd: String,
    limit: u32,
    machine: Option<String>,
) -> Result<Vec<RepoCommit>, String> {
    blocking(move || {
        let lim = limit.clamp(1, 60).to_string();
        let script = r#"
cd "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  jj --no-pager --color=never log --no-graph -n "$2" -T 'change_id.short(8) ++ "\t" ++ commit_id.short(8) ++ "\t" ++ author.name() ++ "\t" ++ committer.timestamp().ago() ++ "\t" ++ bookmarks.join(",") ++ "\t" ++ coalesce(description.first_line(), "(no description)") ++ "\n"' 2>/dev/null || true
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git log -n "$2" --format='%H%x09%h%x09%an%x09%cr%x09%D%x09%s' 2>/dev/null || true
fi
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[&lim])?;
        let mut commits = Vec::new();
        for line in out.lines() {
            let parts: Vec<&str> = line.splitn(6, '\t').collect();
            if parts.len() == 6 {
                commits.push(RepoCommit {
                    id: parts[0].trim().to_string(),
                    short_id: parts[1].trim().to_string(),
                    author: parts[2].trim().to_string(),
                    age: parts[3].trim().to_string(),
                    refs: parts[4].trim().to_string(),
                    message: parts[5].trim().to_string(),
                });
            }
        }
        Ok(commits)
    }).await
}

#[tauri::command]
pub(crate) async fn repo_commit_files(
    cwd: String,
    rev: String,
    machine: Option<String>,
) -> Result<Vec<RepoFile>, String> {
    validate_rev(&rev)?;
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; then
  jj --no-pager --color=never diff -r "$2" --summary 2>/dev/null || true
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git -c core.quotePath=false diff-tree --root --no-commit-id --name-status -r "$2" -- 2>/dev/null || true
fi
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[&rev]).unwrap_or_default();
        let mut files = Vec::new();
        for line in out.lines() {
            let mut sp = line.trim().splitn(2, char::is_whitespace);
            if let (Some(st), Some(p)) = (sp.next(), sp.next()) {
                let status = st.trim().chars().next().map(|c| c.to_string()).unwrap_or_else(|| "M".into());
                let path = p.trim().split('\t').last().unwrap_or(p.trim()).to_string();
                files.push(RepoFile {
                    status,
                    path,
                    staged: false,
                });
            }
        }
        Ok(files)
    }).await
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct RepoBranch {
    pub(crate) name: String,
    pub(crate) current: bool,
    /// Exists only on a remote: `git switch` creates the local branch from it.
    pub(crate) remote: bool,
}

/// Lines of `%(HEAD)<TAB>%(refname)`: local branches in the given order, then remote-only ones.
pub(crate) fn parse_branch_refs(out: &str) -> Vec<RepoBranch> {
    let refs: Vec<(bool, &str)> = out
        .lines()
        .filter_map(|l| l.split_once('\t'))
        .map(|(head, name)| (head.trim() == "*", name.trim()))
        .collect();
    let mut branches: Vec<RepoBranch> = refs
        .iter()
        .filter_map(|(current, r)| Some((current, r.strip_prefix("refs/heads/")?)))
        .map(|(current, name)| RepoBranch { name: name.into(), current: *current, remote: false })
        .collect();
    for (_, r) in &refs {
        let Some(name) = r.strip_prefix("refs/remotes/").and_then(|x| x.split_once('/')).map(|x| x.1) else {
            continue;
        };
        if name != "HEAD" && !branches.iter().any(|b| b.name == name) {
            branches.push(RepoBranch { name: name.into(), current: false, remote: true });
        }
    }
    branches
}

#[tauri::command]
pub(crate) async fn repo_branches(cwd: String, machine: Option<String>) -> Result<Vec<RepoBranch>, String> {
    blocking(move || {
        let script = r#"
cd -- "$1" || exit 1
git for-each-ref --sort=-committerdate --format='%(HEAD)%09%(refname)' refs/heads refs/remotes
"#;
        Ok(parse_branch_refs(&run_shell_at(&cwd, machine.as_deref(), script, &[])?))
    }).await
}

/// Changes the branch with `git switch`, which refuses when it would overwrite uncommitted work or an ignored file.
#[tauri::command]
pub(crate) async fn repo_switch(
    cwd: String,
    branch: String,
    create: bool,
    machine: Option<String>,
) -> Result<(), String> {
    validate_rev(&branch)?;
    blocking(move || {
        let script = r#"
cd -- "$1" || exit 1
export GIT_TERMINAL_PROMPT=0
# Commits made on a detached HEAD are on no branch: after a switch only the reflog has them.
[ "$3" = "1" ] || git symbolic-ref -q HEAD >/dev/null || [ -n "$(git for-each-ref --contains HEAD --count=1)" ] || {
  echo "The commits here are on no branch. Create a branch first, or they are lost" >&2; exit 1; }
if [ "$3" = "1" ]; then git switch -c "$2"; else git switch --no-overwrite-ignore "$2"; fi
"#;
        // Stopped halfway, a switch leaves files of both branches.
        run_shell_at_timeout(&cwd, machine.as_deref(), script, &[&branch, if create { "1" } else { "0" }], REMOTE_SLOW_TIMEOUT).map(|_| ())
    }).await
}

#[derive(Serialize)]
pub(crate) struct DiscoveredRepo {
    pub(crate) path: String,
    pub(crate) rel: String,
    pub(crate) name: String,
    pub(crate) branch: String,
    pub(crate) dirty_count: usize,
    pub(crate) is_jj: bool,
}

#[tauri::command]
pub(crate) async fn repo_discover(
    cwd: String,
    machine: Option<String>,
) -> Result<Vec<DiscoveredRepo>, String> {
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
base=$(pwd)
echo "BASE:$base"
# In a subfolder of a git repository, "." stands for the repository root: git prints paths from there.
if ! { command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1; } && [ -n "$(git rev-parse --show-prefix 2>/dev/null)" ]; then
  echo "TOP:$(git rev-parse --show-toplevel)"
fi
{
  if (command -v jj >/dev/null 2>&1 && jj root >/dev/null 2>&1) || git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "."
  fi
  find . -mindepth 2 -maxdepth 5 \
    \( -name node_modules -o -name target -o -name .venv -o -name __pycache__ -o -name dist -o -name build \) -prune \
    -o \( -name .git -o -name .jj \) -print -prune 2>/dev/null | while IFS= read -r m; do
      d="${m%/*}"
      d="${d#./}"
      [ -n "$d" ] && echo "$d"
    done | LC_ALL=C sort
} | awk '!seen[$0]++' | head -n 32 | while IFS= read -r rel; do
  if [ "$rel" = "." ]; then
    d="$base"
  else
    d="$base/$rel"
  fi
  if command -v jj >/dev/null 2>&1 && [ -d "$d/.jj" ]; then
    bm=$( (cd -- "$d" && jj --no-pager --color=never log -r 'closest_bookmark(@) | @-' --no-graph -T 'bookmarks.join(" ")' 2>/dev/null | head -n 1 | tr -s ' ') )
    [ -n "$bm" ] || bm="@"
    cnt=$( (cd -- "$d" && jj --no-pager --color=never diff --summary 2>/dev/null | wc -l) )
    printf 'REPO:%s\tjj\t%s\t%s\n' "$rel" "$bm" "$(echo "$cnt" | tr -d ' ')"
  else
    bm=$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
    [ -n "$bm" ] || bm=$(git -C "$d" rev-parse --short HEAD 2>/dev/null || echo "")
    cnt=$(git -C "$d" -c core.fsmonitor=false -c core.quotePath=false status --porcelain=v1 2>/dev/null | grep -vc '^??')
    printf 'REPO:%s\tgit\t%s\t%s\n' "$rel" "$bm" "$cnt"
  fi
done
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[]).unwrap_or_default();
        let mut base = cwd.trim_end_matches('/').to_string();
        if base.is_empty() && cwd.starts_with('/') {
            base = "/".into();
        }
        let mut repos = Vec::new();
        let mut top: Option<String> = None;
        for line in out.lines() {
            if let Some(t) = line.strip_prefix("TOP:") {
                top = Some(t.trim().to_string()).filter(|t| !t.is_empty());
            } else if let Some(b) = line.strip_prefix("BASE:") {
                let t = b.trim().trim_end_matches('/');
                base = if t.is_empty() && b.trim().starts_with('/') {
                    "/".into()
                } else {
                    t.to_string()
                };
            } else if let Some(rest) = line.strip_prefix("REPO:") {
                let parts: Vec<&str> = rest.splitn(4, '\t').collect();
                if parts.len() == 4 {
                    let rel = parts[0].trim().to_string();
                    let is_jj = parts[1].trim() == "jj";
                    let branch = parts[2].trim().to_string();
                    let dirty_count = parts[3].trim().parse::<usize>().unwrap_or(0);
                    let full_path = if rel == "." {
                        top.clone().unwrap_or_else(|| base.clone())
                    } else if base == "/" {
                        format!("/{rel}")
                    } else {
                        format!("{base}/{rel}")
                    };
                    let name = if rel == "." {
                        std::path::Path::new(&full_path)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&base)
                            .to_string()
                    } else {
                        rel.clone()
                    };
                    repos.push(DiscoveredRepo {
                        path: full_path,
                        rel,
                        name,
                        branch,
                        dirty_count,
                        is_jj,
                    });
                }
            }
        }
        Ok(repos)
    }).await
}

#[derive(Clone, Serialize, Debug)]
pub(crate) struct GitWorktree {
    pub(crate) path: String,
    pub(crate) branch: Option<String>,
    pub(crate) is_main: bool,
    pub(crate) is_bare: bool,
    pub(crate) repo_name: String,
    pub(crate) main_path: String,
}

pub(crate) fn derive_repo_name_from_common(common: &str) -> (String, String) {
    let clean = common.trim().trim_end_matches('/');
    let main_path = if let Some(s) = clean.strip_suffix("/.git") {
        s.to_string()
    } else if let Some(s) = clean.strip_suffix("/.bare") {
        s.to_string()
    } else {
        clean.to_string()
    };
    let last = main_path.rsplit('/').next().unwrap_or("repo");
    let repo_name = last.strip_suffix(".git").unwrap_or(last).to_string();
    (main_path, repo_name)
}

#[tauri::command]
pub(crate) async fn repo_worktrees(
    cwd: String,
    machine: Option<String>,
) -> Result<Vec<GitWorktree>, String> {
    blocking(move || {
        let script = r#"
cd -- "$1" || exit 1
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 1
printf 'COMMON\t%s\n' "$common"
git worktree list --porcelain || exit 1
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[])?;
        let mut main_path = String::new();
        let mut repo_name = String::from("repo");
        let mut list = Vec::new();

        let mut cur_path: Option<String> = None;
        let mut cur_branch: Option<String> = None;
        let mut cur_bare = false;
        let mut cur_prunable = false;

        let flush = |cur_path: &mut Option<String>,
                     cur_branch: &mut Option<String>,
                     cur_bare: &mut bool,
                     cur_prunable: &mut bool,
                     list: &mut Vec<GitWorktree>,
                     main_path: &str,
                     repo_name: &str| {
            if let Some(p) = cur_path.take() {
                if !*cur_prunable {
                    let is_main = list.is_empty() || (!main_path.is_empty() && p == main_path);
                    list.push(GitWorktree {
                        path: p,
                        branch: cur_branch.take(),
                        is_main,
                        is_bare: *cur_bare,
                        repo_name: repo_name.to_string(),
                        main_path: main_path.to_string(),
                    });
                }
            }
            *cur_branch = None;
            *cur_bare = false;
            *cur_prunable = false;
        };

        for line in out.lines() {
            if let Some(common) = line.strip_prefix("COMMON\t") {
                let (mp, rn) = derive_repo_name_from_common(common);
                main_path = mp;
                repo_name = rn;
            } else if line.trim().is_empty() {
                flush(
                    &mut cur_path,
                    &mut cur_branch,
                    &mut cur_bare,
                    &mut cur_prunable,
                    &mut list,
                    &main_path,
                    &repo_name,
                );
            } else if let Some(p) = line.strip_prefix("worktree ") {
                cur_path = Some(p.trim().to_string());
            } else if let Some(b) = line.strip_prefix("branch ") {
                let clean = b.trim().strip_prefix("refs/heads/").unwrap_or(b.trim());
                cur_branch = Some(clean.to_string());
            } else if line == "bare" {
                cur_bare = true;
            } else if line.starts_with("prunable") {
                cur_prunable = true;
            }
        }
        flush(
            &mut cur_path,
            &mut cur_branch,
            &mut cur_bare,
            &mut cur_prunable,
            &mut list,
            &main_path,
            &repo_name,
        );
        Ok(list)
    }).await
}

pub(crate) fn slugify_branch(branch: &str) -> String {
    let mut out = String::with_capacity(branch.len());
    for c in branch.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            out.push(c);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "worktree".to_string()
    } else {
        trimmed
    }
}

#[tauri::command]
pub(crate) async fn repo_worktree_add(
    cwd: String,
    branch: String,
    path: Option<String>,
    create_branch: bool,
    machine: Option<String>,
) -> Result<String, String> {
    validate_rev(&branch)?;
    if let Some(ref p) = path {
        if !p.trim().is_empty() {
            validate_non_flag(p, "worktree path")?;
        }
    }
    blocking(move || {
        let slug = slugify_branch(&branch);
        let custom_path = path.unwrap_or_default().trim().to_string();
        let create_flag = if create_branch { "1" } else { "0" };
        let script = r#"
cd -- "$1" || exit 1
branch="$2"
slug="$3"
custom_path="$4"
create_b="$5"
common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 1
main_dir="$common"
case "$main_dir" in */.git) main_dir="${main_dir%/.git}" ;; */.bare) main_dir="${main_dir%/.bare}" ;; esac
repo=$(basename -- "$main_dir" .git)
if [ -n "$custom_path" ]; then
  case "$custom_path" in
    '~') wt="$HOME" ;;
    '~/'*) wt="$HOME/${custom_path#"~/"}" ;;
    /*) wt="$custom_path" ;;
    *) wt="$main_dir/$custom_path" ;;
  esac
else
  wt="$HOME/.sash/worktrees/$repo/$slug"
fi
mkdir -p -- "$(dirname -- "$wt")" || exit 1
if [ "$create_b" = "1" ]; then
  git -C "$1" worktree add -b "$branch" -- "$wt" >&2 || exit 1
else
  git -C "$1" worktree add -- "$wt" "$branch" >&2 || exit 1
fi
(cd -- "$wt" && pwd -P)
"#;
        let out = run_shell_at(
            &cwd,
            machine.as_deref(),
            script,
            &[&branch, &slug, &custom_path, create_flag],
        )?;
        Ok(out.trim().to_string())
    }).await
}

#[tauri::command]
pub(crate) async fn repo_worktree_remove(
    cwd: String,
    worktree_path: String,
    force: bool,
    delete_forever: Option<bool>,
    machine: Option<String>,
) -> Result<String, String> {
    let trimmed = worktree_path.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() || trimmed == "/" || trimmed == "~" {
        return Err("invalid worktree path".into());
    }
    validate_non_flag(&trimmed, "worktree path")?;
    blocking(move || {
        let on = machine.as_deref();
        let common = git(&cwd, &["rev-parse", "--path-format=absolute", "--git-common-dir"], on)?.trim().to_string();
        // Without links, as Git lists it. A folder that is gone has only its name.
        let there = git(&trimmed, &["rev-parse", "--show-toplevel", "--absolute-git-dir", "--show-prefix"], on);
        if let Err(e) = &there {
            run_at(&["test", "!", "-e", &from_home(&trimmed)], None, on).map_err(|_| e.clone())?;
        }
        let mut lines = there.as_deref().unwrap_or(&trimmed).lines();
        let (wt, own, prefix) = (lines.next().unwrap_or(""), lines.next().unwrap_or(""), lines.next().unwrap_or(""));
        if !prefix.is_empty() {
            return Err(format!("{trimmed} is only a folder inside {wt}"));
        }
        // Their commits may exist only in the part that Git would forget.
        if there.is_ok() && run_at(&["test", "-d", &format!("{own}/modules")], None, on).is_ok() {
            return Err("This worktree has submodules. Remove it with `git worktree remove`".into());
        }
        let list = git(&common, &["worktree", "list", "--porcelain"], on)?;
        let mut trees = list.split("\n\n").map(|t| t.lines().collect::<Vec<_>>());
        let is_wt = |t: &Vec<&str>| t.first().and_then(|l| l.strip_prefix("worktree ")) == Some(wt);
        if trees.next().is_some_and(|main| is_wt(&main)) {
            return Err("Cannot remove main repository checkout".into());
        }
        let tree = trees.find(is_wt).ok_or_else(|| format!("{wt} is not a worktree of this repository"))?;
        if tree.iter().any(|l| l.starts_with("locked")) {
            return Err("This worktree is locked. `git worktree unlock` opens it".into());
        }
        if !force {
            let mut lost = String::new();
            if there.is_ok() {
                let status = git(wt, &["-c", "core.fsmonitor=false", "-c", "status.showUntrackedFiles=normal", "status", "--porcelain", "--ignored"], on)?;
                let (ignored, dirty): (Vec<&str>, Vec<&str>) = status.lines().partition(|l| l.starts_with("!!"));
                if !dirty.is_empty() {
                    lost += &format!("\n{} uncommitted", dirty.len());
                }
                if !ignored.is_empty() {
                    lost += &format!("\n{} ignored (such as results or .env)", ignored.len());
                }
            }
            let head = tree.iter().find_map(|l| l.strip_prefix("HEAD ")).unwrap_or("");
            if tree.contains(&"detached") && git(&common, &["for-each-ref", "--count=1", "--contains", head, "refs/heads", "refs/remotes", "refs/tags"], on)?.is_empty() {
                lost += "\ncommits that are on no branch";
            }
            if !lost.is_empty() {
                return Err(format!("Would be lost:{lost}"));
            }
        }
        // Always to the trash: `git status` does not show every edit, such as in a skip-worktree file.
        if there.is_ok() {
            rm(&[wt.to_string()], delete_forever.unwrap_or(false), on)?;
        }
        // The folder is gone; now Git forgets it.
        git(&common, &["worktree", "remove", "--force", "--", wt], on)?;
        Ok("removed".into())
    }).await
}
