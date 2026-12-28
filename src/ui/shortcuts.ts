import { guardUnsaved } from "./unsaved_guard";
import { isAgentTerminal, type HcTerminal } from "../api";
import { extensions } from "../extensions/sdk";
import { activeHelper, helpersOf, isHelpersPane } from "../panes/helpers";
import { selectTab, tabsOf } from "../panes/pane_tabs";
import { settings } from "../settings";
import { store } from "../store";
import { promptDialog } from "./dialogs";
import { escapeHtml } from "./html";
import { h, isEditorBody, isTextField } from "./dom";
import { openModal } from "./modal";
import { endRecent, recentIsOpen, stepRecent, trackRecent } from "./recent_tabs";
import { createTmuxKeys, focusNextPane, TMUX_KEYS, tmuxPrefixLabel } from "./tmux_keys";
import { chordLabel, chordOf, commandForEvent, isRecordingKeys, keysOf, KEY_COMMANDS, normalizeChord } from "./keymap";

export type Direction = "left" | "right" | "up" | "down";

export interface ShortcutActions {
  onNewSpace: () => void;
  onNewView: () => void;
  /** A shell in the open View, where there is the most room. */
  onNewPane: () => void;
  onCloseView: () => void;
  onClosePane: () => void;
  onUndoClose: () => void;
  onSplitPane: (dir: "row" | "col") => void;
  onOpenAgent: (term: HcTerminal) => void;
  /** The agent finished and the user has not looked at it. */
  isUnseen: (term: HcTerminal) => boolean;
  onOpenSettings: () => void;
  onQuickOpen?: (prefix: "" | ">" | "@") => void;
}

function eventToChord(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");
  if (e.metaKey) parts.push("meta");
  const key =
    e.code.startsWith("Key") && e.code.length === 4
      ? e.code.slice(3).toLowerCase()
      : e.code.startsWith("Digit") && e.code.length === 6
        ? e.code.slice(5)
        : e.key.toLowerCase();
  parts.push(key);
  return parts.join("+");
}

// Spatial directional neighbor finder using live DOM rects of mounted [data-pane-id] frames.
export function findNeighborPane(dir: Direction): string | null {
  const view = store.activeView();
  if (!view || !view.activePaneId) return null;

  const frames = [...document.querySelectorAll<HTMLElement>(".view-layer.active [data-pane-id]")];
  const curEl = frames.find((el) => el.dataset.paneId === view.activePaneId);
  if (!curEl) return null;

  const cur = curEl.getBoundingClientRect();
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;

  let bestId: string | null = null;
  let bestScore = Infinity;

  for (const el of frames) {
    const pid = el.dataset.paneId;
    if (!pid || pid === view.activePaneId) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;

    const rx = r.left + r.width / 2;
    const ry = r.top + r.height / 2;

    let primary = 0;
    let perp = 0;
    let overlap = 0;

    if (dir === "left") {
      if (r.right > cur.left + 8) continue;
      primary = cur.left - r.right;
      overlap = Math.max(0, Math.min(cur.bottom, r.bottom) - Math.max(cur.top, r.top));
      perp = Math.abs(cy - ry);
    } else if (dir === "right") {
      if (r.left < cur.right - 8) continue;
      primary = r.left - cur.right;
      overlap = Math.max(0, Math.min(cur.bottom, r.bottom) - Math.max(cur.top, r.top));
      perp = Math.abs(cy - ry);
    } else if (dir === "up") {
      if (r.bottom > cur.top + 8) continue;
      primary = cur.top - r.bottom;
      overlap = Math.max(0, Math.min(cur.right, r.right) - Math.max(cur.left, r.left));
      perp = Math.abs(cx - rx);
    } else {
      if (r.top < cur.bottom - 8) continue;
      primary = r.top - cur.bottom;
      overlap = Math.max(0, Math.min(cur.right, r.right) - Math.max(cur.left, r.left));
      perp = Math.abs(cx - rx);
    }

    // Strongly prefer directly adjacent panes that overlap on the perpendicular axis.
    const score = primary * 3 + (overlap > 0 ? perp * 0.25 : perp * 2 + 500);
    if (score < bestScore) {
      bestScore = score;
      bestId = pid;
    }
  }
  return bestId;
}

