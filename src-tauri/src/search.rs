//! File name search and text search in a Space.

use super::*;

#[derive(Serialize)]
pub(crate) struct SearchHit {
    pub(crate) path: String,
    pub(crate) line: u32,
    pub(crate) text: String,
}

#[tauri::command]
pub(crate) async fn find_files(
    cwd: String,
    machine: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let lim = limit.unwrap_or(3500).clamp(1, 10000).to_string();
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
{
  if command -v rg >/dev/null 2>&1; then
    # 1. Tracked / non-ignored project files
    rg --files --hidden \
      --glob '!.git' --glob '!.jj' --glob '!node_modules' --glob '!target' \
      --glob '!.venv' --glob '!venv' --glob '!__pycache__' --glob '!CMakeFiles' --glob '!.cache' \
      2>/dev/null | head -n "$2"
    # 2. Gitignored PDFs (e.g. compiled papers, slides, figures in build/out/docs)
    rg --files --no-ignore --hidden \
      --glob '*.pdf' --glob '*.PDF' \
      --glob '!.git' --glob '!.jj' --glob '!node_modules' --glob '!target' \
      --glob '!.venv' --glob '!venv' --glob '!__pycache__' --glob '!CMakeFiles' --glob '!.cache' \
      2>/dev/null | head -n 400
    # 3. Useful gitignored config / doc / figure files (capped so huge run/log dirs never flood)
    rg --files --no-ignore --hidden \
      --glob '.env*' --glob '*.tex' --glob '*.bib' --glob '*.md' \
      --glob '*.png' --glob '*.jpg' --glob '*.jpeg' --glob '*.svg' \
      --glob '*.csv' --glob '*.json' --glob '*.yaml' --glob '*.yml' --glob '*.toml' \
      --glob '!.git' --glob '!.jj' --glob '!node_modules' --glob '!target' \
      --glob '!.venv' --glob '!venv' --glob '!__pycache__' --glob '!CMakeFiles' --glob '!.cache' \
      --glob '!dist' --glob '!.next' --glob '!build' --glob '!out' \
      2>/dev/null | head -n 300
  elif command -v fd >/dev/null 2>&1; then
    fd --type f --hidden \
      --exclude .git --exclude .jj --exclude node_modules --exclude target \
      --exclude .venv --exclude venv --exclude __pycache__ --exclude CMakeFiles --exclude .cache \
      2>/dev/null | head -n "$2"
    fd --type f --hidden --no-ignore -e pdf \
      --exclude .git --exclude .jj --exclude node_modules --exclude target \
      --exclude .venv --exclude venv --exclude __pycache__ --exclude CMakeFiles --exclude .cache \
      2>/dev/null | head -n 400
  else
    find . -maxdepth 6 \
      \( -name .git -o -name .jj -o -name node_modules -o -name target -o -name .venv -o -name venv -o -name __pycache__ -o -name CMakeFiles -o -name .cache \) -prune \
      -o -type f \( ! -name '*.o' ! -name '*.a' ! -name '*.so' ! -name '*.pyc' ! -name '*.aux' ! -name '*.fls' ! -name '*.fdb_latexmk' ! -name '*.synctex.gz' \) -print \
      2>/dev/null | sed 's|^\./||' | head -n "$2"
  fi
} | awk 'NF && !seen[$0]++'
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[&lim]).unwrap_or_default();
        Ok(out
            .lines()
            .map(|l| l.trim().trim_start_matches("./").to_string())
            .filter(|l| !l.is_empty())
            .collect())
    }).await
}

#[tauri::command]
pub(crate) async fn search_files(
    cwd: String,
    query: String,
    machine: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    // Live full-tree filename search on the host. Complements the capped `find_files` index,
    // which can miss files in large repos (e.g. a vendored Linux tree fills the cap first).
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(|t| t.to_lowercase())
        .filter(|t| !t.is_empty())
        .take(6)
        .collect();
    if tokens.is_empty() {
        return Ok(vec![]);
    }
    let lim = limit.unwrap_or(200).clamp(1, 1000).to_string();
    blocking(move || {
        let script = r#"
cd -- "$1" 2>/dev/null || exit 0
lim="$2"
shift 2
export PATH="$HOME/.local/bin:$PATH"
Q="$*"
export Q
list() {
  if command -v rg >/dev/null 2>&1; then
    rg --files --hidden \
      --glob '!.git' --glob '!.jj' --glob '!node_modules' --glob '!target' \
      --glob '!.venv' --glob '!venv' --glob '!__pycache__' --glob '!CMakeFiles' --glob '!.cache' \
      2>/dev/null
  elif command -v fd >/dev/null 2>&1; then
    fd --type f --hidden \
      --exclude .git --exclude .jj --exclude node_modules --exclude target \
      --exclude .venv --exclude venv --exclude __pycache__ --exclude CMakeFiles --exclude .cache \
      2>/dev/null
  else
    find . \( -name .git -o -name .jj -o -name node_modules -o -name target -o -name .venv \
      -o -name venv -o -name __pycache__ -o -name CMakeFiles -o -name .cache \) -prune \
      -o -type f -print 2>/dev/null | sed 's|^\./||'
  fi
}
list | awk -v lim="$lim" 'BEGIN { n = split(tolower(ENVIRON["Q"]), t, " ") }
  { l = tolower($0); for (i = 1; i <= n; i++) if (index(l, t[i]) == 0) next; print; if (++c >= lim) exit }'
"#;
        let mut args: Vec<&str> = vec![lim.as_str()];
        args.extend(tokens.iter().map(String::as_str));
        let out = run_shell_at(&cwd, machine.as_deref(), script, &args).unwrap_or_default();
        Ok(out
            .lines()
            .map(|l| l.trim().trim_start_matches("./").to_string())
            .filter(|l| !l.is_empty())
            .collect())
    }).await
}

