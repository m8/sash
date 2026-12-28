import { afterEach, describe, expect, it, vi } from "vitest";

const saved: Record<string, string> = {};
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: { name?: string; content?: string }) => {
    if (cmd === "workbench_save_file" && args.name) saved[args.name] = args.content ?? "";
    if (cmd === "workbench_load_file") return saved[args.name ?? ""] ?? null;
    return {};
  }),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import {
  chordLabel,
  chordOf,
  commandForChord,
  conflictsOf,
  keyLabel,
  keysOf,
  KEY_COMMANDS,
  loadKeys,
  normalizeChord,
  parseKeysJson,
  setKeys,
  setOverrides,
} from "../ui/keymap";
import type { HcTerminal } from "../api";
import { store } from "../store";
import { installShortcuts, nextAgent } from "../ui/shortcuts";
import { toggleSettingsModal } from "../ui/settings_modal";

const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};

const actions = () => ({
  onNewSpace: vi.fn(),
  onNewView: vi.fn(), onNewPane: vi.fn(),
  onCloseView: vi.fn(),
  onUndoClose: vi.fn(),
  onClosePane: vi.fn(),
  onNewTab: vi.fn(), onSplitPane: vi.fn(),
  onOpenAgent: vi.fn(),
  isUnseen: () => false,
  onOpenSettings: vi.fn(),
});

afterEach(() => {
  setOverrides({});
  for (const k of Object.keys(saved)) delete saved[k];
  document.body.innerHTML = "";
});

describe("key map", () => {
  it("names a key press by its place on the keyboard", () => {
    expect(chordOf(new KeyboardEvent("keydown", { code: "KeyX", key: "X", ctrlKey: true, shiftKey: true }))).toBe("ctrl+shift+x");
    expect(chordOf(new KeyboardEvent("keydown", { code: "ArrowLeft", key: "ArrowLeft", altKey: true }))).toBe("alt+left");
    expect(chordOf(new KeyboardEvent("keydown", { code: "Slash", key: "?", ctrlKey: true, shiftKey: true }))).toBe("ctrl+shift+/");
    expect(chordOf(new KeyboardEvent("keydown", { code: "F2", key: "F2" }))).toBe("f2");
    expect(chordOf(new KeyboardEvent("keydown", { code: "ShiftLeft", key: "Shift", shiftKey: true }))).toBe("");
  });

  it("writes a key in one form, whatever the order and the names in keys.json", () => {
    expect(normalizeChord("Shift+Ctrl+X")).toBe("ctrl+shift+x");
    expect(normalizeChord("cmd + ArrowLeft")).toBe("meta+left");
    expect(normalizeChord("ctrl++")).toBe("ctrl++");
    expect(chordLabel("ctrl+shift+pagedown")).toBe("Ctrl+Shift+PgDn");
  });

  it("every default key belongs to one command only", () => {
    const seen = new Map<string, string>();
    for (const c of KEY_COMMANDS) {
      for (const k of c.keys) {
        expect(seen.get(k), `${k} is used by ${seen.get(k)} and ${c.id}`).toBeUndefined();
        seen.set(k, c.id);
      }
    }
  });

  it("keys.json replaces the keys of the commands it names and skips what it does not know", () => {
    const o = parseKeysJson(JSON.stringify({ "pane.close": ["Ctrl+Shift+Q"], "pane.new": [], "no.such": ["f1"], "pane.zoom": "alt+z", "space.new": 7 }));
    expect(o).toEqual({ "pane.close": ["ctrl+shift+q"], "pane.new": [], "pane.zoom": ["alt+z"] });
    setOverrides(o);
    expect(commandForChord("ctrl+shift+q")).toBe("pane.close");
    expect(commandForChord("ctrl+shift+x")).toBeNull();
    expect(commandForChord("ctrl+shift+t")).toBeNull();
    expect(keyLabel("pane.close")).toBe("Ctrl+Shift+Q");
    expect(keyLabel("pane.new")).toBe("");
  });

  it("Ctrl+Shift+T opens a pane in the open View, not a new View", () => {
    const a = actions();
    const cleanup = installShortcuts(a);
    press({ code: "KeyT", key: "T", ctrlKey: true, shiftKey: true });
    expect(a.onNewPane).toHaveBeenCalledOnce();
    expect(a.onNewView).not.toHaveBeenCalled();
    cleanup();
  });

  it("a broken keys.json keeps the default keys and reports the error", async () => {
    saved["keys.json"] = "{ not json";
    const err = await loadKeys();
    expect(err).toMatch(/keys\.json/);
    expect(commandForChord("ctrl+shift+x")).toBe("pane.close");
  });

  it("a changed key runs the command, and the old key no longer does", () => {
    const a = actions();
    const cleanup = installShortcuts(a);
    try {
      setKeys("pane.close", ["ctrl+alt+k"]);
      press({ code: "KeyX", key: "X", ctrlKey: true, shiftKey: true });
      expect(a.onClosePane).not.toHaveBeenCalled();
      press({ code: "KeyK", key: "k", ctrlKey: true, altKey: true });
      expect(a.onClosePane).toHaveBeenCalledTimes(1);
      expect(JSON.parse(saved["keys.json"])).toEqual({ "pane.close": ["ctrl+alt+k"] });
      // The default keys again: the entry leaves keys.json.
      setKeys("pane.close", ["ctrl+shift+x"]);
      expect(JSON.parse(saved["keys.json"])).toEqual({});
    } finally {
      cleanup();
    }
  });

  it("conflicts name the other command", () => {
    setOverrides({ "view.new": ["ctrl+shift+x"] });
    expect(conflictsOf("ctrl+shift+x", "pane.close")).toEqual(["view.new"]);
  });
});