// Smart directional navigation (matches Herdr's essentials.go_*):
// left/right first step through the tabs of the pane; then move to an adjacent split pane;
// at the edge (or single-pane view), continue to the previous/next View (left/right) or Space (up/down).
export function smartNavigate(dir: Direction): void {
  const view = store.activeView();
  if (view) {
    if (view.activePaneId && (dir === "left" || dir === "right")) {
      const tabs = tabsOf(view, view.activePaneId);
      const at = tabs.findIndex((t) => t.front);
      const next = tabs[at + (dir === "left" ? -1 : 1)];
      if (at >= 0 && next) {
        selectTab(view.id, next);
        return;
      }
    }
    const neighbor = findNeighborPane(dir);
    if (neighbor) {
      store.focusPane(view.id, neighbor);
      return;
    }
  }
  if (dir === "left") store.stepView(-1);
  else if (dir === "right") store.stepView(1);
  else if (dir === "up") store.stepSpace(-1);
  else store.stepSpace(1);
}

function matchShortcut(e: KeyboardEvent): string | null {
  const id = commandForEvent(e);
  // Ctrl+W closes a document tab only in a document pane (closeDocTabOnKey); in a terminal it deletes a word.
  return id === "doc.close" ? null : id;
}

/** The extension shortcut of a key press. Extensions name keys like keys.json does. */
const extensionShortcut = (e: KeyboardEvent) => {
  const chord = chordOf(e);
  const legacy = eventToChord(e);
  return extensions.listShortcuts().find((s) => s.chord === chord || s.chord === legacy);
};

export function isGlobalShortcut(e: KeyboardEvent): boolean {
  if (isRecordingKeys()) return false;
  return matchShortcut(e) !== null || Boolean(extensionShortcut(e));
}

let activeHelpClose: (() => void) | null = null;

export function toggleShortcutsModal() {
  if (activeHelpClose) {
    activeHelpClose();
    return;
  }

  const { modal, close } = openModal("shortcuts-modal", "Keyboard Shortcuts", {
    onClose: () => {
      activeHelpClose = null;
    },
  });
  activeHelpClose = close;

  // Built from the key table, so the help always shows the keys in use, also those from keys.json.
  const groups: Array<{ title: string; rows: Array<[string, string]> }> = [];
  const keysText = (id: string) => keysOf(id).map(chordLabel).join("  or  ");
  for (const c of KEY_COMMANDS) {
    if (/:[2-9]$/.test(c.id)) continue; // Go to 1..9 is one row
    let g = groups.find((x) => x.title === c.group);
    if (!g) groups.push((g = { title: c.group, rows: [] }));
    if (c.id.endsWith(":1")) {
      const last = keysOf(c.id.replace(/1$/, "9"))[0];
      const first = keysOf(c.id)[0];
      g.rows.push([first && last ? `${chordLabel(first)} … ${chordLabel(last)}` : keysText(c.id), c.name.replace(/ 1$/, " 1–9")]);
    } else if (keysOf(c.id).length > 0) {
      g.rows.push([keysText(c.id), c.name]);
    }
  }
  groups.push({
    title: "Fixed keys",
    rows: [
      ["Alt + F", "Find in the active terminal"],
      ["Ctrl + Shift + C / V", "Terminal copy / paste"],
      ["Shift + Wheel", "Scroll the columns sideways"],
      ["Drag a pane header", "Move or swap the pane"],
      ["+ / - / 0 / 1 (image)", "Zoom in / out / fit / actual size"],
    ],
  });

  if (settings.value.tmuxKeys) {
    groups.push({
      title: `tmux keys: ${tmuxPrefixLabel()}, then`,
      rows: [
        ...TMUX_KEYS.map((t): [string, string] => [t.label, t.name]),
        [tmuxPrefixLabel(), "Send the prefix to the program in the terminal"],
      ],
    });
  }

  const extShortcuts = extensions.listShortcuts();
  if (extShortcuts.length > 0) {
    groups.push({
      title: "Extensions",
      rows: extShortcuts.map((s) => [chordLabel(normalizeChord(s.chord)), s.description]),
    });
  }

  const body = h("div", "shortcuts-body");
  for (const g of groups) {
    const sec = h("div", "shortcuts-group", { innerHTML: `<div class="shortcuts-title">${escapeHtml(g.title)}</div>` });
    for (const [keys, desc] of g.rows) {
      const row = h("div", "shortcuts-row", {
        innerHTML: `<span>${escapeHtml(desc)}</span><kbd>${escapeHtml(keys)}</kbd>`,
      });
      sec.appendChild(row);
    }
    body.appendChild(sec);
  }

  modal.append(body);
}

