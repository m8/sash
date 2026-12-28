import { endRecent, stepRecent } from "./recent_tabs";
import { agentShortName, api, isAgentTerminal, machineOf, type HcTerminal, type SearchHit } from "../api";
import { extensions } from "../extensions/sdk";
import { settings } from "../settings";
import { collectLeaves, store, type GridLayoutPreset, type SpaceModel } from "../store";
import { THEMES } from "../theme";
import { escapeHtml } from "./html";
import { fileTypeIcon, uiIcon, type UiIconName } from "./icons";
import type { SettingsTab } from "./settings_modal";
import { h } from "./dom";
import { keepFocus } from "./focus";
import { showToast } from "./dialogs";
import { errorText } from "./error_text";
import { logger } from "../log";
import { keyLabel } from "./keymap";
import { viewName } from "./view_label";

export interface QuickOpenActions {
  homeDir: string;
  onOpenFile: (
    path: string,
    machine: string | null,
    opts?: { split?: boolean; preview?: boolean; line?: number },
  ) => void;
  onOpenAgent: (term: HcTerminal) => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenShortcutsHelp: () => void;
  onNewSpace: () => void;
  onEditSpace: (space: SpaceModel) => void;
  onOpenWorktrees?: (space: SpaceModel) => void;
  onNewView: () => void;
  onNewPane: () => void;
  onCloseView: () => void;
  onClosePane: () => void;
  onUndoClose: () => void;
  onNewTab: () => void;
  onSplitPane: (dir: "row" | "col") => void;
  onLaunchAgent: (cmd: string, label: string) => void;
  onRefreshHc: () => void;
  onSyncHerdr: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  detail?: string;
  shortcut?: string;
  badge?: string;
  badgeTone?: "accent" | "git" | "muted";
  iconHtml: string;
  searchKey: string;
  run: (opts: { split: boolean }) => void;
  /** A folder: Enter puts this path into the input instead of closing. */
  into?: string;
  /** The list does not tell a link to a folder from a file. This path is tried as a folder first. */
  maybeFolder?: { path: string; into: string };
}

export interface FileHistoryEntry {
  path: string;
  machine: string | null;
  count: number;
  lastUsed: number;
}

const FILE_HISTORY_KEY = "sash.fileHistory.v1";
const MAX_FILE_HISTORY = 100;

let activeClose: (() => void) | null = null;
let activeInput: HTMLInputElement | null = null;

// Short per-Space file list cache so Ctrl+P opens instantaneously (SWR refresh > 3s)
const fileListCache = new Map<string, { files: string[]; ts: number }>();

function loadFileHistory(): FileHistoryEntry[] {
  try {
    const raw = localStorage.getItem(FILE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is FileHistoryEntry =>
        Boolean(e && typeof e.path === "string" && typeof e.count === "number" && typeof e.lastUsed === "number"),
    );
  } catch {
    return [];
  }
}

function saveFileHistory(entries: FileHistoryEntry[]) {
  try {
    localStorage.setItem(FILE_HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_FILE_HISTORY)));
  } catch {
    // ignore quota errors
  }
}

function fileFrecency(entry: FileHistoryEntry, now = Date.now()): number {
  const ageHours = Math.max(0, (now - entry.lastUsed) / 3_600_000);
  return entry.count * Math.pow(0.5, ageHours / 72);
}

export function recordRecentFile(path: string, machine: string | null) {
  const entries = loadFileHistory();
  const now = Date.now();
  const idx = entries.findIndex((r) => r.machine === machine && r.path === path);
  if (idx >= 0) {
    entries[idx] = { ...entries[idx], count: entries[idx].count + 1, lastUsed: now };
  } else {
    entries.unshift({ path, machine, count: 1, lastUsed: now });
  }
  entries.sort((a, b) => fileFrecency(b, now) - fileFrecency(a, now));
  saveFileHistory(entries);
}

const COMMAND_HISTORY_KEY = "sash.commandHistory.v1";

