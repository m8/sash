import { guardUnsaved } from "./unsaved_guard";
import { isAgentTerminal, type HcTerminal } from "../api";
import { extensions } from "../extensions/sdk";
import { settings } from "../settings";
import { store } from "../store";
import { promptDialog } from "./dialogs";
import { escapeHtml } from "./html";
import { h } from "./dom";
import { openModal } from "./modal";

export type Direction = "left" | "right" | "up" | "down";

export interface ShortcutActions {
  onNewSpace: () => void;
  onNewView: () => void;
  onCloseView: () => void;
  onClosePane: () => void;
  onSplitPane: (dir: "row" | "col") => void;
  onOpenAgent: (term: HcTerminal) => void;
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
// left/right first step through the tabs of a document pane; then move to an adjacent split pane;
// at the edge (or single-pane view), continue to the previous/next View (left/right) or Space (up/down).
export function smartNavigate(dir: Direction): void {
  const view = store.activeView();
  if (view) {
    const pane = view.activePaneId ? view.panes[view.activePaneId] : undefined;
    if (pane?.type === "docs" && (dir === "left" || dir === "right")) {
      const at = pane.docs.findIndex((d) => d.id === pane.activeDocId);
      const next = pane.docs[at + (dir === "left" ? -1 : 1)];
      if (at >= 0 && next) {
        store.selectDoc(view.id, pane.id, next.id);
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
  const k = e.key.toLowerCase();
  const code = e.code;
  const ctrl = e.ctrlKey && !e.metaKey;
  const alt = e.altKey && !e.metaKey;
  const shift = e.shiftKey;

  const isKey = (letter: string, keyCode: string) => code === keyCode || k === letter;

  // --- Reload app (F5 / Ctrl+Shift+R) ---
  if (code === "F5" || (ctrl && shift && !alt && isKey("r", "KeyR"))) {
    return "app.reload";
  }

  // --- Spaces ---
  if (alt && !ctrl && !shift && code >= "Digit1" && code <= "Digit9") {
    return `space.select:${code.slice(5)}`;
  }
  if (ctrl && shift && !alt && (code === "PageDown" || k === "pagedown")) return "space.next";
  if (ctrl && shift && !alt && (code === "PageUp" || k === "pageup")) return "space.prev";
  if (ctrl && shift && !alt && isKey("n", "KeyN")) return "space.new";
  if (!ctrl && !alt && shift && code === "F2") return "space.rename";

  // --- Views (Herdr tabs) ---
  if (ctrl && !alt && !shift && code >= "Digit1" && code <= "Digit9") {
    return `view.select:${code.slice(5)}`;
  }
  if (ctrl && !alt && !shift && (code === "Tab" || k === "tab")) return "view.last";
  if (ctrl && shift && !alt && (code === "Tab" || k === "tab")) return "view.prev";
  if (ctrl && !alt && !shift && (code === "PageDown" || k === "pagedown")) return "view.next";
  if (ctrl && !alt && !shift && (code === "PageUp" || k === "pageup")) return "view.prev";
  if (alt && !ctrl && !shift && (code === "BracketRight" || k === "]")) return "view.next";
  if (alt && !ctrl && !shift && (code === "BracketLeft" || k === "[")) return "view.prev";
  if (ctrl && shift && !alt && isKey("t", "KeyT")) return "view.new";
  if (ctrl && shift && !alt && isKey("w", "KeyW")) return "view.close";
  if (!ctrl && !alt && !shift && code === "F2") return "view.rename";

  // --- 2D Panes: go / swap / split / close / zoom ---
  if (alt && !ctrl && !shift && (isKey("h", "KeyH") || code === "ArrowLeft")) return "pane.go:left";
  if (alt && !ctrl && !shift && isKey("j", "KeyJ")) return "pane.go:down";
  if (alt && !ctrl && !shift && isKey("k", "KeyK")) return "pane.go:up";
  if (alt && !ctrl && !shift && (isKey("l", "KeyL") || code === "ArrowRight")) return "pane.go:right";

  if (ctrl && shift && !alt && code === "ArrowLeft") return "pane.smart_go:left";
  if (ctrl && shift && !alt && code === "ArrowRight") return "pane.smart_go:right";
  if (ctrl && shift && !alt && code === "ArrowUp") return "pane.smart_go:up";
  if (ctrl && shift && !alt && code === "ArrowDown") return "pane.smart_go:down";

  if (alt && shift && !ctrl && (isKey("h", "KeyH") || code === "ArrowLeft")) return "pane.swap:left";
  if (alt && shift && !ctrl && (isKey("j", "KeyJ") || code === "ArrowDown")) return "pane.swap:down";
  if (alt && shift && !ctrl && (isKey("k", "KeyK") || code === "ArrowUp")) return "pane.swap:up";
  if (alt && shift && !ctrl && (isKey("l", "KeyL") || code === "ArrowRight")) return "pane.swap:right";

  if (ctrl && shift && !alt && isKey("o", "KeyO")) return "pane.split:right";
  if (ctrl && shift && !alt && isKey("e", "KeyE")) return "pane.split:down";
  if (ctrl && shift && !alt && isKey("x", "KeyX")) return "pane.close";
  if (ctrl && shift && !alt && isKey("z", "KeyZ")) return "pane.zoom";
  if (alt && !ctrl && !shift && isKey("g", "KeyG")) return "pane.layout:grid";
  if (alt && !ctrl && !shift && isKey("m", "KeyM")) return "pane.layout:main-stack";
  if (alt && !ctrl && !shift && (code === "Equal" || k === "=")) return "pane.layout:equalize";

  // --- Agents ---
  if (alt && !ctrl && !shift && code === "ArrowDown") return "agent.next";
  if (alt && !ctrl && !shift && code === "ArrowUp") return "agent.prev";

  // --- Layout, Explorer, PDF, Settings & Help ---
  if (ctrl && shift && !alt && isKey("b", "KeyB")) return "layout.sidebar";
  if (alt && !ctrl && !shift && isKey("e", "KeyE")) return "explorer.files";
  if (ctrl && shift && !alt && isKey("f", "KeyF")) return "explorer.search";
  if (ctrl && shift && !alt && isKey("g", "KeyG")) return "explorer.vcs";
  if (ctrl && !alt && !shift && isKey("p", "KeyP")) return "app.quick_open";
  if (ctrl && shift && !alt && isKey("p", "KeyP")) return "app.command_palette";
  if (ctrl && !alt && !shift && (code === "Comma" || k === ",")) return "app.settings";
  if ((alt && !ctrl && !shift && (code === "Comma" || k === ",")) || (ctrl && !alt && (k === "?" || (shift && code === "Slash")))) {
    return "app.help";
  }

  // --- Zoom ---
  if (ctrl && !alt && (code === "Equal" || k === "+" || k === "=")) return "app.zoom_in";
  if (ctrl && !alt && (code === "Minus" || k === "-")) return "app.zoom_out";
  if (ctrl && !alt && !shift && (code === "Digit0" || k === "0")) return "app.zoom_reset";

  return null;
}

export function isGlobalShortcut(e: KeyboardEvent): boolean {
  if (matchShortcut(e) !== null) return true;
  const chord = eventToChord(e);
  return extensions.listShortcuts().some((s) => s.chord === chord);
}

let activeHelpClose: (() => void) | null = null;

export function toggleShortcutsModal() {
  if (activeHelpClose) {
    activeHelpClose();
    return;
  }

  const { modal, close } = openModal("shortcuts-modal", "Keyboard Shortcuts (Herdr Keymap)", {
    onClose: () => {
      activeHelpClose = null;
    },
    capture: false,
  });
  activeHelpClose = close;

  const groups: Array<{ title: string; rows: Array<[string, string]> }> = [
    {
      title: "Spaces",
      rows: [
        ["Alt + 1..9", "Select space 1–9"],
        ["Ctrl + Shift + PgUp / PgDn", "Previous / Next space"],
        ["Ctrl + Shift + N", "New space"],
        ["Shift + F2", "Rename active space"],
      ],
    },
    {
      title: "Views (Tabs)",
      rows: [
        ["Ctrl + Tab", "Toggle last View (MRU)"],
        ["Ctrl + 1..9", "Select View 1–9"],
        ["Alt + [ / ]  or  Ctrl + PgUp / PgDn", "Previous / Next View"],
        ["Ctrl + Shift + T", "New View"],
        ["Ctrl + Shift + W", "Close View"],
        ["F2", "Rename active View"],
      ],
    },
    {
      title: "2D Panes",
      rows: [
        ["Ctrl + Shift + Arrows", "Smart navigate: document tab (←/→), then adjacent pane, else View (←/→) or Space (↑/↓)"],
        ["Alt + H / J / K / L", "Move focus to adjacent pane"],
        ["Alt + Shift + H / J / K / L  or  Arrows", "Swap pane left / down / up / right"],
        ["Ctrl + Shift + O", "Split right (new shell)"],
        ["Ctrl + Shift + E", "Split down (new shell)"],
        ["Ctrl + Shift + X", "Close active pane"],
        ["Ctrl + W (document pane)", "Close the current tab"],
        ["Ctrl + Shift + Z", "Toggle zoom active pane"],
        ["Alt + G", "Snap panes to Auto Grid"],
        ["Alt + M", "Snap panes to Main + Stack"],
        ["Alt + =", "Equalize pane sizes"],
        ["Shift + Wheel (Scrolling Columns)", "Scroll the columns sideways"],
        ["Drag pane header", "Snap left / right / top / bottom / swap"],
        ["+ / - / 0 / 1 (image)", "Zoom in / out / fit / actual size; Ctrl + Wheel zooms, drag moves"],
      ],
    },
    {
      title: "Agents, Explorer & App",
      rows: [
        ["Alt + Up / Down", "Cycle live agents"],
        ["Ctrl + Shift + B", "Toggle Spaces sidebar"],
        ["Alt + E  /  Ctrl + Shift + F  /  Ctrl + Shift + G", "Toggle Files / Search / Changes"],
        ["Ctrl + P", "Quick Open files, views & spaces"],
        ["Ctrl + Shift + P", "Command Palette (>)"],
        ["Ctrl + + / - / 0", "Zoom UI in / out / reset"],
        ["Ctrl + Shift + C / V", "Terminal copy / paste"],
        ["Alt + F", "Find inside active terminal"],
        ["Ctrl + ,", "Open Settings & Extensions"],
        ["F5  or  Ctrl + Shift + R", "Reload Sash UI"],
        ["Alt + ,  or  Ctrl + ?", "Show this help"],
      ],
    },
  ];

  const extShortcuts = extensions.listShortcuts();
  if (extShortcuts.length > 0) {
    groups.push({
      title: "Extensions",
      rows: extShortcuts.map((s) => [s.chord.toUpperCase().replace(/\+/g, " + "), s.description]),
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

/** The text area of a Monaco editor, not its find or rename input. */
function isEditorBody(el: HTMLElement | null): boolean {
  return Boolean(el?.closest(".monaco-editor")) && !el?.closest(".find-widget, .monaco-inputbox, .rename-box");
}

/** True for a text field that must not lose the keyboard. Terminals and editors are panes: focus may leave them. */
export function isTextField(el: HTMLElement | null): boolean {
  if (!el || el.classList.contains("xterm-helper-textarea") || isEditorBody(el)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || Boolean(el.isContentEditable);
}

/**
 * Ctrl+W closes the current tab of the active document pane. Only there: in a terminal the key deletes
 * a word, so it is not part of `matchShortcut`. Vim keeps it for its window commands. True when handled.
 */
export function closeDocTabOnKey(e: KeyboardEvent): boolean {
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.key.toLowerCase() !== "w") return false;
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

export function installShortcuts(actions: ShortcutActions) {
  const cycleAgent = (delta: number) => {
    const liveAgents = store.state.terminals.filter((t) => t.state === "live" && isAgentTerminal(t));
    if (liveAgents.length === 0) return;
    const view = store.activeView();
    const curPane = view?.activePaneId ? view.panes[view.activePaneId] : null;
    const curAddr = curPane?.type === "terminal" ? curPane.address : null;
    const idx = liveAgents.findIndex((a) => a.address === curAddr);
    const next = liveAgents[(idx + delta + liveAgents.length) % liveAgents.length];
    if (next) actions.onOpenAgent(next);
  };

  const onKeydown = (e: KeyboardEvent) => {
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
      if (inTextField && !isPaletteCmd && cmd !== "app.reload") {
        return;
      }

      // The editor keeps Redo and Rename Symbol. Ctrl+Shift+Arrow moves between panes everywhere.
      if (isEditorBody(target) && (cmd === "pane.zoom" || cmd === "view.rename")) return;

      if (!cmd) {
        if (inModal || inTextField) return;
        const chord = eventToChord(e);
        const extHit = extensions.listShortcuts().find((s) => s.chord === chord);
        if (!extHit) return;
        e.preventDefault();
        e.stopPropagation();
        extHit.handler();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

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
      } else if (cmd === "view.last") {
        store.toggleLastView();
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
      } else if (cmd === "pane.split:right") {
        actions.onSplitPane("row");
      } else if (cmd === "pane.split:down") {
        actions.onSplitPane("col");
      } else if (cmd === "pane.close") {
        actions.onClosePane();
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
        store.toggleExplorer("search");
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
      }
  };
  window.addEventListener("keydown", onKeydown, { capture: true });
  return () => window.removeEventListener("keydown", onKeydown, { capture: true });
}
