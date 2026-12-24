import { api } from "../api";
import { logger } from "../log";
import { settings } from "../settings";
import { collectLeafIds, store } from "../store";
import { confirmDialog } from "./dialogs";
import { isTextField } from "./dom";
import { chordLabel, chordOf, isRecordingKeys } from "./keymap";

/**
 * The keys of tmux for people who know them: a prefix, then one key. Off by default (Settings, Keys).
 * In a terminal where tmux itself runs, the prefix and the keys after it go to tmux.
 */
export const TMUX_KEYS: Array<{ keys: string[]; label: string; name: string; cmd: string | string[] }> = [
  { keys: ["%"], label: "%", name: "Split Right", cmd: "pane.split:right" },
  { keys: ['"'], label: '"', name: "Split Down", cmd: "pane.split:down" },
  {
    keys: ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"],
    label: "← → ↑ ↓",
    name: "Focus the pane on that side",
    cmd: ["pane.go:left", "pane.go:right", "pane.go:up", "pane.go:down"],
  },
  { keys: ["o"], label: "o", name: "Next pane", cmd: "tmux.next_pane" },
  { keys: ["c"], label: "c", name: "New View", cmd: "view.new" },
  { keys: ["n"], label: "n", name: "Next View", cmd: "view.next" },
  { keys: ["p"], label: "p", name: "Previous View", cmd: "view.prev" },
  {
    keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
    label: "1 … 9",
    name: "Go to View 1–9",
    cmd: ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => `view.select:${n}`),
  },
  { keys: ["z"], label: "z", name: "Zoom Pane", cmd: "pane.zoom" },
  { keys: ["x"], label: "x", name: "Close Pane", cmd: "pane.close" },
  { keys: [","], label: ",", name: "Rename View", cmd: "view.rename" },
  { keys: ["s"], label: "s", name: "List of Spaces and Views", cmd: "tmux.spaces" },
  { keys: ["?"], label: "?", name: "Keyboard Shortcuts", cmd: "app.help" },
];

const COMMAND_OF = new Map(
  TMUX_KEYS.flatMap((t) => t.keys.map((k, i) => [k, Array.isArray(t.cmd) ? t.cmd[i] : t.cmd] as const)),
);

export const DEFAULT_PREFIX = "ctrl+b";
/** How long keys wait for the answer which program runs in the terminal. */
const ASK_MS = 1000;

