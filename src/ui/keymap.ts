import { api } from "../api";

/**
 * Every command that has a key, with its default keys. `~/.config/sash/keys.json` changes them:
 * `{ "pane.close": ["ctrl+shift+q"], "view.new": [] }` gives Close Pane another key and View New none.
 * A key is written as modifiers in the order ctrl, alt, shift, meta, then the key: "ctrl+shift+x", "alt+left", "f2".
 */
export interface KeyCommand {
  id: string;
  name: string;
  group: string;
  keys: string[];
}

const digits = (prefix: string, mod: string, group: string, what: string): KeyCommand[] =>
  Array.from({ length: 9 }, (_, i) => ({
    id: `${prefix}:${i + 1}`,
    name: `${what} ${i + 1}`,
    group,
    keys: [`${mod}+${i + 1}`],
  }));

export const KEY_COMMANDS: KeyCommand[] = [
  { id: "space.new", name: "New Space", group: "Spaces", keys: ["ctrl+shift+n"] },
  { id: "space.rename", name: "Rename Space", group: "Spaces", keys: ["shift+f2"] },
  { id: "space.next", name: "Next Space", group: "Spaces", keys: ["ctrl+shift+pagedown"] },
  { id: "space.prev", name: "Previous Space", group: "Spaces", keys: ["ctrl+shift+pageup"] },
  ...digits("space.select", "alt", "Spaces", "Go to Space"),

  { id: "view.new", name: "New View", group: "Views", keys: [] },
  { id: "view.close", name: "Close View", group: "Views", keys: ["ctrl+shift+w"] },
  { id: "view.rename", name: "Rename View", group: "Views", keys: ["f2"] },
  { id: "view.last", name: "Last Place (hold for the list)", group: "Views", keys: ["ctrl+tab"] },
  { id: "view.last_back", name: "Last Places, backwards", group: "Views", keys: ["ctrl+shift+tab"] },
  { id: "view.next", name: "Next View", group: "Views", keys: ["ctrl+pagedown", "alt+]"] },
  { id: "view.prev", name: "Previous View", group: "Views", keys: ["ctrl+pageup", "alt+["] },
  ...digits("view.select", "ctrl", "Views", "Go to View"),

  { id: "pane.tab", name: "New Terminal in This Pane", group: "Panes", keys: ["ctrl+shift+t"] },
  { id: "pane.split:right", name: "Split Right", group: "Panes", keys: ["ctrl+shift+o"] },
  { id: "pane.split:down", name: "Split Down", group: "Panes", keys: ["ctrl+shift+e"] },
  { id: "pane.close", name: "Close Pane", group: "Panes", keys: ["ctrl+shift+x"] },
  { id: "app.undo_close", name: "Undo Close (pane or View)", group: "Panes", keys: ["alt+z"] },
  { id: "doc.close", name: "Close Tab (document pane)", group: "Panes", keys: ["ctrl+w"] },
  { id: "pane.zoom", name: "Zoom Pane", group: "Panes", keys: ["ctrl+shift+z"] },
  { id: "pane.smart_go:left", name: "Go Left (tab, pane, View)", group: "Panes", keys: ["ctrl+shift+left"] },
  { id: "pane.smart_go:right", name: "Go Right (tab, pane, View)", group: "Panes", keys: ["ctrl+shift+right"] },
  { id: "pane.smart_go:up", name: "Go Up (pane, Space)", group: "Panes", keys: ["ctrl+shift+up"] },
  { id: "pane.smart_go:down", name: "Go Down (pane, Space)", group: "Panes", keys: ["ctrl+shift+down"] },
  { id: "pane.go:left", name: "Focus Pane Left", group: "Panes", keys: ["alt+h", "alt+left"] },
  { id: "pane.go:down", name: "Focus Pane Below", group: "Panes", keys: ["alt+j"] },
  { id: "pane.go:up", name: "Focus Pane Above", group: "Panes", keys: ["alt+k"] },
  { id: "pane.go:right", name: "Focus Pane Right", group: "Panes", keys: ["alt+l", "alt+right"] },
  { id: "pane.swap:left", name: "Swap Pane Left", group: "Panes", keys: ["alt+shift+h", "alt+shift+left"] },
  { id: "pane.swap:down", name: "Swap Pane Down", group: "Panes", keys: ["alt+shift+j", "alt+shift+down"] },
  { id: "pane.swap:up", name: "Swap Pane Up", group: "Panes", keys: ["alt+shift+k", "alt+shift+up"] },
  { id: "pane.swap:right", name: "Swap Pane Right", group: "Panes", keys: ["alt+shift+l", "alt+shift+right"] },
  { id: "pane.layout:grid", name: "Layout: Grid", group: "Panes", keys: ["alt+g"] },
  { id: "pane.layout:main-stack", name: "Layout: Main and Stack", group: "Panes", keys: ["alt+m"] },
  { id: "pane.layout:equalize", name: "Layout: Equal Sizes", group: "Panes", keys: ["alt+="] },

  { id: "agent.next", name: "Next Agent (one that needs you first)", group: "Agents", keys: ["alt+down"] },
  { id: "agent.prev", name: "Previous Agent", group: "Agents", keys: ["alt+up"] },

  { id: "app.quick_open", name: "Quick Open", group: "App", keys: ["ctrl+p"] },
  { id: "app.command_palette", name: "Command Palette", group: "App", keys: ["ctrl+shift+p"] },
  { id: "layout.sidebar", name: "Toggle Sidebar", group: "App", keys: ["ctrl+shift+b"] },
  { id: "explorer.files", name: "Toggle Files", group: "App", keys: ["alt+e"] },
  { id: "explorer.search", name: "Toggle Search", group: "App", keys: ["ctrl+shift+f"] },
  { id: "explorer.vcs", name: "Toggle Source Control", group: "App", keys: ["ctrl+shift+g"] },
  { id: "app.settings", name: "Settings", group: "App", keys: ["ctrl+,"] },
  { id: "app.help", name: "Keyboard Shortcuts", group: "App", keys: ["alt+,", "ctrl+shift+/"] },
  { id: "app.zoom_in", name: "Zoom In", group: "App", keys: ["ctrl+=", "ctrl+shift+="] },
  { id: "app.zoom_out", name: "Zoom Out", group: "App", keys: ["ctrl+-", "ctrl+shift+-"] },
  { id: "app.zoom_reset", name: "Reset Zoom", group: "App", keys: ["ctrl+0"] },
  { id: "app.reload", name: "Reload Window", group: "App", keys: ["f5", "ctrl+shift+r"] },
];