/** Command id → when it was last chosen here. */
function loadCommandHistory(): Record<string, number> {
  try {
    const saved = JSON.parse(localStorage.getItem(COMMAND_HISTORY_KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function recordCommand(id: string) {
  const newest = Object.entries({ ...loadCommandHistory(), [id]: Date.now() }).sort((a, b) => b[1] - a[1]);
  try {
    localStorage.setItem(COMMAND_HISTORY_KEY, JSON.stringify(Object.fromEntries(newest.slice(0, 30))));
  } catch {
    // ignore quota errors
  }
}

const RECENT_SHOWN = 10;

// Intent keywords -> preferred file extensions (helps "paper pdf", "attn cuda", "fig", "cfg" etc.)
const TYPE_INTENTS: Record<string, { exts: string[]; exact?: boolean }> = {
  pdf: { exts: [".pdf"], exact: true },
  ".pdf": { exts: [".pdf"], exact: true },
  tex: { exts: [".tex", ".bib", ".cls", ".sty"], exact: true },
  latex: { exts: [".tex", ".bib", ".cls", ".sty", ".pdf"] },
  ".tex": { exts: [".tex"], exact: true },
  bib: { exts: [".bib"], exact: true },
  cuda: { exts: [".cu", ".cuh", ".ptx"] },
  cu: { exts: [".cu", ".cuh"], exact: true },
  ".cu": { exts: [".cu", ".cuh"], exact: true },
  md: { exts: [".md", ".mdx"], exact: true },
  markdown: { exts: [".md", ".mdx"] },
  doc: { exts: [".md", ".pdf", ".tex", ".txt", ".rst"] },
  docs: { exts: [".md", ".pdf", ".tex", ".txt", ".rst"] },
  paper: { exts: [".pdf", ".tex"] },
  slides: { exts: [".pdf", ".tex", ".md"] },
  img: { exts: [".png", ".jpg", ".jpeg", ".svg", ".webp"] },
  image: { exts: [".png", ".jpg", ".jpeg", ".svg", ".webp"] },
  fig: { exts: [".pdf", ".png", ".svg", ".jpg", ".jpeg"] },
  figure: { exts: [".pdf", ".png", ".svg", ".jpg", ".jpeg"] },
  png: { exts: [".png"], exact: true },
  svg: { exts: [".svg"], exact: true },
  cfg: { exts: [".toml", ".json", ".yaml", ".yml", ".ini", ".env"] },
  config: { exts: [".toml", ".json", ".yaml", ".yml", ".ini", ".env"] },
  env: { exts: [".env"] },
  py: { exts: [".py"], exact: true },
  python: { exts: [".py"] },
  rs: { exts: [".rs"], exact: true },
  rust: { exts: [".rs"] },
  ts: { exts: [".ts", ".tsx"], exact: true },
  js: { exts: [".js", ".jsx", ".mjs"], exact: true },
  cpp: { exts: [".cpp", ".cc", ".cxx", ".hpp", ".h"] },
  "c++": { exts: [".cpp", ".cc", ".cxx", ".hpp", ".h"] },
  sh: { exts: [".sh", ".bash", ".zsh"], exact: true },
  shell: { exts: [".sh", ".bash", ".zsh"] },
  csv: { exts: [".csv", ".tsv"], exact: true },
  data: { exts: [".csv", ".tsv", ".json", ".parquet"] },
  json: { exts: [".json"], exact: true },
  yaml: { exts: [".yaml", ".yml"], exact: true },
  yml: { exts: [".yml", ".yaml"], exact: true },
  toml: { exts: [".toml"], exact: true },
};

function isWordBoundary(str: string, i: number): boolean {
  if (i <= 0) return true;
  const prev = str[i - 1];
  const cur = str[i];
  if ("/\\-_ .:".includes(prev)) return true;
  // CamelCase boundary (e.g. quickOpen -> O)
  return prev >= "a" && prev <= "z" && cur >= "A" && cur <= "Z";
}

function scoreSingleToken(tok: string, target: string): number {
  const t = target.toLowerCase();
  const sub = t.indexOf(tok);
  if (sub >= 0) {
    const boundary = isWordBoundary(target, sub) ? 38 : 0;
    const prefix = sub === 0 ? 35 : 0;
    const exact = tok.length === t.length ? 70 : 0;
    return 100 + exact + prefix + boundary - Math.min(35, sub * 1.2) - Math.min(25, t.length * 0.25);
  }
  const idx = wordPrefixMatch(tok, target);
  if (idx) {
    let score = 0;
    let run = 0;
    let runs = 0;
    for (let k = 0; k < idx.length; k++) {
      if (k > 0 && idx[k] === idx[k - 1] + 1) run++;
      else {
        run = 1;
        runs++;
      }
      score += 8 + run * 6 + (run === 1 ? 18 : 0);
    }
    if (runs === tok.length && tok.length >= 2) score += 26; // acronym: "qo" -> quick_open
    // Always below a literal match, and always above a scattered one.
    return Math.max(WEAK_MAX + 1, Math.min(90, score) - Math.min(35, t.length * 0.2));
  }
  return isSubsequence(tok, t) ? Math.max(0, WEAK_MAX - t.length * 0.2) : -1;
}

/**
 * Scores up to this value mean that the letters only occur somewhere in the text, in order
 * ("notes" in "wiNdOw_chrome.TESt.ts"). Such results show only when nothing better matches.
 */
export const WEAK_MAX = 20;

function isSubsequence(tok: string, lower: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < lower.length && qi < tok.length; ti++) if (lower[ti] === tok[qi]) qi++;
  return qi === tok.length;
}

/** Matches `tok` as a chain of word beginnings ("qo", "quop" -> quick_open). Returns the indices. */
export function wordPrefixMatch(tok: string, target: string): number[] | null {
  const t = target.toLowerCase();
  if (!isSubsequence(tok, t)) return null;
  const failed = new Set<number>();
  const from = (qi: number, pos: number): number[] | null => {
    if (qi === tok.length) return [];
    const key = qi * (t.length + 1) + pos;
    if (failed.has(key)) return null;
    for (let p = pos; p < t.length; p++) {
      if (t[p] !== tok[qi] || !isWordBoundary(target, p)) continue;
      let len = 1;
      while (qi + len < tok.length && t[p + len] === tok[qi + len]) len++;
      for (; len > 0; len--) {
        const rest = from(qi + len, p + len);
        if (rest) return [...Array.from({ length: len }, (_, k) => p + k), ...rest];
      }
    }
    failed.add(key);
    return null;
  };
  return from(0, 0);
}

const tokenize = (query: string): string[] => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Mean token score. One weak token makes the whole result weak. */
function combineTokens(scores: number[]): number {
  if (scores.some((x) => x < 0)) return -1;
  const weakest = Math.min(...scores);
  if (weakest <= WEAK_MAX) return weakest;
  return scores.reduce((a, b) => a + b, 0) / scores.length + (scores.length > 1 ? 15 : 0);
}

export function fuzzyScore(query: string, target: string): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 1;
  return combineTokens(tokens.map((tok) => scoreSingleToken(tok, target)));
}

/**
 * Scores a Space or View on the same scale as a file name, so an exact name comes first. `extra`
 * (path, machine, "archived") counts only for literal matches, and less than the name.
 */
export function scoreNamedItem(query: string, name: string, extra: string): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 1;
  const extraLower = extra.toLowerCase();
  const score = combineTokens(
    tokens.map((tok) => {
      const s = scoreSingleToken(tok, name);
      if (s > WEAK_MAX) return s + 55;
      return extraLower.includes(tok) ? scoreSingleToken(tok, extra) * 0.65 : s;
    }),
  );
  return score > WEAK_MAX && query.trim().toLowerCase() === name.toLowerCase() ? score + 90 : score;
}

/** Best first. Weak matches stay only when there is no better one. */
function rankItems(scored: Array<{ item: PaletteItem; score: number }>, limit: number): PaletteItem[] {
  const strong = scored.filter((x) => x.score > WEAK_MAX);
  return (strong.length > 0 ? strong : scored.filter((x) => x.score >= 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}

export interface FileScoreContext {
  frecency?: number;
  isOpen?: boolean;
  gitStatus?: string;
}

const NOISE_FILE_RE = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$|\.min\.(?:js|css)$|\.map$/i;
const BUILD_DIR_RE = /(?:^|\/)(?:build|out|dist|logs|runs|__pycache__|vendor|third_party)\//i;

export function scoreFileCandidate(query: string, rel: string, ctx: FileScoreContext = {}): number {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const { name, dir } = splitPath(rel);
  const nameLower = name.toLowerCase();
  const dotIdx = nameLower.lastIndexOf(".");
  const ext = dotIdx > 0 ? nameLower.slice(dotIdx) : "";
  const stem = dotIdx > 0 ? nameLower.slice(0, dotIdx) : nameLower;
  const isPdf = ext === ".pdf";
  const depth = dir ? dir.split("/").length : 0;

  let score = 0;
  let wantsPdf = false;
  let weakest = Infinity;
  let literal = true;

  if (tokens.length > 0) {
    for (const tok of tokens) {
      const intent = TYPE_INTENTS[tok];
      const matchesIntentExt = Boolean(
        intent && (intent.exts.includes(ext) || (tok === "env" && nameLower.startsWith(".env"))),
      );
      if (tok === "pdf" || tok === ".pdf" || tok === "paper" || tok === "slides") wantsPdf = true;

      let bestTok = -1;
      if (tok.includes("/")) {
        // Explicit path query (e.g. "docs/p" or "src/ui")
        const ps = scoreSingleToken(tok, rel);
        if (ps >= 0) bestTok = ps > WEAK_MAX ? ps + 35 : ps;
      } else {
        // Prefer filename match strongly over directory-only match
        const nameScore = scoreSingleToken(tok, name);
        if (nameScore > WEAK_MAX) {
          let ns = nameScore + 55;
          if (tok === nameLower) ns += 90;
          else if (tok === stem) ns += 65;
          bestTok = Math.max(bestTok, ns);
        } else {
          bestTok = nameScore;
        }
        const pathScore = scoreSingleToken(tok, rel);
        if (pathScore > WEAK_MAX) {
          bestTok = Math.max(bestTok, WEAK_MAX + 1, pathScore * 0.65);
        } else {
          bestTok = Math.max(bestTok, pathScore);
        }
      }

      if (matchesIntentExt) {
        const intentBonus = intent!.exact ? 95 : 65;
        bestTok = bestTok > WEAK_MAX ? bestTok + intentBonus : intentBonus + 45;
      }

      if (bestTok < 0) return -1;
      if (!matchesIntentExt && !rel.toLowerCase().includes(tok)) literal = false;
      weakest = Math.min(weakest, bestTok);
      score += bestTok;
    }
    // How often a file is used says nothing when its name does not really match.
    if (weakest <= WEAK_MAX) return weakest;
    score = score / tokens.length + (tokens.length > 1 ? 18 : 0);
  } else {
    score = 10;
  }

  // Context boosts: currently open, frecency, git-dirty
  let boost = 0;
  if (ctx.isOpen) boost += 45;
  if (ctx.frecency && ctx.frecency > 0) boost += Math.min(75, ctx.frecency * 18);
  if (ctx.gitStatus) boost += 30;
  score += literal ? boost : boost / 2;

  // Shallow paths slightly preferred
  score -= Math.min(24, depth * 3);

  // Deprioritize noisy lockfiles / build dumps — but never penalize compiled PDFs!
  if (NOISE_FILE_RE.test(rel)) score -= 45;
  if (BUILD_DIR_RE.test(rel) && !isPdf) score -= 24;
  if (isPdf && (wantsPdf || tokens.length === 0)) score += 18;

  return tokens.length > 0 ? Math.max(WEAK_MAX + 1, score) : score;
}

// Safely escape and highlight matched query characters inside a display label
function highlightText(text: string, query: string): string {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return escapeHtml(text);
  const lower = text.toLowerCase();
  const marks = new Uint8Array(text.length);

  for (const rawTok of tokens) {
    const tok = rawTok.includes("/") ? rawTok.slice(rawTok.lastIndexOf("/") + 1) : rawTok;
    if (!tok) continue;
    const sub = lower.indexOf(tok);
    if (sub >= 0) {
      for (let i = sub; i < sub + tok.length; i++) marks[i] = 1;
      continue;
    }
    for (const idx of wordPrefixMatch(tok, text) ?? []) marks[idx] = 1;
  }

  let out = "";
  let inMark = false;
  for (let i = 0; i < text.length; i++) {
    const m = marks[i] === 1;
    if (m && !inMark) {
      out += `<mark class="qo-hl">`;
      inMark = true;
    } else if (!m && inMark) {
      out += `</mark>`;
      inMark = false;
    }
    out += escapeHtml(text[i]);
  }
  if (inMark) out += `</mark>`;
  return out;
}

function splitPath(rel: string): { name: string; dir: string } {
  const idx = rel.lastIndexOf("/");
  if (idx < 0) return { name: rel, dir: "" };
  return { name: rel.slice(idx + 1), dir: rel.slice(0, idx) };
}

export function buildCommands(actions: QuickOpenActions): PaletteItem[] {
  const sp = store.activeSpace();
  const cmd = (
    id: string,
    label: string,
    icon: UiIconName,
    run: () => void,
    shortcut?: string,
    detail?: string,
  ): PaletteItem => ({
    id,
    label,
    detail,
    shortcut,
    iconHtml: uiIcon(icon, 14),
    searchKey: `${label} ${detail ?? ""} ${shortcut ?? ""}`,
    run: () => run(),
  });
  const layout = (preset: GridLayoutPreset, label: string, icon: UiIconName, shortcut?: string) =>
    cmd(`layout.${preset}`, `Layout: ${label}`, icon, () => {
      const v = store.activeView();
      if (v) store.applyGridLayout(v.id, preset);
    }, shortcut);

  const list: PaletteItem[] = [
    cmd("settings.open", "Settings: Open Settings", "settings", () => actions.onOpenSettings("behavior"), keyLabel("app.settings")),
    cmd("settings.appearance", "Settings: Appearance", "settings", () => actions.onOpenSettings("appearance")),
    cmd("settings.herdr", "Settings: Machines", "server", () => actions.onOpenSettings("herdr")),
    cmd("settings.extensions", "Settings: Extensions", "puzzle", () => actions.onOpenSettings("extensions")),
    cmd("settings.sash", "Settings: Version and Updates", "settings", () => actions.onOpenSettings("sash")),
    cmd("settings.diagnostics", "Diagnostics: Performance and logs", "timer", () => actions.onOpenSettings("diagnostics")),
    cmd("log.show", "Log: Show errors and warnings", "timer", () =>
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("sash:command", { detail: { id: "quickopen", arg: "?" } })), 0),
    ),
    cmd("terminal.redraw", "Terminal: Redraw (when a pane is blank)", "terminal", () =>
      window.dispatchEvent(new Event("sash:redraw-terminals")),
    ),

    cmd("space.new", "Space: New Space…", "newFolder", actions.onNewSpace, keyLabel("space.new")),
    cmd("space.edit", `Space: Edit "${sp.name}"…`, "settings", () => actions.onEditSpace(sp)),
    ...(actions.onOpenWorktrees
      ? [
          cmd("space.worktrees", `Git: Worktrees for "${sp.name}"…`, "gitBranch", () =>
            actions.onOpenWorktrees?.(sp),
          ),
        ]
      : []),
    cmd("pane.new", "Pane: New Pane", "plus", actions.onNewPane, keyLabel("pane.new")),
    cmd("view.new", "View: New View", "plus", actions.onNewView, keyLabel("view.new")),
    cmd("view.close", "View: Close Active View", "close", actions.onCloseView, keyLabel("view.close")),
    cmd("view.last", "View: Go to Last Place", "sidebarExplorer", () => { stepRecent(1); endRecent(); }, keyLabel("view.last")),

    cmd("term.tab", "Terminal: New Tab in This Pane", "plus", actions.onNewTab),
    cmd("term.split_right", "Terminal: New Split Right", "splitRight", () => actions.onSplitPane("row"), keyLabel("pane.split:right")),
    cmd("term.split_down", "Terminal: New Split Down", "splitDown", () => actions.onSplitPane("col"), keyLabel("pane.split:down")),
    cmd("agent.agy", "Agent: Launch Antigravity", "agent", () => actions.onLaunchAgent("agy", "Antigravity")),
    cmd("agent.claude", "Agent: Launch Claude", "agent", () => actions.onLaunchAgent("claude", "Claude")),
    cmd("agent.codex", "Agent: Launch Codex", "agent", () => actions.onLaunchAgent("codex", "Codex")),

    layout("grid", "Auto Grid", "layoutGrid", keyLabel("pane.layout:grid")),
    layout("cols", "Equal Columns", "layoutCols"),
    layout("rows", "Equal Rows", "layoutRows"),
    layout("main-stack", "Main + Stack", "layoutMainStack", keyLabel("pane.layout:main-stack")),
    layout("scroll", "Scrolling Columns (on/off)", "layoutScroll"),
    layout("equalize", "Equalize Panes", "layoutEqualize", keyLabel("pane.layout:equalize")),
    cmd("pane.zoom", "Pane: Toggle Maximize / Zoom", "winMax", () => store.toggleZoomPane(), keyLabel("pane.zoom")),
    cmd("pane.close", "Pane: Close Active Pane", "close", actions.onClosePane, keyLabel("pane.close")),
    cmd("app.undo_close", "Undo Close: Reopen the last closed pane or View", "refresh", actions.onUndoClose, keyLabel("app.undo_close")),

    cmd("exp.files", "Explorer: Toggle Files", "files", () => store.toggleExplorer("files"), keyLabel("explorer.files")),
    cmd("exp.search", "Explorer: Search in Files", "search", () => store.toggleExplorer("search"), keyLabel("explorer.search")),
    cmd("exp.vcs", "Explorer: Source Control (Git / jj)", "sourceControl", () => store.toggleExplorer("vcs"), keyLabel("explorer.vcs")),
    cmd("sidebar.toggle", "Sidebar: Toggle Spaces Sidebar", "sidebarLeft", () => store.toggleSidebar(), keyLabel("layout.sidebar")),
    cmd("help.shortcuts", "Help: Keyboard Shortcuts", "search", actions.onOpenShortcutsHelp, keyLabel("app.help")),

    cmd("herdr.sync", "Herdr: Sync Spaces Now", "refresh", actions.onSyncHerdr),
    cmd("herdr.refresh", "Herdr: Refresh Terminals & Machines", "refresh", actions.onRefreshHc),
  ];

  for (const theme of Object.values(THEMES)) {
    list.push(
      cmd(
        `theme.${theme.id}`,
        `Theme: ${theme.label}`,
        "settings",
        () => settings.update({ theme: theme.id }),
        settings.value.theme === theme.id ? "active" : undefined,
      ),
    );
  }

  for (const c of extensions.listCommands()) list.push(cmd(c.id, c.label, c.icon, c.run));
  for (const extSc of extensions.listShortcuts()) {
    list.push(
      cmd(
        `ext.${extSc.extId}.${extSc.chord}`,
        `Extension: ${extSc.description}`,
        "puzzle",
        extSc.handler,
        extSc.chord,
      ),
    );
  }

  return list;
}

/** "~", "~/x" and "/x" name a path on the machine of the Space, not a file to search for. */
const isPathQuery = (raw: string) => /^(~$|~\/|\/)/.test(raw);

/** The folder to list and the start of a name in it. One file has one path here, or it would open twice. */
export function splitPathQuery(query: string, home: string): { dir: string; name: string } {
  const full = query === "~" ? `${home}/` : query.replace(/^~(?=\/)/, home);
  const at = full.lastIndexOf("/");
  const parts: string[] = [];
  for (const part of full.slice(0, at).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return { dir: `/${parts.join("/")}`, name: full.slice(at + 1) };
}

/** Names that start with the text come first, hidden ones last. */
export function matchNames(names: string[], text: string): string[] {
  const q = text.toLowerCase();
  const rank = (n: string) => (n.toLowerCase().startsWith(q) ? 0 : 2) + (n.startsWith(".") && !q.startsWith(".") ? 1 : 0);
  return names.filter((n) => n.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b));
}

/** The home folder of each machine; it does not change. */
const homes = new Map<string, string>();

/** "store.ts:120" and "store.ts:120:7" name a line; ":120" alone means the open file. */
export function parseFileQuery(raw: string): { query: string; line?: number } {
  const m = /^(.*?):(\d+)(?::\d+)?:?$/.exec(raw.trim());
  return m ? { query: m[1].trim(), line: Number(m[2]) || undefined } : { query: raw.trim() };
}

const PREFIXES = [">", "@", "#", "!", "?"] as const;
type Prefix = (typeof PREFIXES)[number] | "";
const prefixOf = (raw: string): Prefix => (PREFIXES as readonly string[]).includes(raw[0]) ? (raw[0] as Prefix) : "";

const STATUS_ORDER: Record<string, number> = { blocked: 0, error: 0, working: 1, done: 2 };

/** Every agent, then every other terminal, on all machines: for "!" in Ctrl+P. */
function buildAgentItems(onOpen: (term: HcTerminal) => void): PaletteItem[] {
  const rank = (t: HcTerminal) => (isAgentTerminal(t) ? 0 : 10) + (STATUS_ORDER[t.status ?? ""] ?? 3);
  return [...store.state.terminals]
    .sort((a, b) => rank(a) - rank(b))
    .map((term) => {
      const agent = isAgentTerminal(term);
      const machine = machineOf(term.address);
      const space = store.matchSpaceForTerminal(term);
      const kind = agent ? agentShortName(term.agent) : (term.foreground?.name ?? "shell");
      const state = term.offline ? "offline" : (term.status ?? term.state);
      return {
        id: `term:${term.address}`,
        label: space?.name ?? term.cwd?.split("/").pop() ?? term.address,
        detail: [term.name, kind, machine ?? "this computer", term.title || term.cwd || "", term.address].filter(Boolean).join(" · "),
        badge: state,
        badgeTone: state === "working" || state === "blocked" ? "accent" : "muted",
        iconHtml: uiIcon(agent ? "agent" : "terminal", 14),
        searchKey: `${space?.name ?? ""} ${term.name ?? ""} ${kind} ${machine ?? "local"} ${term.title ?? ""} ${term.cwd ?? ""} ${state} ${term.address}`,
        run: () => onOpen(term),
      } satisfies PaletteItem;
    });
}

/** The log, newest first, for "?" in Ctrl+P. Enter copies a line. */
function buildLogItems(): PaletteItem[] {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [...logger.entries()].reverse().map((e) => {
    const d = new Date(e.ts);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return {
      id: `log:${e.id}`,
      label: e.message,
      detail: `${time} · ${e.scope}`,
      badge: e.level,
      badgeTone: e.level === "error" ? "accent" : "muted",
      iconHtml: uiIcon("timer", 14),
      searchKey: `${e.level} ${e.scope} ${e.message}`,
      run: () => {
        void api.clipboardWrite(`${time} [${e.level}] [${e.scope}] ${e.message}`);
        showToast("Log line copied");
      },
    } satisfies PaletteItem;
  });
}

function buildSpaceAndViewItems(): PaletteItem[] {
  const items: PaletteItem[] = [];
  const spaceById = new Map<string, SpaceModel>();
  for (const sp of store.state.spaces) {
    spaceById.set(sp.id, sp);
    items.push({
      id: `sp:${sp.id}`,
      label: sp.name,
      detail: sp.machine ? `${sp.machine}:${sp.cwd}` : sp.cwd,
      badge: sp.hidden ? "Archived" : (sp.pinned ? "Pinned" : "Space"),
      iconHtml: uiIcon("files", 14),
      searchKey: `${sp.name} ${sp.cwd} ${sp.machine ?? "local"} space${sp.pinned ? " pinned" : ""}${sp.hidden ? " archived hidden" : ""}`,
      run: () => store.selectSpace(sp.id),
    });
  }
  for (const v of store.state.views) {
    const sp = spaceById.get(v.spaceId);
    if (!sp) continue;
    const paneCount = collectLeaves(v.root).length;
    items.push({
      id: `view:${v.id}`,
      label: `${sp.name} / ${viewName(v)}`,
      detail: paneCount > 0 ? `${paneCount} pane${paneCount === 1 ? "" : "s"}` : "empty view",
      badge: "View",
      iconHtml: uiIcon("sidebarExplorer", 14),
      searchKey: `${sp.name} ${viewName(v)} ${v.name} view`,
      run: () => store.selectView(v.id),
    });
  }
  return items;
}

export type QuickOpenPrefix = Prefix;

export function toggleQuickOpen(initialPrefix: Prefix, actions: QuickOpenActions) {
  // If already open, switch prefix if different, otherwise close cleanly
  if (activeClose && activeInput) {
    const curVal = activeInput.value;
    const wantSwitch =
      (initialPrefix === ">" && !curVal.startsWith(">")) ||
      (initialPrefix === "" && curVal.startsWith(">"));
    if (wantSwitch) {
      activeInput.value = initialPrefix;
      activeInput.focus();
      activeInput.dispatchEvent(new Event("input"));
      return;
    }
    activeClose();
    return;
  }

  const sp = store.activeSpace();
  const rootCwd = (sp.cwd && sp.cwd !== "~" ? sp.cwd : sp.machine ? "~" : actions.homeDir)
    .replace(/\/+$/, "") || "/";
  const rootMachine = sp.machine;
  const cacheKey = `${rootMachine ?? "local"}:${rootCwd}`;

  const giveFocusBack = keepFocus();
  const backdrop = h("div", "modal-backdrop quick-open-backdrop");

  const modal = h("div", "modal quick-open-modal");

  const head = h("div", "modal-head quick-open-head");

  const modeIcon = h("span", "quick-open-ic", { innerHTML: uiIcon("search", 14) });

  const input = h("input", "quick-open-input", { type: "text" });
  input.placeholder = "Go to file, or type a path from ~/ or /";
  input.value = initialPrefix;

  head.append(modeIcon, input);

  const list = h("div", "modal-list quick-open-list");

  const foot = h("div", "modal-foot", {
    innerHTML: `<span><b>Enter</b> open · <b>Shift+Enter</b> split · <b>:</b> line · <b>#</b> text · <b>!</b> agents · <b>?</b> log · <b>&gt;</b> commands · <b>@</b> views</span><span>${escapeHtml(rootMachine ? `${rootMachine}:${sp.name}` : sp.name)}</span>`,
  });

  modal.append(head, list, foot);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  let closed = false;
  let selectedIdx = 0;
  let mouseAt: { x: number; y: number } | null = null;
  let visibleItems: PaletteItem[] = [];
  let spaceFiles: string[] = fileListCache.get(cacheKey)?.files ?? [];
  let loadingFiles = spaceFiles.length === 0;
  // Live full-tree search results (covers files beyond the capped index)
  let liveHits: string[] = [];
  let liveQuery = "";
  let liveSearching = false;
  let liveTimer: number | null = null;
  let liveGen = 0;
  let home = rootMachine ? (homes.get(rootMachine) ?? "") : actions.homeDir;
  /** Folder → its names, null when it cannot be read. */
  const folders = new Map<string, string[] | null>();
  let textHits: SearchHit[] = [];
  let textQuery = "";
  let textSearching = false;
  const commandItems = buildCommands(actions);
  const agentItems = buildAgentItems(actions.onOpenAgent);
  const spaceViewItems = buildSpaceAndViewItems();

  // Gather live context for smart ranking: open docs, git-dirty files, persistent file frecency
  const prefixWithSlash = rootCwd === "/" ? "/" : `${rootCwd}/`;
  const toRel = (fullPath: string): string | null => {
    if (!fullPath.startsWith(prefixWithSlash)) return null;
    return fullPath.slice(prefixWithSlash.length);
  };

  const openRelPaths = new Set<string>();
  const activeView = store.activeView();
  if (activeView) {
    for (const p of Object.values(activeView.panes)) {
      if (p.type !== "docs") continue;
      for (const d of p.docs) {
        if (d.machine === rootMachine) {
          const rel = toRel(d.path);
          if (rel) openRelPaths.add(rel);
        }
      }
    }
  }

  const gitDirtyMap = new Map<string, string>();
  const repoSt = store.state.spaceStatus[sp.id];
  if (repoSt?.files) {
    for (const ch of repoSt.files) {
      if (ch.path && !ch.path.endsWith("/")) gitDirtyMap.set(ch.path, ch.status || "M");
    }
  }

  const now = Date.now();
  const historyList = loadFileHistory();
  const frecencyMap = new Map<string, number>();
  const recentRels: string[] = [];
  for (const h of historyList) {
    if (h.machine !== rootMachine) continue;
    const rel = toRel(h.path);
    if (!rel) continue;
    frecencyMap.set(rel, fileFrecency(h, now));
    recentRels.push(rel);
  }

  const close = () => {
    if (closed) return;
    closed = true;
    if (liveTimer) window.clearTimeout(liveTimer);
    liveTimer = null;
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    giveFocusBack();
    if (activeClose === close) {
      activeClose = null;
      activeInput = null;
    }
  };
  activeClose = close;
  activeInput = input;

  const makeFileItem = (rel: string, line?: number): PaletteItem => {
    const { name, dir } = splitPath(rel);
    const full = rootCwd === "/" ? `/${rel}` : `${rootCwd}/${rel}`;
    const isOpen = openRelPaths.has(rel);
    const gitSt = gitDirtyMap.get(rel);

    let badge: string | undefined;
    let badgeTone: PaletteItem["badgeTone"] = "muted";
    if (isOpen) {
      badge = "open";
    } else if (gitSt) {
      badge = gitSt;
      badgeTone = "git";
    }

    return {
      id: `file:${rel}`,
      label: name,
      detail: dir,
      badge: line ? `line ${line}` : badge,
      badgeTone: line ? "muted" : badgeTone,
      iconHtml: fileTypeIcon(name, false, false),
      searchKey: `${name} ${rel}`,
      run: ({ split }) => {
        recordRecentFile(full, rootMachine);
        actions.onOpenFile(full, rootMachine, { split, preview: false, line });
      },
    };
  };

  const usedAt = loadCommandHistory();
  const recentCommands = commandItems.filter((c) => usedAt[c.id]).sort((a, b) => usedAt[b.id] - usedAt[a.id]);

  /** The files and commands used last, the newest first. Without the file in front: it is open already. */
  const recentItems = (): PaletteItem[] => {
    const pane = activeView?.activePaneId ? activeView.panes[activeView.activePaneId] : undefined;
    const front = pane?.type === "docs" ? pane.docs.find((d) => d.id === pane.activeDocId)?.path : undefined;
    const files = historyList
      .filter((e) => e.machine === rootMachine && e.path !== front)
      .map((e) => {
        const rel = toRel(e.path);
        const { name, dir } = splitPath(e.path);
        const outside: PaletteItem = {
          id: `path:${e.path}`,
          label: name,
          detail: dir,
          iconHtml: fileTypeIcon(name, false, false),
          searchKey: e.path,
          run: ({ split }) => actions.onOpenFile(e.path, rootMachine, { split, preview: false }),
        };
        return { at: e.lastUsed, item: rel ? makeFileItem(rel) : outside };
      });
    const commands = recentCommands.map((c) => ({
      at: usedAt[c.id],
      item: { ...c, badge: c.badge ?? "Command", badgeTone: "muted" as const },
    }));
    return [...files, ...commands]
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_SHOWN)
      .map((r) => r.item);
  };

  const computeItems = (): PaletteItem[] => {
    const raw = input.value;
    if (raw.startsWith(">")) {
      modeIcon.innerHTML = uiIcon("terminal", 14);
      const q = raw.slice(1).trim();
      if (!q) return [...recentCommands, ...commandItems.filter((c) => !usedAt[c.id])];
      return rankItems(commandItems.map((item) => ({ item, score: fuzzyScore(q, item.searchKey) })), 60);
    }

    if (raw.startsWith("@")) {
      modeIcon.innerHTML = uiIcon("files", 14);
      const q = raw.slice(1).trim();
      return rankItems(
        spaceViewItems.map((item) => ({ item, score: scoreNamedItem(q, item.label, item.searchKey) })),
        50,
      );
    }

    if (raw.startsWith("!")) {
      modeIcon.innerHTML = uiIcon("agent", 14);
      const q = raw.slice(1).trim();
      if (!q) return agentItems;
      return rankItems(agentItems.map((item) => ({ item, score: scoreNamedItem(q, item.label, item.searchKey) })), 60);
    }

    if (raw.startsWith("?")) {
      modeIcon.innerHTML = uiIcon("timer", 14);
      const q = raw.slice(1).trim().toLowerCase();
      // Without a word: what went wrong. With a word: every line that contains it.
      return buildLogItems()
        .filter((i) => (q ? i.searchKey.toLowerCase().includes(q) : i.badge !== "info" && i.badge !== "debug"))
        .slice(0, 100);
    }

    if (raw.startsWith("#")) {
      modeIcon.innerHTML = uiIcon("search", 14);
      return textHits.slice(0, 80).map((hit) => {
        const full = rootCwd === "/" ? `/${hit.path}` : `${rootCwd}/${hit.path}`;
        return {
          id: `hit:${hit.path}:${hit.line}`,
          label: hit.text.trim().slice(0, 200) || "(empty line)",
          detail: `${hit.path}:${hit.line}`,
          iconHtml: fileTypeIcon(splitPath(hit.path).name, false, false),
          searchKey: hit.text,
          run: ({ split }) => actions.onOpenFile(full, rootMachine, { split, preview: false, line: hit.line }),
        };
      });
    }

    if (isPathQuery(raw)) {
      modeIcon.innerHTML = uiIcon("files", 14);
      const { query, line } = parseFileQuery(raw);
      const { dir, name } = splitPathQuery(query, home);
      const typed = query === "~" ? "~/" : query.slice(0, query.lastIndexOf("/") + 1);
      return matchNames((home && folders.get(dir)) || [], name).slice(0, 200).map((n) => {
        const isDir = n.endsWith("/");
        const label = isDir ? n.slice(0, -1) : n;
        const full = `${dir === "/" ? "" : dir}/${label}`;
        return {
          id: `path:${full}`,
          label,
          badge: isDir ? "folder" : line ? `line ${line}` : undefined,
          badgeTone: "muted",
          iconHtml: isDir ? uiIcon("files", 14) : fileTypeIcon(label, false, false),
          searchKey: label,
          into: isDir ? `${typed}${n}` : undefined,
          // A name with an ending is a file: no extra question to the machine.
          maybeFolder: isDir || /.\.[^.]+$/.test(n) ? undefined : { path: `${full}/`, into: `${typed}${n}/` },
          run: ({ split }) => actions.onOpenFile(full, rootMachine, { split, preview: false, line }),
        };
      });
    }

    modeIcon.innerHTML = uiIcon("search", 14);
    const { query: q, line } = parseFileQuery(raw);
    if (!q && line) {
      // ":120" alone: the file that is open in the active pane.
      const pane = activeView?.activePaneId ? activeView.panes[activeView.activePaneId] : undefined;
      const doc = pane?.type === "docs" ? pane.docs.find((d) => d.id === pane.activeDocId) : undefined;
      if (!doc || doc.kind !== "editor") return [];
      return [
        {
          id: "line",
          label: `Go to line ${line}`,
          detail: doc.path,
          iconHtml: fileTypeIcon(splitPath(doc.path).name, false, false),
          searchKey: "",
          run: () => actions.onOpenFile(doc.path, doc.machine ?? null, { line }),
        },
      ];
    }
    if (!q) {
      // Empty query: used last -> open tabs -> frequent files -> dirty files -> top PDFs & shallow files -> Views
      const out: PaletteItem[] = [];
      const seen = new Set<string>();
      const pushRel = (rel: string) => {
        if (seen.has(rel)) return;
        seen.add(rel);
        out.push(makeFileItem(rel));
      };
      for (const item of recentItems()) {
        out.push(item);
        if (item.id.startsWith("file:")) seen.add(item.id.slice(5));
      }
      for (const rel of openRelPaths) pushRel(rel);
      for (const rel of recentRels.slice(0, 12)) pushRel(rel);
      for (const rel of gitDirtyMap.keys()) {
        if (out.length >= 30) break;
        pushRel(rel);
      }
      for (const sv of spaceViewItems.slice(0, 5)) out.push(sv);
      // Surface top-level PDFs & shallow project files first
      const rankedFallback = spaceFiles
        .filter((rel) => !seen.has(rel))
        .map((rel) => ({
          rel,
          score: scoreFileCandidate("", rel, {
            frecency: frecencyMap.get(rel),
            isOpen: openRelPaths.has(rel),
            gitStatus: gitDirtyMap.get(rel),
          }),
        }))
        .sort((a, b) => b.score - a.score);
      for (const { rel } of rankedFallback) {
        if (out.length >= 45) break;
        pushRel(rel);
      }
      return out;
    }

    const scored: Array<{ item: PaletteItem; score: number }> = [];
    const seenFiles = new Set<string>();
    const considerFile = (rel: string) => {
      if (seenFiles.has(rel)) return;
      seenFiles.add(rel);
      const s = scoreFileCandidate(q, rel, {
        frecency: frecencyMap.get(rel),
        isOpen: openRelPaths.has(rel),
        gitStatus: gitDirtyMap.get(rel),
      });
      if (s >= 0) scored.push({ item: makeFileItem(rel, line), score: s });
    };

    for (const rel of spaceFiles) considerFile(rel);
    if (liveQuery && q.toLowerCase().includes(liveQuery.toLowerCase())) {
      for (const rel of liveHits) considerFile(rel);
    }
    // Also ensure open/recent/dirty files match immediately even while initial findFiles is loading
    for (const rel of openRelPaths) considerFile(rel);
    for (const rel of recentRels) considerFile(rel);
    for (const rel of gitDirtyMap.keys()) considerFile(rel);

    if (!line) {
      for (const sv of spaceViewItems) {
        scored.push({ item: sv, score: scoreNamedItem(q, sv.label, sv.searchKey) });
      }
    }

    // Smart cross-type intent: surface strong Command matches even without ">"
    if (q.length >= 3 && !line) {
      const cmdHits: Array<{ item: PaletteItem; score: number }> = [];
      for (const c of commandItems) {
        const s = fuzzyScore(q, c.label);
        if (s >= 115) {
          cmdHits.push({
            item: { ...c, badge: c.badge ?? "Command", badgeTone: "muted" },
            score: s - 15,
          });
        }
      }
      cmdHits.sort((a, b) => b.score - a.score);
      for (const hit of cmdHits.slice(0, 4)) scored.push(hit);
    }

    return rankItems(scored, 60);
  };

  const goTo = (path: string) => {
    input.value = path;
    input.focus();
    input.dispatchEvent(new Event("input"));
  };

  const choose = async (item: PaletteItem, split: boolean) => {
    if (item.into) return goTo(item.into);
    if (item.maybeFolder) {
      const before = input.value;
      const isFolder = await api.listDir(item.maybeFolder.path, rootMachine).then(() => true, () => false);
      if (closed || input.value !== before) return;
      if (isFolder) return goTo(item.maybeFolder.into);
    }
    close();
    if (commandItems.some((c) => c.id === item.id)) recordCommand(item.id);
    item.run({ split });
  };

  /** Reads the folder of the typed path, once while the palette is open. */
  const readFolder = async () => {
    const gen = ++liveGen;
    const stale = () => closed || gen !== liveGen;
    try {
      if (!home) {
        home = await api.fullFolder("~/", rootMachine);
        homes.set(rootMachine!, home);
      }
    } catch (err) {
      if (!stale()) showToast(`Could not read ${rootMachine}: ${errorText(err)}`, "error");
      return;
    }
    if (stale()) return;
    const { dir } = splitPathQuery(parseFileQuery(input.value).query, home);
    if (!folders.has(dir)) {
      const names = await api.listDir(dir, rootMachine).catch(() => null);
      if (closed) return;
      folders.set(dir, names);
    }
    if (!stale()) renderList();
  };

  const renderList = () => {
    if (closed) return;
    visibleItems = computeItems();
    if (selectedIdx >= visibleItems.length) selectedIdx = Math.max(0, visibleItems.length - 1);
    list.innerHTML = "";

    const rawQuery = input.value;
    const mode = prefixOf(rawQuery);
    const path = isPathQuery(rawQuery) ? splitPathQuery(parseFileQuery(rawQuery).query, home) : null;
    const hlQuery = path ? path.name : mode ? rawQuery.slice(1).trim() : parseFileQuery(rawQuery).query;

    if (visibleItems.length === 0) {
      const empty = h("div", "modal-empty");
      const names = path && home ? folders.get(path.dir) : undefined;
      empty.textContent = path
        ? names === undefined
          ? "Reading the folder…"
          : names === null
            ? "This folder does not exist or cannot be read"
            : names.length === 0
              ? "This folder is empty"
              : "No file here has this name"
        : mode === "#"
          ? hlQuery.length < 2
            ? `Type the text to find in ${sp.name}`
            : textSearching || textQuery !== hlQuery
              ? `Searching text in ${sp.name}…`
              : "No line contains this text"
          : loadingFiles && !mode
            ? `Indexing files in ${sp.name}…`
            : liveSearching
              ? `Searching all files in ${sp.name}…`
              : mode === "?"
                ? "No errors or warnings since Sash started"
                : "No matching results";
      list.appendChild(empty);
      return;
    }

    visibleItems.forEach((item, idx) => {
      const row = h("div", `modal-item quick-open-item${idx === selectedIdx ? " selected" : ""}`);
      const badgeCls = item.badgeTone ? `qo-badge qo-badge-${item.badgeTone}` : "qo-badge";
      row.innerHTML = `
        <span class="qo-ic">${item.iconHtml}</span>
        <span class="qo-main">
          <span class="qo-label">${highlightText(item.label, hlQuery)}</span>
          ${item.detail ? `<span class="qo-detail">${escapeHtml(item.detail)}</span>` : ""}
        </span>
        ${item.badge ? `<span class="${badgeCls}">${escapeHtml(item.badge)}</span>` : ""}
        ${item.shortcut ? `<kbd class="qo-kbd">${escapeHtml(item.shortcut)}</kbd>` : ""}
      `;
      // Not "enter": a list drawn under a resting mouse would take the selection from the best result.
      row.onmousemove = (e) => {
        const moved = mouseAt !== null && (mouseAt.x !== e.clientX || mouseAt.y !== e.clientY);
        mouseAt = { x: e.clientX, y: e.clientY };
        if (!moved || selectedIdx === idx) return;
        const prev = list.children[selectedIdx];
        if (prev) prev.classList.remove("selected");
        selectedIdx = idx;
        row.classList.add("selected");
      };
      row.onclick = (e) => void choose(item, e.shiftKey || e.ctrlKey || e.metaKey);
      list.appendChild(row);
    });

    const activeRow = list.children[selectedIdx] as HTMLElement | undefined;
    activeRow?.scrollIntoView({ block: "nearest" });
  };

  const onKey = (e: KeyboardEvent) => {
    if (closed) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (visibleItems.length > 0) {
        selectedIdx = (selectedIdx + 1) % visibleItems.length;
        renderList();
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (visibleItems.length > 0) {
        selectedIdx = (selectedIdx - 1 + visibleItems.length) % visibleItems.length;
        renderList();
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const chosen = visibleItems[selectedIdx];
      if (chosen) {
        void choose(chosen, e.shiftKey || e.ctrlKey || e.metaKey);
      }
    }
    // Tab completes a path, as in a shell.
    if (e.key === "Tab" && isPathQuery(input.value)) {
      e.preventDefault();
      const chosen = visibleItems[selectedIdx];
      if (chosen) goTo(chosen.into ?? input.value.slice(0, input.value.lastIndexOf("/") + 1) + chosen.label);
    }
  };

  window.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  const scheduleLiveSearch = () => {
    if (liveTimer) window.clearTimeout(liveTimer);
    liveTimer = null;
    const raw = input.value;
    if (raw.startsWith("#")) {
      // Text search: one command per pause in typing (a remote command costs about 80 ms).
      liveSearching = false;
      const text = raw.slice(1).trim();
      if (text.length < 2) {
        liveGen++;
        textHits = [];
        textQuery = "";
        textSearching = false;
        return;
      }
      if (text === textQuery) return;
      textSearching = true;
      liveTimer = window.setTimeout(() => {
        liveTimer = null;
        const gen = ++liveGen;
        api
          .searchText(rootCwd, text, rootMachine)
          .then((hits) => {
            if (closed || gen !== liveGen) return;
            textHits = hits;
            textQuery = text;
          })
          .catch(() => {
            if (closed || gen !== liveGen) return;
            textHits = [];
            textQuery = text;
          })
          .finally(() => {
            if (closed || gen !== liveGen) return;
            textSearching = false;
            renderList();
          });
      }, 150);
      return;
    }
    if (isPathQuery(raw)) {
      liveSearching = false;
      const { dir } = splitPathQuery(parseFileQuery(raw).query, home);
      if (!home || !folders.has(dir)) liveTimer = window.setTimeout(() => void readFolder(), 60);
      return;
    }
    const q = parseFileQuery(raw).query;
    if (!q || q.length < 2 || prefixOf(raw)) {
      liveSearching = false;
      return;
    }
    liveSearching = true;
    liveTimer = window.setTimeout(() => {
      liveTimer = null;
      const gen = ++liveGen;
      api
        .searchFiles(rootCwd, q, rootMachine, 200)
        .then((hits) => {
          if (closed || gen !== liveGen) return;
          liveHits = hits;
          liveQuery = q;
        })
        .catch(() => {})
        .finally(() => {
          if (closed || gen !== liveGen) return;
          liveSearching = false;
          renderList();
        });
    }, 80);
  };

  input.addEventListener("input", () => {
    selectedIdx = 0;
    scheduleLiveSearch();
    renderList();
  });

  scheduleLiveSearch();
  renderList();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  // Stale-while-revalidate: show cached files instantly, refresh in background if > 3s old
  const cached = fileListCache.get(cacheKey);
  if (!cached || Date.now() - cached.ts > 3_000) {
    api
      .findFiles(rootCwd, rootMachine, 3500)
      .then((files) => {
        if (files.length > 0 || !cached) {
          fileListCache.set(cacheKey, { files, ts: Date.now() });
          spaceFiles = files;
        }
        loadingFiles = false;
        if (!closed) renderList();
      })
      .catch(() => {
        loadingFiles = false;
        if (!closed) renderList();
      });
  }
}
