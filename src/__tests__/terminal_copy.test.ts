import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, hooks } = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => ({})),
  hooks: {} as { osc: (data: string) => boolean; data: (data: string) => void },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    buffer = { active: { baseY: 0, viewportY: 0, type: "normal", getLine: () => null } };
    parser = {
      registerOscHandler: (id: number, cb: (data: string) => boolean) => {
        if (id === 52) hooks.osc = cb;
        return { dispose() {} };
      },
    };
    open() {}
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {}
    onData(cb: (data: string) => void) {
      hooks.data = cb;
      return { dispose() {} };
    }
    onScroll = () => ({ dispose() {} });
    scrollToBottom() {}
    write() {}
    writeln() {}
    refresh() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));

import { getPanePlugin, type PaneInstance } from "../panes/registry";
import { registerTerminalPane } from "../panes/terminal";

const copied = () => invoke.mock.calls.filter((c) => c[0] === "clipboard_write").map((c) => (c[1] as { text: string }).text);
const HELLO = "c;aMOpbGxvIOKGkg=="; // "héllo →"

describe("a terminal that ended while Sash was closed", () => {
  it("does not retry, and Enter starts it again", async () => {
    vi.useFakeTimers();
    invoke.mockClear();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "pty_open") throw "t49 has finished";
      return {};
    });
    const restartSelf = vi.fn();
    registerTerminalPane();
    const pane = getPanePlugin("terminal")!.mount(
      document.body.appendChild(document.createElement("div")),
      { id: "p9", type: "terminal", title: "t", props: { address: "t49", isAgent: true } },
      { viewId: "v", openPdf() {}, openFile() {}, closeSelf() {}, restartSelf } as never,
    ) as PaneInstance;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke.mock.calls.filter((c) => c[0] === "pty_open")).toHaveLength(1);
    hooks.data("x");
    expect(restartSelf).not.toHaveBeenCalled();
    hooks.data("\r");
    expect(restartSelf).toHaveBeenCalledTimes(1);
    pane.dispose();
    invoke.mockImplementation(async () => ({}));
    vi.useRealTimers();
    document.body.innerHTML = "";
  });
});

describe("copy requested by the program in a terminal (OSC 52)", () => {
  let pane: PaneInstance;
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
    registerTerminalPane();
    pane = getPanePlugin("terminal")!.mount(
      document.body.appendChild(document.createElement("div")),
      { id: "p1", type: "terminal", title: "t", props: { address: "t1", isAgent: true } },
      { viewId: "v", openPdf() {}, openFile() {}, closeSelf() {} } as never,
    ) as PaneInstance;
  });
  afterEach(() => {
    pane.dispose();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("copies after a mouse selection or a key", () => {
    hooks.data("\x1b[<0;60;3m");
    hooks.osc(HELLO);
    vi.advanceTimersByTime(60_000);
    hooks.data("\r");
    hooks.osc(HELLO);
    expect(copied()).toEqual(["héllo →", "héllo →"]);
  });

  it("ignores background output, mouse moves and focus reports", () => {
    hooks.osc(HELLO);
    hooks.data("\x1b[<35;10;3M");
    hooks.data("\x1b[I");
    hooks.osc(HELLO);
    hooks.data("x");
    vi.advanceTimersByTime(6000);
    hooks.osc(HELLO);
    expect(copied()).toEqual([]);
  });

  it("never answers a clipboard read and ignores bad data", () => {
    hooks.data("x");
    invoke.mockClear();
    for (const d of ["c;?", "c;", "c;%%%"]) expect(hooks.osc(d)).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });
});