describe("Settings, Keys", () => {
  const openKeys = () => {
    toggleSettingsModal("keys");
    return document.querySelector(".settings-modal") as HTMLElement;
  };
  const rowOf = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".key-row")].find((r) => r.querySelector(".set-label")?.textContent === name)!;

  it("lists the commands with their keys, and the search narrows the list", () => {
    const modal = openKeys();
    expect(rowOf("Close Pane").querySelector(".key-chip")!.textContent).toBe("Ctrl+Shift+X");
    const search = modal.querySelector<HTMLInputElement>(".key-search")!;
    search.value = "zoom pane";
    search.dispatchEvent(new Event("input"));
    expect([...modal.querySelectorAll(".key-row .set-label")].map((l) => l.textContent)).toEqual(["Zoom Pane"]);
    toggleSettingsModal();
  });

  it("+ records the next key, and no shortcut runs meanwhile", () => {
    const a = actions();
    const cleanup = installShortcuts(a);
    try {
      openKeys();
      rowOf("Close Pane").querySelectorAll<HTMLButtonElement>(".icon-btn")[0].click();
      expect(rowOf("Close Pane").querySelector(".key-chip.recording")).not.toBeNull();
      press({ code: "ControlLeft", key: "Control", ctrlKey: true }); // a modifier alone waits
      press({ code: "KeyO", key: "O", ctrlKey: true, shiftKey: true }); // Split Right, but now recorded
      expect(a.onSplitPane).not.toHaveBeenCalled();
      expect(keysOf("pane.close")).toEqual(["ctrl+shift+x", "ctrl+shift+o"]);
      const chips = [...rowOf("Close Pane").querySelectorAll(".key-chip")];
      expect(chips.map((c) => c.textContent)).toEqual(["Ctrl+Shift+X", "Ctrl+Shift+O"]);
      expect(chips[1].classList.contains("conflict")).toBe(true);
      // × removes a key, ↺ brings back the default.
      chips[0].querySelector<HTMLButtonElement>(".key-chip-del")!.click();
      expect(keysOf("pane.close")).toEqual(["ctrl+shift+o"]);
      rowOf("Close Pane").querySelectorAll<HTMLButtonElement>(".icon-btn")[1].click();
      expect(keysOf("pane.close")).toEqual(["ctrl+shift+x"]);
      // Esc during a recording cancels it and keeps Settings open.
      rowOf("Zoom Pane").querySelectorAll<HTMLButtonElement>(".icon-btn")[0].click();
      press({ code: "Escape", key: "Escape" });
      expect(document.querySelector(".settings-modal")).not.toBeNull();
      expect(keysOf("pane.zoom")).toEqual(["ctrl+shift+z"]);
      toggleSettingsModal();
      press({ code: "KeyO", key: "O", ctrlKey: true, shiftKey: true });
      expect(a.onSplitPane).toHaveBeenCalledWith("row");
    } finally {
      cleanup();
    }
  });
});

