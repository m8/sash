import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLeakTracker } from "./leak_tracker";

// Mock Tauri IPC + event APIs before importing app modules
const invokeMock = vi.fn(async (..._args: unknown[]) => ({}));
const eventListeners = new Map<string, (ev: { payload: unknown }) => void>();
const listenMock = vi.fn(async (event: string, cb: (ev: { payload: unknown }) => void) => {
  eventListeners.set(event, cb);
  return () => {
    eventListeners.delete(event);
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: (ev: { payload: unknown }) => void) => listenMock(event, cb),
}));

// Lightweight xterm mock so terminal pane lifecycle & rAF cancellation can be verified in happy-dom
const termInstances: Array<{ disposed: boolean; opened: boolean; term?: { rows: number } }> = [];
vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    element: HTMLElement | null = null;
    private disposed = false;
    constructor() {
      termInstances.push({ disposed: false, opened: false, term: this });
    }
    loadAddon() {}
    open(el: HTMLElement) {
      this.element = el;
      termInstances[termInstances.length - 1].opened = true;
    }
    parser = { registerOscHandler: () => ({ dispose: vi.fn() }) };
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose: vi.fn() };
    }
    onData() {
      return { dispose: vi.fn() };
    }
    onScroll() {
      return { dispose: vi.fn() };
    }
    scrollToBottom() {}
    scrollToLine() {}
    write() {}
    writeln() {}
    refresh() {}
    focus() {}
    getSelection() {
      return "";
    }
    clearSelection() {}
    dispose() {
      this.disposed = true;
      const last = termInstances[termInstances.length - 1];
      if (last) last.disposed = true;
    }
    get isDisposed() {
      return this.disposed;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    fit() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class MockWebLinksAddon {},
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class MockWebglAddon {
    onContextLoss() {}
  },
}));

// Lightweight pdfjs-dist mock so PDF pane timer, rAF, and doc.destroy() cleanup can be verified
const pdfDestroySpy = vi.fn();
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 2,
      destroy: pdfDestroySpy,
      getPage: vi.fn(async (n: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({
          width: (n === 1 ? 612 : 792) * scale,
          height: (n === 1 ? 792 : 612) * scale,
        }),
        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        getTextContent: async () => ({ items: [{ str: `page ${n}` }] }),
        getAnnotations: async () => [],
      })),
    }),
  })),
  TextLayer: class MockTextLayer {
    async render() {}
  },
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "mock-worker.mjs",
}));

import { api } from "../api";
import { logger } from "../log";
import { store } from "../store";
import { extensions } from "../extensions/sdk";
import { registerPdfPane } from "../extensions/builtins/pdf_viewer";
import { getPanePlugin, registerLazyPane, registerPane, unregisterPane } from "../panes/registry";
import { registerTerminalPane } from "../panes/terminal";
import { fuzzyScore, toggleQuickOpen } from "../ui/quick_open";
import { settings } from "../settings";
import { toggleSettingsModal } from "../ui/settings_modal";
import { isTextField } from "../ui/dom";
import { installShortcuts, toggleShortcutsModal } from "../ui/shortcuts";
import { openSpaceModal } from "../ui/space_modal";

