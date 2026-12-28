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
  onNewView: vi.fn(),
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
    const o = parseKeysJson(JSON.stringify({ "pane.close": ["Ctrl+Shift+Q"], "view.new": [], "no.such": ["f1"], "pane.zoom": "alt+z", "space.new": 7 }));
    expect(o).toEqual({ "pane.close": ["ctrl+shift+q"], "view.new": [], "pane.zoom": ["alt+z"] });
    setOverrides(o);
    expect(commandForChord("ctrl+shift+q")).toBe("pane.close");
    expect(commandForChord("ctrl+shift+x")).toBeNull();
    expect(commandForChord("ctrl+shift+t")).toBeNull();
    expect(keyLabel("pane.close")).toBe("Ctrl+Shift+Q");
    expect(keyLabel("view.new")).toBe("");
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
  it("steps through the Views of the Space, last used first, until Ctrl is released", () => {
    const cleanup = installShortcuts(actions());
    const other = store.addSpace("birch", null, "/home/dev/birch");
    const sp = store.addSpace("atlas", null, "/home/dev/atlas");
    store.selectSpace(other.id);
    store.selectSpace(sp.id);
    const a = store.activeView()!.id;
    const [b, c] = [store.createView(sp.id).id, store.createView(sp.id).id]; // used last: c, b, a
    const tab = (shiftKey = false) => press({ code: "Tab", key: "Tab", ctrlKey: true, shiftKey });
    const release = () => window.dispatchEvent(new KeyboardEvent("keyup", { code: "ControlLeft", key: "Control", ctrlKey: true }));
    const now = () => store.state.activeViewId;

    tab();
    expect(now()).toBe(b);
    tab();
    expect(now()).toBe(a); // goes on to an older one
    tab(true);
    expect(now()).toBe(b);
    tab();
    release(); // chosen: a
    tab();
    expect(now()).toBe(c); // back to the one before
    release();
    tab();
    expect(now()).toBe(a);
    tab();
    tab();
    expect(now()).toBe(c); // round again, never into the other Space
    release();
    cleanup();
  });

  it("steps through the tabs of a pane that has several, and leaves the Views alone", () => {
    const sp = store.addSpace("cedar", null, "/home/dev/cedar");
    store.selectSpace(sp.id);
    store.createView(sp.id);
    const cleanup = installShortcuts(actions());
    for (const f of ["a.ts", "b.ts", "c.pdf"]) store.openDoc({ kind: "editor", title: f, path: `/home/dev/${f}`, machine: null });
    const v = store.activeView()!;
    const shown = () => {
      const p = v.panes[v.activePaneId!];
      return p.type === "docs" && p.docs.find((d) => d.id === p.activeDocId)?.title;
    };
    const tab = (shiftKey = false) => press({ code: "Tab", key: "Tab", ctrlKey: true, shiftKey });
    const release = () => window.dispatchEvent(new KeyboardEvent("keyup", { code: "ControlLeft", key: "Control", ctrlKey: true }));
    const seen = [shown()];
    for (const step of [tab, tab, tab, () => tab(true), release, tab, release, tab]) {
      step();
      seen.push(shown());
    }
    // Held: c, b, a, round to c, back to a. Then one press goes to the one before, and back.
    expect(seen).toEqual(["c.pdf", "b.ts", "a.ts", "c.pdf", "a.ts", "a.ts", "c.pdf", "c.pdf", "a.ts"]);
    expect(store.activeView()).toBe(v);
    release();

    // A file on show in a pane that nobody clicked counts as seen: from a new file, one press goes back to it.
    store.openTerminalPane({ title: "shell", address: "t1", machine: null, cwd: null, isAgent: false });
    const docs = Object.values(v.panes).find((p) => p.type === "docs")!;
    if (docs.type === "docs") docs.docs.push({ id: "new", kind: "editor", title: "d.ts", path: "/home/dev/d.ts", machine: null });
    cleanup();
    const again = installShortcuts(actions()); // as after a restart
    store.selectDoc(v.id, docs.id, "new");
    tab();
    expect(shown()).toBe("a.ts");
    release();
    again();
  });
});