const BY_ID = new Map(KEY_COMMANDS.map((c) => [c.id, c]));

// Keys named by their place on the keyboard (e.code), so a layout or Shift does not change the name.
const CODE_NAMES: Record<string, string> = {
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
  PageUp: "pageup", PageDown: "pagedown", Home: "home", End: "end", Insert: "insert", Delete: "delete",
  Backspace: "backspace", Enter: "enter", NumpadEnter: "enter", Escape: "escape", Tab: "tab", Space: "space",
  Equal: "=", Minus: "-", Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Semicolon: ";",
  Quote: "'", Backquote: "`", BracketLeft: "[", BracketRight: "]",
};

/** The key of an event as written in keys.json, e.g. "ctrl+shift+x". Empty for a modifier alone. */
export function chordOf(e: KeyboardEvent): string {
  const code = e.code || "";
  let key = "";
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^F\d{1,2}$/.test(code)) key = code.toLowerCase();
  else if (CODE_NAMES[code]) key = CODE_NAMES[code];
  else if (!code && e.key) key = normalizeChord(e.key.length === 1 ? e.key : e.key.toLowerCase()); // events without a code
  if (!key || /^(Control|Alt|Shift|Meta|OS)/.test(code)) return "";
  const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "meta"].filter(Boolean);
  return [...mods, key].join("+");
}