#[tauri::command]
pub(crate) async fn frequent_dirs(machine: Option<String>) -> Result<Vec<String>, String> {
    blocking(move || {
        let script = r#"
export PATH="$HOME/.local/bin:$PATH"
{
  if command -v zoxide >/dev/null 2>&1; then
    zoxide query -l 2>/dev/null | head -n 15
  fi
  if [ -f "$HOME/.z" ]; then
    sort -t'|' -k2 -nr "$HOME/.z" 2>/dev/null | cut -d'|' -f1 | head -n 12
  fi
  for base in "$HOME/src" "$HOME/research" "$HOME/projects" "$HOME/work" "$HOME/code"; do
    [ -d "$base" ] || continue
    find "$base" -mindepth 2 -maxdepth 3 \( -name .git -o -name .jj \) -prune -printf '%T@\t%h\n' 2>/dev/null
  done | sort -rn | cut -f2 | head -n 15
} | awk 'NF && !seen[$0]++' | head -n 20
"#;
        let out = run_shell_at("~", machine.as_deref(), script, &[]).unwrap_or_default();
        Ok(out
            .lines()
            .map(|l| l.trim().trim_end_matches('/').to_string())
            .filter(|l| !l.is_empty() && l.starts_with('/'))
            .collect())
    }).await
}

#[tauri::command]
pub(crate) async fn search_text(
    cwd: String,
    query: String,
    machine: Option<String>,
) -> Result<Vec<SearchHit>, String> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }
    blocking(move || {
        let script = r#"
cd "$1" 2>/dev/null || exit 0
export PATH="$HOME/.local/bin:$PATH"
if command -v rg >/dev/null 2>&1; then
  rg --no-heading --line-number --color=never --smart-case -F --max-count 10 --max-filesize 1M -- "$2" . 2>/dev/null | head -n 120
else
  grep -rnF --exclude-dir=.git --exclude-dir=.jj --exclude-dir=node_modules -- "$2" . 2>/dev/null | head -n 120
fi
"#;
        let out = run_shell_at(&cwd, machine.as_deref(), script, &[&query]).unwrap_or_default();
        let mut hits = Vec::new();
        for line in out.lines() {
            let mut parts = line.splitn(3, ':');
            if let (Some(p), Some(l), Some(t)) = (parts.next(), parts.next(), parts.next()) {
                if let Ok(num) = l.parse::<u32>() {
                    hits.push(SearchHit {
                        path: p.trim_start_matches("./").to_string(),
                        line: num,
                        text: t.trim().chars().take(120).collect(),
                    });
                }
            }
        }
        Ok(hits)
    }).await
}

#[derive(Serialize)]
pub(crate) struct LatexIndex {
    pub(crate) bib: String,
    /// Label and the file it is in.
    pub(crate) labels: Vec<(String, String)>,
}

/// What `\cite` and `\ref` can name in the paper that the folder `dir` belongs to, in one command.
#[tauri::command]
pub(crate) async fn latex_index(dir: String, machine: Option<String>) -> Result<LatexIndex, String> {
    blocking(move || {
        // The paper: the git repository, else the highest folder above that still has LaTeX files.
        let script = r#"
cd -- "$1" || exit 1
root=$(git -c core.fsmonitor=false rev-parse --show-toplevel 2>/dev/null)
if [ -n "$root" ]; then cd -- "$root" || exit 1
else
  while [ "$PWD" != / ] && [ -n "$(find .. -maxdepth 1 \( -name '*.tex' -o -name '*.bib' \) 2>/dev/null | head -n 1)" ]; do cd ..; done
fi
list() {
  find . -maxdepth 8 \( -name .git -o -name .jj -o -name node_modules -o -name target -o -name .venv -o -name venv \) -prune \
    -o -type f -name "$1" -size -4096k -print0 2>/dev/null | sort -z
}
list '*.tex' | xargs -0 grep -Ho '\\label{[^{}]*}' /dev/null 2>/dev/null | head -n 5000
printf '\036\n'
list '*.bib' | xargs -0 awk 1 /dev/null 2>/dev/null | head -c 8000000
"#;
        let out = run_shell_at(&dir, machine.as_deref(), script, &[])?;
        let (labels, bib) = out.split_once("\u{1e}\n").unwrap_or((&out, ""));
        let labels = labels
            .lines()
            .filter_map(|l| {
                let (file, label) = l.split_once(":\\label{")?;
                Some((label.trim_end_matches('}').to_string(), file.trim_start_matches("./").to_string()))
            })
            .collect();
        Ok(LatexIndex { bib: bib.to_string(), labels })
    }).await
}
