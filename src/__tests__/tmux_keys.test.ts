import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let conf: string | null = null;
let answer: (name: string) => void = () => {};
let fail: (why: string) => void = () => {};
const asked: string[] = [];
const written: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, string>) => {
    if (cmd === "tmux_conf") return conf;
    if (cmd === "pty_write") written.push(`${args.id}:${atob(args.data ?? args.dataB64 ?? args.b64 ?? "")}`);
    if (cmd === "hc_foreground") {
      asked.push(args.address);
      return new Promise((ok, no) => {
        answer = ok;
        fail = no;
      });
    }
    return null;
  }),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { settings } from "../settings";
import { store } from "../store";
import { installShortcuts, toggleShortcutsModal } from "../ui/shortcuts";
import { keyBytes, parseTmuxPrefix, setTmuxKeys, startTmuxKeys, tmuxPrefixLabel } from "../ui/tmux_keys";

const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const prefix = (more: KeyboardEventInit = {}) => press({ code: "KeyB", key: "b", ctrlKey: true, ...more });
const flush = () => new Promise((r) => setTimeout(r, 0));

const actions = () => ({
  onNewSpace: vi.fn(), onNewView: vi.fn(), onNewPane: vi.fn(), onCloseView: vi.fn(), onUndoClose: vi.fn(), onClosePane: vi.fn(),
  onSplitPane: vi.fn(), onOpenAgent: vi.fn(), isUnseen: () => false, onOpenSettings: vi.fn(), onQuickOpen: vi.fn(),
});

describe("tmux.conf", () => {
  it("gives the prefix as a chord", () => {
    expect(parseTmuxPrefix("unbind C-b\nset -g prefix C-Space # my prefix\nbind C-Space send-prefix")).toBe("ctrl+space");
    expect(parseTmuxPrefix("set-option -g prefix C-a")).toBe("ctrl+a");
    expect(parseTmuxPrefix("set -g prefix 'M-a'\n# set -g prefix C-x\nset -g prefix2 C-z")).toBe("alt+a");
    expect(parseTmuxPrefix("set -g prefix C-a\nset -g prefix C-s")).toBe("ctrl+s");
    expect(parseTmuxPrefix("set -g prefix F12")).toBe("f12");
    expect(parseTmuxPrefix("set -g prefix ^A")).toBe("ctrl+a");
  });
  it("gives nothing without a prefix, or for a key that is needed for typing", () => {
    expect(parseTmuxPrefix("set -g mouse on")).toBeNull();
    expect(parseTmuxPrefix("set -g prefix `")).toBeNull();
  });
});

describe("keyBytes", () => {
  it("writes keys as a terminal does", () => {
    const k = (i: KeyboardEventInit) => keyBytes(new KeyboardEvent("keydown", i));
    expect(k({ code: "KeyB", key: "b", ctrlKey: true })).toBe("\x02");
    expect(k({ code: "Space", key: " ", ctrlKey: true })).toBe("\0");
    expect(k({ code: "Digit5", key: "%", shiftKey: true })).toBe("%");
    expect(k({ code: "KeyA", key: "a", altKey: true })).toBe("\x1ba");
    expect(k({ code: "ArrowUp", key: "ArrowUp" })).toBe("\x1b[A");
    expect(k({ code: "ArrowUp", key: "ArrowUp", ctrlKey: true })).toBe("\x1b[1;5A");
    expect(k({ code: "F5", key: "F5" })).toBe("\x1b[15~");
    expect(k({ code: "ShiftLeft", key: "Shift" })).toBe("");
  });
});