/**
 * Ctrl+W closes the current tab of the active document pane. Only there: in a terminal the key deletes
 * a word, so it is not part of `matchShortcut`. Vim keeps it for its window commands. True when handled.
 */
export function closeDocTabOnKey(e: KeyboardEvent): boolean {
  if (commandForEvent(e) !== "doc.close") return false;
  const target = e.target as HTMLElement | null;
  const view = store.activeView();
  const pane = view?.activePaneId ? view.panes[view.activePaneId] : undefined;
  if (!view || pane?.type !== "docs" || document.querySelector(".modal-backdrop")) return false;
  if (target?.closest(".xterm")) return false;
  const inPane = target?.closest(".pane-frame");
  if (isTextField(target) && !inPane) return false; // a field of the sidebar or the explorer
  if (isEditorBody(target) && inPane?.querySelector(".vim-status")) return false;
  const docId = pane.activeDocId ?? pane.docs[0]?.id;
  if (!docId) return false;
  e.preventDefault();
  e.stopPropagation();
  void guardUnsaved([docId], () => store.closeDoc(view.id, pane.id, docId));
  return true;
}

/** What an agent asks for now. It changes when the agent asks for something new. */
const needOf = (t: HcTerminal) => `${t.status}:${t.turn ?? 0}:${t.status_msg ?? ""}`;

/**
 * The agent after `current`: first one that waits for the user, then a finished one nobody looked at, then the
 * next in the list. `visited` holds what the user already went to, so an agent left waiting does not block the way.
 */
export function nextAgent(
  agents: HcTerminal[],
  current: string | null | undefined,
  isUnseen: (t: HcTerminal) => boolean,
  visited: Map<string, string>,
): HcTerminal | undefined {
  const at = agents.findIndex((a) => a.address === current);
  if (at >= 0) visited.set(agents[at].address, needOf(agents[at]));
  const after = [...agents.slice(at + 1), ...agents.slice(0, Math.max(at, 0))];
  const next =
    after.find((t) => (t.status === "blocked" || t.status === "error") && visited.get(t.address) !== needOf(t)) ??
    after.find(isUnseen) ??
    after[0];
  if (next) visited.set(next.address, needOf(next));
  return next;
}