/** A key as tmux writes it (`C-Space`, `M-a`, `F12`) as a chord. Null for a key without a modifier: it would be lost for typing. */
function tmuxKeyToChord(raw: string): string | null {
  const m = /^((?:[CMS]-)*)(.+)$/i.exec(raw.replace(/^\^(?=.)/, "C-"));
  if (!m) return null;
  const mods = new Set(m[1].toUpperCase().split("-").filter(Boolean));
  let key = m[2];
  if (key === "@" && mods.has("C")) key = "space"; // the same key code in a terminal
  if (/^[A-Z]$/.test(key) && !mods.has("C")) mods.add("S");
  key = key.toLowerCase();
  if (!/^([a-z0-9]|space|f\d{1,2}|[\\\][`;',./=-])$/.test(key)) return null;
  if (!mods.has("C") && !mods.has("M") && !/^f\d/.test(key)) return null;
  return [mods.has("C") && "ctrl", mods.has("M") && "alt", mods.has("S") && "shift", key].filter(Boolean).join("+");
}

/** The prefix that a tmux.conf sets, as a chord. Null when it sets none, or one that Sash cannot use. */
export function parseTmuxPrefix(conf: string): string | null {
  let found: string | null = null;
  for (const line of conf.split("\n")) {
    const m = /^\s*set(?:-option)?\s+(?:-\w+\s+)*prefix\s+(?:"([^"]+)"|'([^']+)'|([^\s;#]+))/.exec(line);
    if (m) found = m[1] ?? m[2] ?? m[3];
  }
  return found === null ? null : tmuxKeyToChord(found.replace(/^\\(?=.)/, ""));
}

let prefix = DEFAULT_PREFIX;
export const tmuxPrefixLabel = () => chordLabel(prefix);

/** Reads the prefix from the user's tmux.conf. False when there is no such file. */
async function loadPrefix(): Promise<boolean> {
  const conf = await api.tmuxConf().catch((e) => {
    logger.warn("keys", `tmux.conf: ${String(e)}`);
    return null;
  });
  prefix = (conf !== null && parseTmuxPrefix(conf)) || DEFAULT_PREFIX;
  return conf !== null;
}

export async function setTmuxKeys(on: boolean): Promise<void> {
  if (on) await loadPrefix();
  settings.update({ tmuxKeys: on });
}

/** At the start: reads the prefix, and asks once when this computer has a tmux.conf. */
export async function startTmuxKeys(): Promise<void> {
  if (settings.value.tmuxKeys === false) return;
  const hasConf = await loadPrefix();
  if (settings.value.tmuxKeys !== null || !hasConf) return;
  const yes = await confirmDialog({
    title: "Use your tmux keys?",
    message: `You have a tmux.conf. Sash can use the same keys: ${tmuxPrefixLabel()}, then a key such as % to split or c for a new View.`,
    detail: "In a terminal where tmux runs, the keys still go to tmux. You can change this in Settings, Keys.",
    confirmLabel: "Use tmux keys",
    cancelLabel: "No",
  });
  // Settings may have changed it while the question was open.
  if (settings.value.tmuxKeys === null) settings.update({ tmuxKeys: yes });
}

const isTmux = (name: string) => /^tmux(:|$)/.test(name.split("/").pop() ?? "");

const SEQUENCES: Record<string, string> = {
  Enter: "\r", Escape: "\x1b", Tab: "\t", Backspace: "\x7f",
  ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D",
  Home: "\x1b[H", End: "\x1b[F", Insert: "\x1b[2~", Delete: "\x1b[3~", PageUp: "\x1b[5~", PageDown: "\x1b[6~",
  F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS", F5: "\x1b[15~", F6: "\x1b[17~", F7: "\x1b[18~",
  F8: "\x1b[19~", F9: "\x1b[20~", F10: "\x1b[21~", F11: "\x1b[23~", F12: "\x1b[24~",
};

/** What a terminal sends for a key press. Only for the prefix and the few keys that waited behind it. */
export function keyBytes(e: KeyboardEvent): string {
  const seq = SEQUENCES[e.key];
  if (seq) {
    const mod = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0);
    if (mod === 1) return seq;
    if (e.key === "Tab" && e.shiftKey) return "\x1b[Z";
    if (/^\x1b\[[A-DHF]$/.test(seq)) return `\x1b[1;${mod}${seq.slice(-1)}`;
    if (/^\x1bO[P-S]$/.test(seq)) return `\x1b[1;${mod}${seq.slice(-1)}`;
    if (seq.endsWith("~")) return `${seq.slice(0, -1)};${mod}~`;
    return e.altKey ? `\x1b${seq}` : seq;
  }
  if ([...e.key].length !== 1) return "";
  let out = e.key;
  if (e.ctrlKey) {
    const key = chordOf(e).split("+").pop() ?? "";
    if (/^[a-z]$/.test(key)) out = String.fromCharCode(key.charCodeAt(0) - 96);
    else out = { space: "\0", "[": "\x1b", "\\": "\x1c", "]": "\x1d", "/": "\x1f" }[key] ?? e.key;
  }
  return e.altKey ? `\x1b${out}` : out;
}

const activePane = () => {
  const view = store.activeView();
  return view?.activePaneId ? view.panes[view.activePaneId] : undefined;
};

/** The next pane in the layout, as `prefix o` in tmux. */
export function focusNextPane() {
  const view = store.activeView();
  if (!view) return;
  const ids = collectLeafIds(view.root);
  const next = ids[(ids.indexOf(view.activePaneId ?? "") + 1) % ids.length];
  if (next) store.focusPane(view.id, next);
}

/** Reads keys before every other shortcut. `onKey` returns true when the key belongs to the prefix. */
export function createTmuxKeys(run: (cmd: string) => void): { onKey: (e: KeyboardEvent) => boolean; dispose: () => void } {
  // idle → prefix → (asking, in a terminal) → armed → the next key → idle
  let armed = false;
  let held: KeyboardEvent[] | null = null; // keys pressed while Sash asks what runs in the terminal
  let disposed = false;

  const write = (paneId: string, events: KeyboardEvent[]) => {
    const data = events.map(keyBytes).join("");
    if (data) api.ptyWrite(paneId, data).catch(() => {});
  };

  /** The key after the prefix. False when it is a normal shortcut, such as Alt+H, which then works as always. */
  const second = (e: KeyboardEvent): boolean => {
    armed = false;
    if (chordOf(e) === prefix) {
      const pane = activePane();
      if (pane?.type === "terminal") write(pane.id, [e]);
      return true;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    const cmd = COMMAND_OF.get(e.key);
    if (cmd) run(cmd);
    return true; // an unknown key does nothing, as in tmux
  };

  const ask = async (paneId: string, address: string, first: KeyboardEvent) => {
    held = [];
    let timer = 0;
    // Without an answer the keys go to the terminal: Sash must not close a pane when the user meant tmux.
    const toTerminal = await Promise.race([
      api.hcForeground(address).then(isTmux, () => true),
      new Promise<boolean>((done) => (timer = window.setTimeout(() => done(true), ASK_MS))),
    ]);
    window.clearTimeout(timer);
    const keys: KeyboardEvent[] = held ?? [];
    held = null;
    if (disposed) return;
    if (toTerminal) return write(paneId, [first, ...keys]);
    armed = true;
    const next = keys.shift();
    if (!next) return;
    const twice = chordOf(next) === prefix;
    second(next);
    if (twice) write(paneId, keys);
  };

  const onKey = (e: KeyboardEvent): boolean => {
    if (disposed || settings.value.tmuxKeys !== true || isRecordingKeys()) {
      armed = false;
      return false;
    }
    const chord = chordOf(e);
    if (!chord) return false; // a modifier alone
    if (held) {
      if (!(e.repeat && chord === prefix)) held.push(e);
      return true;
    }
    if (document.querySelector(".modal-backdrop") || isTextField(e.target as HTMLElement | null)) {
      armed = false;
      return false;
    }
    if (armed) return e.repeat && chord === prefix ? true : second(e);
    if (chord !== prefix) return false;
    const pane = activePane();
    if (pane?.type === "terminal" && pane.address) void ask(pane.id, pane.address, e);
    else armed = true;
    return true;
  };

  const disarm = () => {
    armed = false;
  };
  window.addEventListener("pointerdown", disarm, true);
  window.addEventListener("blur", disarm);
  return {
    onKey,
    dispose: () => {
      disposed = true;
      window.removeEventListener("pointerdown", disarm, true);
      window.removeEventListener("blur", disarm);
    },
  };
}