describe("Resource, listener, timer & lifecycle leak prevention", () => {
  let tracker: ReturnType<typeof installLeakTracker>;

  beforeEach(() => {
    document.body.innerHTML = "";
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({});
    pdfDestroySpy.mockReset();
    termInstances.length = 0;
    tracker = installLeakTracker();
  });

  afterEach(() => {
    tracker.restore();
    document.body.innerHTML = "";
  });

  it("settings show six pages of preferences, and Diagnostics opens without the page list", () => {
    toggleSettingsModal();
    const pages = () => [...document.querySelectorAll(".settings-nav-item")].map((b) => b.textContent);
    expect(pages()).toEqual(["General", "Appearance", "Keys", "Machines", "Extensions", "Sash"]);
    expect(document.querySelector(".settings-nav-item.active")?.textContent).toBe("General");
    expect(document.querySelectorAll(".set-row").length).toBeLessThanOrEqual(6); // a page stays short
    toggleSettingsModal();
    toggleSettingsModal("diagnostics");
    expect(document.querySelector(".settings-modal")?.classList.contains("no-nav")).toBe(true);
    toggleSettingsModal("diagnostics");
  });

  it("a settings reset keeps what has no row: the memory folder and the explorer choices", () => {
    settings.update({ memoryDir: "/mem", explorerSort: "modified", showHiddenDefault: true, zoom: 1.2 });
    settings.reset();
    const v = settings.value;
    expect([v.memoryDir, v.explorerSort, v.showHiddenDefault, v.zoom]).toEqual(["/mem", "modified", true, 1]);
    settings.update({ memoryDir: "", explorerSort: "name", showHiddenDefault: false });
  });

  it("settings modal leaves 0 leaked listeners or backdrops across repeated open/toggle-close cycles", () => {
    for (let i = 0; i < 5; i++) {
      toggleSettingsModal("appearance");
      expect(document.querySelectorAll(".modal-backdrop").length).toBe(1);
      // Toggle again to close (previously leaked window keydown + store/ext subscriptions!)
      toggleSettingsModal("appearance");
      expect(document.querySelectorAll(".modal-backdrop").length).toBe(0);
    }
    expect(tracker.leakedListeners()).toEqual([]);
    expect(tracker.activeIntervals()).toBe(0);
  });

  it("shortcuts help modal leaves 0 leaked listeners across repeated toggle cycles", () => {
    for (let i = 0; i < 5; i++) {
      toggleShortcutsModal();
      expect(document.querySelectorAll(".modal-backdrop").length).toBe(1);
      toggleShortcutsModal();
      expect(document.querySelectorAll(".modal-backdrop").length).toBe(0);
    }
    expect(tracker.leakedListeners()).toEqual([]);
  });

  it("lazy pane cancels cleanly if disposed while async chunk is still loading", async () => {
    let resolveLoad!: () => void;
    const realMountSpy = vi.fn(() => ({ dispose: vi.fn() }));
    registerLazyPane("test-lazy", "Test Lazy", () =>
      new Promise<void>((r) => {
        resolveLoad = () => {
          registerPane({ type: "test-lazy", label: "Test Lazy", mount: realMountSpy });
          r();
        };
      }),
    );

    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = getPanePlugin("test-lazy")!.mount(
      host,
      { id: "lz1", type: "test-lazy", title: "Lazy", props: {} },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    expect(host.textContent).toContain("Loading Test Lazy");

    // Dispose before loader resolves — real mount must NEVER run!
    inst.dispose();
    expect(host.childElementCount).toBe(0);
    resolveLoad();
    await Promise.resolve();
    expect(realMountSpy).not.toHaveBeenCalled();
    unregisterPane("test-lazy");
  });

  it("space modal cleans up listeners and ignores late listDir resolution after close", async () => {
    let resolveList!: (entries: string[]) => void;
    const listSpy = vi.spyOn(api, "listDir").mockImplementation(
      () => new Promise<string[]>((r) => {
        resolveList = r;
      }),
    );

    openSpaceModal({
      homeDir: "/home/test",
      onSubmit: vi.fn(),
    });
    expect(document.querySelectorAll(".modal-backdrop").length).toBe(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelectorAll(".modal-backdrop").length).toBe(0);
    expect(tracker.leakedListeners()).toEqual([]);

    resolveList(["late-dir/"]);
    await Promise.resolve();
    expect(document.querySelectorAll(".modal-backdrop").length).toBe(0);
    listSpy.mockRestore();
  });

  it("terminal pane cancels openRaf when disposed before first frame (never calls ptyOpen after dispose)", async () => {
    const openSpy = vi.spyOn(api, "ptyOpen").mockResolvedValue(undefined);
    const closeSpy = vi.spyOn(api, "ptyClose").mockResolvedValue(undefined);

    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const inst = plugin.mount(
      host,
      { id: "t1", type: "terminal", title: "Shell", props: { address: "local/1", cwd: "/tmp" } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    expect(tracker.pendingRafs()).toBeGreaterThan(0);

    // Dispose immediately before requestAnimationFrame fires
    inst.dispose();
    expect(tracker.pendingRafs()).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Wait a tick to ensure no deferred ptyOpen runs
    await new Promise((r) => setTimeout(r, 30));
    expect(openSpy).not.toHaveBeenCalled();

    openSpy.mockRestore();
    closeSpy.mockRestore();
  });

  it("sends the size again when the pane was resized while the terminal was opening", async () => {
    let opened!: () => void;
    const openSpy = vi.spyOn(api, "ptyOpen").mockImplementation(() => new Promise<void>((r) => (opened = r)));
    const closeSpy = vi.spyOn(api, "ptyClose").mockResolvedValue(undefined);
    const resizeSpy = vi.spyOn(api, "ptyResize").mockResolvedValue(undefined);
    registerTerminalPane();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = getPanePlugin("terminal")!.mount(
      host,
      { id: "grow", type: "terminal", title: "Shell", props: { address: "t1", cwd: "/tmp" } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    await new Promise((r) => setTimeout(r, 35));
    expect(openSpy).toHaveBeenCalledTimes(1);
    termInstances[termInstances.length - 1].term!.rows = 60; // the window grows
    resizeSpy.mockClear(); // the backend dropped whatever came before this point
    opened();
    await new Promise((r) => setTimeout(r, 5));
    expect(resizeSpy).toHaveBeenCalledWith("grow", 80, 60);
    inst.dispose();
    host.remove();
    for (const s of [openSpy, closeSpy, resizeSpy]) s.mockRestore();
  });

  // Regression: renaming or removing a machine in Settings closed its open shells for good.
  it("a shell of a machine that left the list stays open", async () => {
    vi.spyOn(api, "ptyOpen").mockResolvedValue(undefined);
    vi.spyOn(api, "ptyClose").mockResolvedValue(undefined);
    const closeSelf = vi.fn();
    const other = { address: "t1", name: "x", state: "live" };
    store.setHcData([{ address: "devbox/7", name: "sh", state: "live" }, other], [{ name: "devbox", state: "connected" }]);
    registerTerminalPane();
    const inst = getPanePlugin("terminal")!.mount(
      document.body.appendChild(document.createElement("div")),
      { id: "t-gone", type: "terminal", title: "sh", props: { address: "devbox/7", machine: "devbox", cwd: "/work", isAgent: false } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf },
    );
    await new Promise((r) => setTimeout(r, 35));
    store.setHcData([other], []);
    eventListeners.get("pty-exit")?.({ payload: "t-gone" });
    expect(closeSelf).not.toHaveBeenCalled();
    store.setHcData([other], [{ name: "devbox", state: "connected" }]); // now it is known to have ended
    eventListeners.get("pty-exit")?.({ payload: "t-gone" });
    expect(closeSelf).toHaveBeenCalledTimes(1);
    inst.dispose();
  });

  it("remote hc terminal auto-reconnects when host transitions back to connected and cleans up on dispose", async () => {
    const openSpy = vi.spyOn(api, "ptyOpen").mockResolvedValue(undefined);
    const closeSpy = vi.spyOn(api, "ptyClose").mockResolvedValue(undefined);
    const closeSelf = vi.fn();

    store.setHcData(
      [{ address: "devbox/42", name: "agent", state: "live", cwd: "/work", agent: "agy", status: "working" }],
      [{ name: "devbox", state: "connected" }],
    );

    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const inst = plugin.mount(
      host,
      {
        id: "t-remote",
        type: "terminal",
        title: "Antigravity",
        props: { address: "devbox/42", machine: "devbox", cwd: "/work", isAgent: true },
      },
      { viewId: "v1", openPdf: vi.fn(), closeSelf },
    );

    // Wait for initial openRaf -> ptyOpen #1
    await new Promise((r) => setTimeout(r, 35));
    expect(openSpy).toHaveBeenCalledTimes(1);

    // Simulate network drop: host becomes unreachable and hc attach exits
    store.setHcData(
      [{ address: "devbox/42", name: "agent", state: "live", cwd: "/work", agent: "agy", status: "working" }],
      [{ name: "devbox", state: "disconnected" }],
    );
    eventListeners.get("pty-exit")?.({ payload: "t-remote" });
    expect(closeSelf).not.toHaveBeenCalled();

    // Host comes back online -> terminal immediately auto-reconnects (ptyOpen #2)!
    store.setHcData(
      [{ address: "devbox/42", name: "agent", state: "live", cwd: "/work", agent: "agy", status: "working" }],
      [{ name: "devbox", state: "connected" }],
    );
    await Promise.resolve();
    expect(openSpy).toHaveBeenCalledTimes(2);

    inst.dispose();
    store.setHcData([], []);
    expect(tracker.pendingRafs()).toBe(0);
    openSpy.mockRestore();
    closeSpy.mockRestore();
  });

  it("store clears machineAuthUrls automatically when machine becomes connected", () => {
    store.setMachineAuthUrl("devbox", "https://login.tailscale.com/a/test");
    expect(store.state.machineAuthUrls.devbox).toBe("https://login.tailscale.com/a/test");

    store.setHcData([], [{ name: "devbox", state: "connected" }]);
    expect(store.state.machineAuthUrls.devbox).toBeUndefined();
    store.setHcData([], []);
  });

  it("PDF pane cleans up poll interval, rAF, and destroys PDFDocumentProxy on dispose", async () => {
    const statSpy = vi.spyOn(api, "fileStat").mockResolvedValue("100:500");
    const bytesSpy = vi.spyOn(api, "fileReadBytes").mockResolvedValue(new Uint8Array([37, 80, 68, 70]));

    registerPdfPane();
    const plugin = getPanePlugin("pdf")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const inst = plugin.mount(
      host,
      { id: "pdf1", type: "pdf", title: "paper.pdf", props: { path: "/tmp/paper.pdf", machine: null } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );

    // Allow initial async loadPdf to settle
    await new Promise((r) => setTimeout(r, 40));
    expect(tracker.activeIntervals()).toBe(1);

    inst.dispose();
    expect(tracker.activeIntervals()).toBe(0);
    expect(tracker.pendingRafs()).toBe(0);
    expect(pdfDestroySpy).toHaveBeenCalledTimes(1);

    statSpy.mockRestore();
    bytesSpy.mockRestore();
  });

  it("closes the worker of a PDF that could not be read, such as one that LaTeX is still writing", async () => {
    vi.spyOn(api, "fileStat").mockResolvedValue("100:500");
    vi.spyOn(api, "fileReadBytes").mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const destroy = vi.fn(async () => {});
    const pdfjs = await import("pdfjs-dist");
    vi.mocked(pdfjs.getDocument).mockImplementationOnce(
      () => ({ promise: Promise.reject(new Error("Invalid PDF structure.")), destroy }) as never,
    );
    registerPdfPane();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = getPanePlugin("pdf")!.mount(
      host,
      { id: "pdf3", type: "pdf", title: "paper.pdf", props: { path: "/tmp/paper.pdf", machine: null } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Could not open PDF"));
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
    inst.dispose();
    vi.restoreAllMocks();
  });

  it("keeps the drawn PDF pages in normal memory, so that a pane that moves does not turn white and plots keep their scale", async () => {
    vi.spyOn(api, "fileStat").mockResolvedValue("100:500");
    vi.spyOn(api, "fileReadBytes").mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const onPage: unknown[] = [];
    const all: unknown[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, _type: string, opts?: unknown) {
      all.push(opts);
      if (this.closest(".pdf-page-wrap")) onPage.push(opts);
      return { setTransform: () => {}, drawImage: () => {} } as never;
    } as never);
    registerPdfPane();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = getPanePlugin("pdf")!.mount(
      host,
      { id: "pdf2", type: "pdf", title: "paper.pdf", props: { path: "/tmp/paper.pdf", machine: null } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    await vi.waitFor(() => expect(onPage.length).toBeGreaterThan(0));
    // The hidden canvas that pdf.js draws on counts too: on the graphics card WebKitGTK loses the scale partway.
    expect(all.length).toBeGreaterThan(onPage.length);
    expect(all.every((o) => (o as { willReadFrequently?: boolean })?.willReadFrequently)).toBe(true);
    inst.dispose();
    vi.restoreAllMocks();
  });

  it("global shortcuts guard modals/inputs and do not hijack Monaco Ctrl+Shift+Z or F2", () => {
    const onClosePane = vi.fn();
    const onSplitPane = vi.fn();
    const cleanup = installShortcuts({
      onNewSpace: vi.fn(),
      onNewView: vi.fn(), onNewPane: vi.fn(),
      onCloseView: vi.fn(),
      onUndoClose: vi.fn(),
      onClosePane,
      onSplitPane,
      onOpenAgent: vi.fn(),
      isUnseen: () => false,
      onOpenSettings: vi.fn(),
    });

    try {
      // 1. Inside a normal text input, Ctrl+W must not close the pane
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true }));
      expect(onClosePane).not.toHaveBeenCalled();

      // 2. When a modal is open, global shortcuts are ignored
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop";
      document.body.appendChild(backdrop);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true }));
      expect(onClosePane).not.toHaveBeenCalled();
      backdrop.remove();

      // 3. Inside Monaco editor, Ctrl+Shift+Z must pass through to Monaco Redo instead of toggling zoom
      const monacoWrap = document.createElement("div");
      monacoWrap.className = "monaco-editor";
      const monacoTextarea = document.createElement("textarea");
      monacoWrap.appendChild(monacoTextarea);
      document.body.appendChild(monacoWrap);
      monacoTextarea.focus();
      const ev = new KeyboardEvent("keydown", {
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      monacoTextarea.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);

      // 4. Inside Monaco editor, workspace shortcuts (Ctrl+Shift+E, Ctrl+Shift+O, etc.) MUST still work
      const splitEv = new KeyboardEvent("keydown", {
        key: "e",
        code: "KeyE",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      monacoTextarea.dispatchEvent(splitEv);
      expect(splitEv.defaultPrevented).toBe(true);
      expect(onSplitPane).toHaveBeenCalledWith("col");

      // 5. Ctrl+Shift+Arrow leaves the editor, and the next pane may take the keyboard from it
      for (const code of ["ArrowLeft", "ArrowRight"]) {
        const go = new KeyboardEvent("keydown", { key: code, code, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
        monacoTextarea.dispatchEvent(go);
        expect(go.defaultPrevented).toBe(true);
      }
      expect(isTextField(monacoTextarea)).toBe(false);
      const find = document.createElement("div");
      find.className = "find-widget";
      const findInput = document.createElement("textarea");
      find.appendChild(findInput);
      monacoWrap.appendChild(find);
      expect(isTextField(findInput)).toBe(true);
    } finally {
      cleanup();
    }
    expect(tracker.leakedListeners()).toEqual([]);
  });

  it("Ctrl+P Quick Open leaves 0 leaked listeners across toggle/switch cycles and guards stale findFiles", async () => {
    let resolveFiles!: (files: string[]) => void;
    const findSpy = vi.spyOn(api, "findFiles").mockImplementation(
      () =>
        new Promise<string[]>((r) => {
          resolveFiles = r;
        }),
    );

    const onOpenFile = vi.fn();
    const actions = {
      homeDir: "/home/test",
      onOpenFile,
      onOpenSettings: vi.fn(),
      onOpenShortcutsHelp: vi.fn(),
      onNewSpace: vi.fn(),
      onEditSpace: vi.fn(),
      onNewView: vi.fn(), onNewPane: vi.fn(),
      onCloseView: vi.fn(),
      onUndoClose: vi.fn(),
      onClosePane: vi.fn(),
      onNewTab: vi.fn(), onSplitPane: vi.fn(),
      onLaunchAgent: vi.fn(),
      onRefreshHc: vi.fn(),
      onSyncHerdr: vi.fn(),
      onOpenAgent: vi.fn(),
    };

    for (let i = 0; i < 4; i++) {
      toggleQuickOpen("", actions);
      expect(document.querySelectorAll(".quick-open-modal").length).toBe(1);
      // Switching to command mode while open reuses the modal cleanly (no duplicate backdrop)
      toggleQuickOpen(">", actions);
      expect(document.querySelectorAll(".quick-open-modal").length).toBe(1);
      expect(document.querySelector<HTMLInputElement>(".quick-open-input")?.value).toBe(">");
      // Toggling same mode closes cleanly
      toggleQuickOpen(">", actions);
      expect(document.querySelectorAll(".quick-open-modal").length).toBe(0);
    }
    expect(tracker.leakedListeners()).toEqual([]);

    // Resolve stale findFiles after close — must not resurrect modal or throw
    resolveFiles(["src/main.ts", "README.md"]);
    await Promise.resolve();
    expect(document.querySelectorAll(".quick-open-modal").length).toBe(0);

    // Fuzzy scoring sanity check
    expect(fuzzyScore("main", "src/main.ts")).toBeGreaterThan(fuzzyScore("main", "src/domain/other.txt"));
    expect(fuzzyScore("zzz", "src/main.ts")).toBe(-1);

    findSpy.mockRestore();
  });

  it("Settings -> Diagnostics tab profiles IPC & logs while open and leaks 0 timers/rAFs on close", async () => {
    logger.clear();
    logger.clearIpcMetrics();
    const perfSpy = vi.spyOn(api, "sashPerfStats").mockResolvedValue({
      rss_kb: 40_960,
      webkit_rss_kb: 122_880,
      webkit_procs: 2,
      open_fds: 42,
      threads: 8,
      active_ptys: 1,
    });
    invokeMock.mockResolvedValue("123:456");

    toggleSettingsModal("diagnostics");
    expect(document.querySelectorAll(".perf-in-settings").length).toBe(1);

    // Trigger a tracked IPC call and verify it appears in Settings -> Diagnostics
    await api.fileStat("/tmp/test", null);
    await new Promise((r) => setTimeout(r, 180));
    expect(document.body.textContent).toContain("file_stat");
    expect(document.body.textContent).toContain("42 FDs");

    // Close Settings -> 0 leaked listeners, intervals, or rAFs
    toggleSettingsModal("diagnostics");
    expect(document.querySelectorAll(".modal-backdrop").length).toBe(0);
    expect(tracker.leakedListeners()).toEqual([]);
    expect(tracker.activeIntervals()).toBe(0);
    expect(tracker.pendingRafs()).toBe(0);

    perfSpy.mockRestore();
  });

  it("RingLogger enforces its bounded 300-entry cap and unsubscribes cleanly", () => {
    logger.clear();
    const onLog = vi.fn();
    const unsub = logger.subscribe(onLog);

    for (let i = 0; i < 450; i++) {
      logger.info("test", `msg-${i}`);
    }
    expect(logger.entries().length).toBe(300);
    expect(logger.entries()[0].message).toBe("msg-150");
    expect(logger.entries()[299].message).toBe("msg-449");
    expect(onLog).toHaveBeenCalledTimes(450);

    unsub();
    onLog.mockClear();
    logger.warn("test", "after-unsub");
    expect(onLog).not.toHaveBeenCalled();
    expect(logger.formatText("warn")).toContain("[WARN] [test] after-unsub");
    logger.clear();
  });
});