describe("tmux keys", () => {
  let a: ReturnType<typeof actions>;
  let cleanup: () => void;
  const terminal = () => {
    const v = store.activeView()!;
    const id = "pane_tmux";
    v.panes[id] = { id, type: "terminal", title: "sh", address: "t1", machine: null, cwd: "/", isAgent: false };
    v.root = { kind: "leaf", paneId: id };
    v.activePaneId = id;
    return id;
  };

  beforeEach(async () => {
    conf = null;
    asked.length = written.length = 0;
    const v = store.activeView()!;
    v.panes = {};
    v.root = null;
    v.activePaneId = null;
    a = actions();
    cleanup = installShortcuts(a);
    await setTmuxKeys(true);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    settings.update({ tmuxKeys: null });
    document.body.innerHTML = "";
  });

  it("outside a terminal, the prefix and a key run a command at once", () => {
    expect(prefix().defaultPrevented).toBe(true);
    press({ code: "ShiftLeft", key: "Shift", shiftKey: true }); // on the way to %
    expect(press({ code: "Digit5", key: "%", shiftKey: true }).defaultPrevented).toBe(true);
    expect(a.onSplitPane).toHaveBeenCalledWith("row");
    prefix();
    press({ code: "KeyS", key: "s" });
    expect(a.onQuickOpen).toHaveBeenCalledWith("@");
    // One key per prefix; an unknown key does nothing.
    expect(press({ code: "KeyC", key: "c" }).defaultPrevented).toBe(false);
    prefix();
    expect(press({ code: "KeyY", key: "y" }).defaultPrevented).toBe(true);
    press({ code: "KeyC", key: "c" });
    expect(a.onNewView).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("is off by default and leaves the prefix alone", () => {
    settings.update({ tmuxKeys: null });
    expect(prefix().defaultPrevented).toBe(false);
  });

  it("in a shell, the keys that waited for the answer run in Sash", async () => {
    terminal();
    prefix();
    press({ code: "KeyX", key: "x" });
    expect(a.onClosePane).not.toHaveBeenCalled();
    answer("zsh");
    await flush();
    expect(asked).toEqual(["t1"]);
    expect(a.onClosePane).toHaveBeenCalledOnce();
    expect(written).toEqual([]);
    // The answer may also come before the key.
    prefix();
    answer("zsh");
    await flush();
    press({ code: "KeyC", key: "c" });
    expect(a.onNewView).toHaveBeenCalledOnce();
  });

  it("where tmux runs, tmux gets the prefix and the keys, in order", async () => {
    const id = terminal();
    prefix();
    press({ code: "KeyX", key: "x" });
    press({ code: "KeyY", key: "y" });
    answer("tmux: client");
    await flush();
    expect(written).toEqual([`${id}:\x02xy`]);
    expect(a.onClosePane).not.toHaveBeenCalled();
    expect(press({ code: "KeyC", key: "c" }).defaultPrevented).toBe(false);
  });

  it("without an answer the keys go to the terminal, so no pane closes by mistake", async () => {
    const id = terminal();
    prefix();
    press({ code: "KeyX", key: "x" });
    fail("machine is gone");
    await flush();
    expect(written).toEqual([`${id}:\x02x`]);
    vi.useFakeTimers();
    prefix();
    press({ code: "KeyX", key: "x" });
    await vi.advanceTimersByTimeAsync(1100);
    vi.useRealTimers();
    await flush();
    expect(written).toHaveLength(2);
    expect(a.onClosePane).not.toHaveBeenCalled();
  });

  it("the prefix twice sends it once; a held key does not count as twice", async () => {
    const id = terminal();
    prefix();
    prefix({ repeat: true });
    answer("ssh");
    await flush();
    prefix({ repeat: true });
    expect(written).toEqual([]);
    prefix();
    await flush();
    expect(written).toEqual([`${id}:\x02`]);
    // Typed fast: the key after the second prefix goes to the program too.
    prefix();
    prefix();
    press({ code: "KeyC", key: "c" });
    answer("ssh");
    await flush();
    expect(written.slice(1)).toEqual([`${id}:\x02`, `${id}:c`]);
    expect(a.onNewView).not.toHaveBeenCalled();
  });

  it("keeps out of text fields and dialogs, and a normal shortcut still works after the prefix", () => {
    const input = document.body.appendChild(document.createElement("input"));
    expect(press({ code: "KeyB", key: "b", ctrlKey: true }, input).defaultPrevented).toBe(false);
    prefix();
    press({ code: "KeyO", key: "O", ctrlKey: true, shiftKey: true });
    expect(a.onSplitPane).toHaveBeenCalledWith("row");
    prefix();
    window.dispatchEvent(new Event("pointerdown")); // a click ends it
    expect(press({ code: "KeyC", key: "c" }).defaultPrevented).toBe(false);
  });

  it("the shortcuts page lists the keys with the user's prefix", async () => {
    conf = "set -g prefix C-Space";
    await setTmuxKeys(true);
    expect(tmuxPrefixLabel()).toBe("Ctrl+Space");
    toggleShortcutsModal();
    expect(document.body.textContent).toContain("tmux keys: Ctrl+Space, then");
    toggleShortcutsModal();
  });

  it("asks once, and only with a tmux.conf", async () => {
    settings.update({ tmuxKeys: null });
    await startTmuxKeys();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
    expect(settings.value.tmuxKeys).toBeNull();
    conf = "set -g prefix C-a";
    const start = startTmuxKeys();
    await flush();
    const no = [...document.querySelectorAll<HTMLButtonElement>(".modal-backdrop button")].find((b) => b.textContent === "No")!;
    no.click();
    await start;
    expect(settings.value.tmuxKeys).toBe(false);
    await startTmuxKeys();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });
});