/** Writes a key in a fixed form: lower case, modifiers in the order ctrl, alt, shift, meta. */
export function normalizeChord(raw: string): string {
  const parts = raw.toLowerCase().replace(/\s+/g, "").split("+");
  // "ctrl++" means the key "+": keep an empty last part as the key "+".
  const key = parts.pop() || (raw.trim().endsWith("+") ? "+" : "");
  const order = ["ctrl", "alt", "shift", "meta"];
  const alias: Record<string, string> = { control: "ctrl", option: "alt", cmd: "meta", super: "meta", win: "meta" };
  const mods = new Set(parts.filter(Boolean).map((p) => alias[p] ?? p));
  const keyAlias: Record<string, string> = { arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down", esc: "escape", return: "enter", pgup: "pageup", pgdn: "pagedown" };
  return [...order.filter((m) => mods.has(m)), keyAlias[key] ?? key].join("+");
}

/** "ctrl+shift+x" → "Ctrl+Shift+X", for menus and the settings page. */
export function chordLabel(chord: string): string {
  const names: Record<string, string> = { left: "←", right: "→", up: "↑", down: "↓", pageup: "PgUp", pagedown: "PgDn" };
  return chord
    .split("+")
    .map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
    .join("+");
}

let overrides: Record<string, string[]> = {};
let byChord = new Map<string, string>();
const listeners = new Set<() => void>();

const rebuild = () => {
  byChord = new Map();
  for (const c of KEY_COMMANDS) for (const k of keysOf(c.id)) if (!byChord.has(k)) byChord.set(k, c.id);
  for (const fn of [...listeners]) fn();
};

/** The keys of a command now: from keys.json when it names the command, else the defaults. */
export function keysOf(id: string): string[] {
  return overrides[id] ?? BY_ID.get(id)?.keys ?? [];
}

/** The first key of a command as a label, or "" when it has none. For menu hints. */
export function keyLabel(id: string): string {
  const k = keysOf(id)[0];
  return k ? chordLabel(k) : "";
}

export function commandForChord(chord: string): string | null {
  return chord ? (byChord.get(chord) ?? null) : null;
}

/** The command of a key press, or null. */
export function commandForEvent(e: KeyboardEvent): string | null {
  return commandForChord(chordOf(e));
}

/** The other commands that use this key. */
export function conflictsOf(chord: string, id: string): string[] {
  return KEY_COMMANDS.filter((c) => c.id !== id && keysOf(c.id).includes(chord)).map((c) => c.id);
}

export function isDefault(id: string): boolean {
  return !(id in overrides);
}

let recording = false;
/** While true, Settings, Keys waits for a new key, and no shortcut runs. */
export const isRecordingKeys = () => recording;
export function setRecordingKeys(on: boolean) {
  recording = on;
}

export function subscribeKeys(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reads keys.json: an object of command id to a list of keys. Unknown ids and bad entries are skipped. */
export function parseKeysJson(raw: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (!BY_ID.has(id)) continue;
    const list = typeof val === "string" ? [val] : Array.isArray(val) ? val : null;
    if (!list) continue;
    out[id] = [...new Set(list.filter((k): k is string => typeof k === "string" && k.trim() !== "").map(normalizeChord))];
  }
  return out;
}

export function setOverrides(next: Record<string, string[]>) {
  overrides = next;
  rebuild();
}

/** Loads ~/.config/sash/keys.json. A broken file keeps the defaults and returns the error. */
export async function loadKeys(): Promise<string | null> {
  try {
    const raw = await api.workbenchLoadFile("keys.json");
    setOverrides(raw ? parseKeysJson(raw) : {});
    return null;
  } catch (e) {
    rebuild();
    return `keys.json: ${String(e)}`;
  }
}

const save = () => {
  const sorted = Object.fromEntries(Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b)));
  void api.workbenchSaveFile("keys.json", `${JSON.stringify(sorted, null, 2)}\n`).catch(() => {});
};

/** Gives a command these keys and writes keys.json. The same keys as the defaults remove the entry. */
export function setKeys(id: string, keys: string[]) {
  const def = BY_ID.get(id)?.keys ?? [];
  const next = [...new Set(keys.map(normalizeChord))];
  const same = next.length === def.length && next.every((k, i) => k === def[i]);
  if (same) delete overrides[id];
  else overrides[id] = next;
  rebuild();
  save();
}

export function resetKeys(id: string) {
  delete overrides[id];
  rebuild();
  save();
}

rebuild();