describe("Next Agent", () => {
  const agent = (address: string, status: string, turn = 1) => ({ address, state: "live", status, turn }) as HcTerminal;
  it("goes to a waiting agent, then to a finished one, and an agent left waiting does not block the way", () => {
    const list = [agent("a", "working"), agent("b", "idle"), agent("c", "done"), agent("d", "blocked")];
    const unseen = new Set(["c"]);
    const visited = new Map<string, string>();
    let at = "a";
    const go = () => {
      at = nextAgent(list, at, (t) => unseen.has(t.address), visited)!.address;
      unseen.delete(at);
      return at;
    };
    expect([go(), go(), go(), go(), go()]).toEqual(["d", "c", "d", "a", "b"]);
    list[3] = agent("d", "blocked", 2); // it asks something new
    expect(go()).toBe("d");
  });
  it("stays silent without agents and starts anywhere", () => {
    expect(nextAgent([], null, () => false, new Map())).toBeUndefined();
    expect(nextAgent([agent("a", "idle")], null, () => false, new Map())?.address).toBe("a");
  });
});

describe("Ctrl+Tab", () => {
  const tab = (shiftKey = false) => press({ code: "Tab", key: "Tab", ctrlKey: true, shiftKey });
  // WebKitGTK still counts the released key as held.
  const release = () => window.dispatchEvent(new KeyboardEvent("keyup", { code: "ControlLeft", key: "Control", ctrlKey: true }));
  const open = (f: string) => store.openDoc({ kind: "editor", title: f, path: `/home/dev/${f}`, machine: null });
  const rows = () => [...document.querySelectorAll(".recent-row")].map((r) => r.textContent);
  const shown = () => {
    const v = store.activeView()!;
    const p = Object.values(v.panes).find((x) => x.type === "docs");
    const sp = store.state.spaces.find((x) => x.id === v.spaceId)!.name;
    return `${sp}/${p?.type === "docs" ? p.docs.find((d) => d.id === p.activeDocId)?.title : ""}`;
  };

  it("goes back to the place used before: a file of the pane, or another Space", () => {
    vi.useFakeTimers();
    store.state.views = [];
    store.state.mruViews = [];
    const notes = store.addSpace("notes", null, "/home/dev/notes");
    store.selectSpace(notes.id);
    open("n.ts");
    notes.memory = true; // not in the sidebar, so not in the list
    const birch = store.addSpace("birch", null, "/home/dev/birch");
    store.selectSpace(birch.id);
    open("x.ts");
    const atlas = store.addSpace("atlas", null, "/home/dev/atlas");
    store.selectSpace(atlas.id);
    open("a.ts");
    open("b.ts");
    store.openTerminalPane({ title: "shell", address: "t1", machine: null, cwd: null, isAgent: false });
    const cleanup = installShortcuts(actions());

    tab(); // nothing was used since the start: first the other file here
    release();
    expect(shown()).toBe("atlas/a.ts");
    tab();
    release();
    expect(shown()).toBe("atlas/b.ts"); // one press goes back

    store.selectSpace(birch.id);
    tab();
    release();
    expect(shown()).toBe("atlas/b.ts"); // back to the other Space
    tab();
    release();
    expect(shown()).toBe("birch/x.ts");
    tab();
    release();

    // Held: the list. The terminal beside the file is on the screen already, so it is not in it.
    tab();
    expect(rows()).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(rows()).toEqual(["b.tsatlas", "x.tsbirch", "a.tsatlas"]);
    expect(shown()).toBe("atlas/b.ts"); // nothing changes until the key is released
    tab();
    expect(document.querySelector(".recent-row.active")?.textContent).toBe("a.tsatlas");
    tab(true);
    press({ code: "Escape", key: "Escape", ctrlKey: true });
    release();
    expect(shown()).toBe("atlas/b.ts"); // Escape stays
    expect(rows()).toEqual([]);
    tab(true);
    release();
    expect(shown()).toBe("atlas/a.ts"); // backwards: the last one of the list

    const key = (k: string) => press({ code: k, key: k, ctrlKey: true });
    tab();
    const second = () => document.querySelector(".recent-row.active")?.textContent;
    vi.advanceTimersByTime(200);
    expect(second()).toBe("b.tsatlas");
    key("ArrowDown");
    expect(second()).toBe("x.tsbirch");
    key("ArrowUp");
    key("ArrowDown");
    key("Enter");
    expect(shown()).toBe("birch/x.ts");
    expect(rows()).toEqual([]);
    release();
    expect(shown()).toBe("birch/x.ts");
    cleanup();
    vi.useRealTimers();
  });
});