export function installShortcuts(actions: ShortcutActions) {
  const visited = new Map<string, string>();
  const cycleAgent = (delta: number) => {
    const liveAgents = store.state.terminals.filter((t) => t.state === "live" && isAgentTerminal(t));
    if (liveAgents.length === 0) return;
    const view = store.activeView();
    const curPane = view?.activePaneId ? view.panes[view.activePaneId] : null;
    const curAddr =
      curPane?.type === "terminal"
        ? curPane.address
        : curPane && isHelpersPane(curPane)
          ? activeHelper(curPane, helpersOf(String(curPane.props.parent), store.state.terminals, store.state.views))?.address
          : null;
    const idx = liveAgents.findIndex((a) => a.address === curAddr);
    const next =
      delta > 0
        ? nextAgent(liveAgents.filter((t) => !t.offline), curAddr, actions.isUnseen, visited)
        : liveAgents[(Math.max(idx, 0) + delta + liveAgents.length) % liveAgents.length];
    if (next) actions.onOpenAgent(next);
  };

  const run = (cmd: string) => {
    if (cmd === "app.reload") {
      void guardUnsaved(null, () => window.location.reload());
      return;
    }

    if (cmd.startsWith("space.select:")) {
      store.selectSpaceByIndex(Number(cmd.split(":")[1]));
    } else if (cmd === "space.next") {
      store.stepSpace(1);
    } else if (cmd === "space.prev") {
      store.stepSpace(-1);
    } else if (cmd === "space.new") {
      actions.onNewSpace();
    } else if (cmd === "space.rename") {
      const sp = store.activeSpace();
      promptDialog({
        title: "Rename Space",
        defaultValue: sp.name,
        confirmLabel: "Rename",
      }).then((next) => {
        if (next?.trim()) store.renameSpace(sp.id, next.trim());
      });
    } else if (cmd.startsWith("view.select:")) {
      store.selectViewByIndex(Number(cmd.split(":")[1]));
    } else if (cmd === "view.last" || cmd === "view.last_back") {
      stepRecent(cmd === "view.last" ? 1 : -1);
    } else if (cmd === "view.next") {
      store.stepView(1);
    } else if (cmd === "view.prev") {
      store.stepView(-1);
    } else if (cmd === "view.new") {
      actions.onNewView();
    } else if (cmd === "view.close") {
      actions.onCloseView();
    } else if (cmd === "view.rename") {
      const v = store.activeView();
      if (!v) return;
      promptDialog({
        title: "Rename View",
        defaultValue: v.name,
        confirmLabel: "Rename",
      }).then((next) => {
        if (next?.trim()) store.renameView(v.id, next.trim());
      });
    } else if (cmd.startsWith("pane.smart_go:")) {
      smartNavigate(cmd.split(":")[1] as Direction);
    } else if (cmd.startsWith("pane.go:")) {
      const dir = cmd.split(":")[1] as Direction;
      const view = store.activeView();
      if (!view) return;
      const neighbor = findNeighborPane(dir);
      if (neighbor) store.focusPane(view.id, neighbor);
    } else if (cmd.startsWith("pane.swap:")) {
      const dir = cmd.split(":")[1] as Direction;
      const view = store.activeView();
      if (!view || !view.activePaneId) return;
      const neighbor = findNeighborPane(dir);
      if (neighbor) store.swapPanes(view.id, view.activePaneId, neighbor);
    } else if (cmd === "pane.new") {
      actions.onNewPane();
    } else if (cmd === "pane.split:right") {
      actions.onSplitPane("row");
    } else if (cmd === "pane.split:down") {
      actions.onSplitPane("col");
    } else if (cmd === "pane.close") {
      actions.onClosePane();
    } else if (cmd === "app.undo_close") {
      actions.onUndoClose();
    } else if (cmd === "pane.zoom") {
      store.toggleZoomPane();
    } else if (cmd.startsWith("pane.layout:")) {
      const preset = cmd.split(":")[1] as "grid" | "main-stack" | "equalize";
      const view = store.activeView();
      if (view) store.applyGridLayout(view.id, preset);
    } else if (cmd === "agent.next") {
      cycleAgent(1);
    } else if (cmd === "agent.prev") {
      cycleAgent(-1);
    } else if (cmd === "layout.sidebar") {
      store.toggleSidebar();
    } else if (cmd === "explorer.files") {
      store.toggleExplorer("files");
    } else if (cmd === "explorer.search") {
      // Open, but the keyboard is elsewhere: go to its field instead of closing it.
      const field = document.querySelector<HTMLElement>(".explorer .search-box input");
      if (field && store.activeView()?.explorerMode === "search" && document.activeElement !== field) field.focus();
      else store.toggleExplorer("search");
    } else if (cmd === "explorer.vcs") {
      store.toggleExplorer("vcs");
    } else if (cmd === "app.quick_open") {
      actions.onQuickOpen?.("");
    } else if (cmd === "app.command_palette") {
      actions.onQuickOpen?.(">");
    } else if (cmd === "app.settings") {
      actions.onOpenSettings();
    } else if (cmd === "app.help") {
      toggleShortcutsModal();
    } else if (cmd === "app.zoom_in") {
      settings.update({ zoom: Math.min(1.5, +(settings.value.zoom + 0.1).toFixed(2)) });
    } else if (cmd === "app.zoom_out") {
      settings.update({ zoom: Math.max(0.75, +(settings.value.zoom - 0.1).toFixed(2)) });
    } else if (cmd === "app.zoom_reset") {
      settings.update({ zoom: 1 });
    } else if (cmd === "tmux.next_pane") {
      focusNextPane();
    } else if (cmd === "tmux.spaces") {
      actions.onQuickOpen?.("@");
    }
  };

  const tmuxKeys = createTmuxKeys(run);
  const stopRecent = trackRecent();
  const onKeydown = (e: KeyboardEvent) => {
      if (isRecordingKeys()) return; // Settings, Keys is waiting for a new key
      if (recentIsOpen() && ["Escape", "Enter", "ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key.startsWith("Arrow")) stepRecent(e.key === "ArrowDown" ? 1 : -1);
        else endRecent(e.key === "Enter");
        return;
      }
      if (tmuxKeys.onKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (closeDocTabOnKey(e)) return;
      // Don't hijack typing inside any non-xterm text input, or fire behind open modals
      const target = e.target as HTMLElement | null;
      const inModal = Boolean(document.querySelector(".modal-backdrop"));
      const cmd = matchShortcut(e);
      const isPaletteCmd =
        cmd === "app.settings" ||
        cmd === "app.help" ||
        cmd === "app.quick_open" ||
        cmd === "app.command_palette";
      if (inModal && !isPaletteCmd) return;

      const inTextField = isTextField(target);
      // The search and commit fields of the side panels keep the keys that go to another place.
      const leavesPanel = Boolean(target?.closest(".explorer")) && /^(explorer|space|view|agent|layout)\b/.test(cmd ?? "") && cmd !== "view.rename";
      if (inTextField && !isPaletteCmd && cmd !== "app.reload" && !leavesPanel) {
        return;
      }

      // The editor keeps Redo and Rename Symbol. Ctrl+Shift+Arrow moves between panes everywhere.
      if (isEditorBody(target) && (cmd === "pane.zoom" || cmd === "view.rename")) return;

      if (!cmd) {
        if (inModal || inTextField) return;
        const extHit = extensionShortcut(e);
        if (!extHit) return;
        e.preventDefault();
        e.stopPropagation();
        extHit.handler();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      run(cmd);
      if (!e.ctrlKey && !e.altKey && !e.metaKey) endRecent(); // a key without a modifier: nothing to hold
  };
  // Ctrl+Tab goes on while Ctrl is held, as Alt+Tab does between windows.
  const onKeyup = (e: KeyboardEvent) => {
    // On Linux the event of a released modifier can still count it as held.
    const held = (e.ctrlKey && e.key !== "Control") || (e.altKey && e.key !== "Alt") || (e.metaKey && e.key !== "Meta");
    if (!held) endRecent();
  };
  const onBlur = () => endRecent(false);
  window.addEventListener("keydown", onKeydown, { capture: true });
  window.addEventListener("keyup", onKeyup, { capture: true });
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("keyup", onKeyup, { capture: true });
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("keydown", onKeydown, { capture: true });
    tmuxKeys.dispose();
    stopRecent();
  };
}
