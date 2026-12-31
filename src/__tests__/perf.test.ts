import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLeakTracker } from "./leak_tracker";
import { installMockBridge } from "./mock_bridge";
type LeakTracker = ReturnType<typeof installLeakTracker>;

// Track binary PTY deliveries, WebGL addon lifecycle, and xterm writes
let ptyDataSink: ((id: string, bytes: Uint8Array) => void) | null = null;
let lastOpenedPtyId: string | null = null;
let lastChannelHandler: ((raw: ArrayBuffer | Uint8Array | number[]) => void) | null = null;
const mockInvoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  if (cmd === "file_stat") return "100:100";
  if (cmd === "file_read_b64") return btoa("%PDF-1.4\n");
  if (cmd === "pty_open" && typeof args?.id === "string") {
    lastOpenedPtyId = args.id;
    lastChannelHandler = (raw) => {
      if (!ptyDataSink || !lastOpenedPtyId) return;
      const bytes =
        raw instanceof Uint8Array
          ? raw
          : raw instanceof ArrayBuffer
            ? new Uint8Array(raw)
            : new Uint8Array(raw);
      ptyDataSink(lastOpenedPtyId, bytes);
    };
  }
  return {};
});

installMockBridge({
  invoke: (cmd, args) => mockInvoke(cmd, args),
  onPtyData: (cb) => {
    ptyDataSink = cb;
    return () => {
      if (ptyDataSink === cb) ptyDataSink = null;
    };
  },
});

interface MockTermRecord {
  options: Record<string, unknown>;
  writes: Uint8Array[];
  scrollToBottomCalls: number;
  disposed: boolean;
  buffer: { active: { baseY: number; viewportY: number; getLine: () => null } };
  fireScroll: () => void;
}
const mockTerms: MockTermRecord[] = [];
const webglStats = { created: 0, disposed: 0 };

vi.mock("@xterm/xterm", () => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    buffer = { active: { baseY: 120, viewportY: 120, getLine: () => null } };
    options: Record<string, unknown>;
    element: HTMLElement | null = null;
    private rec: MockTermRecord;
    constructor(opts: Record<string, unknown> = {}) {
      this.options = { ...opts };
      this.rec = {
        options: this.options,
        writes: [],
        scrollToBottomCalls: 0,
        disposed: false,
        buffer: this.buffer,
        fireScroll: () => this.scrollCb?.(),
      };
      mockTerms.push(this.rec);
    }
    private scrollCb: (() => void) | null = null;
    loadAddon() {}
    open(el: HTMLElement) {
      this.element = el;
    }
    parser = { registerOscHandler: () => ({ dispose: vi.fn() }) };
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose: vi.fn() };
    }
    onData() {
      return { dispose: vi.fn() };
    }
    onScroll(cb: () => void) {
      this.scrollCb = cb;
      return { dispose: vi.fn() };
    }
    scrollToBottom() {
      this.rec.scrollToBottomCalls++;
      this.buffer.active.viewportY = this.buffer.active.baseY;
    }
    scrollToLine() {}
    write(data: Uint8Array | string, cb?: () => void) {
      if (data instanceof Uint8Array) this.rec.writes.push(data);
      cb?.();
    }
    writeln() {}
    refresh() {}
    focus() {}
    getSelection() {
      return "";
    }
    clearSelection() {}
    dispose() {
      this.rec.disposed = true;
    }
  }
  return { Terminal: MockTerminal };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {},
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    constructor() {
      webglStats.created++;
    }
    onContextLoss() {}
    dispose() {
      webglStats.disposed++;
    }
  },
}));

vi.mock("pdfjs-dist", () => {
  class MockTextLayer {
    render() {
      return Promise.resolve();
    }
  }
  return {
    GlobalWorkerOptions: { workerSrc: "" },
    TextLayer: MockTextLayer,
    getDocument: vi.fn(() => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
          render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
          getTextContent: async () => ({ items: [] }),
          getAnnotations: async () => [],
        }),
        destroy: vi.fn(async () => {}),
      }),
      destroy: vi.fn(async () => {}),
    })),
  };
});
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "mock://pdf.worker.js" }));

import { getPanePlugin } from "../panes/registry";
import {
  findBufferMatches,
  findTerminalFileLinks,
  findTerminalAddressLinks,
  heldRowLayout,
  freezeSettleDelayMs,
  isBufferCollapsedAfterClear,
  parseFileLinkTarget,
  pruneSupersededClearBuffer,
  registerTerminalPane,
  scanSyncOutputMarkers,
  shouldReleaseFreeze,
} from "../panes/terminal";
import { registerPdfPane } from "../extensions/builtins/pdf_viewer";
import { settings } from "../settings";
import { scoreFileCandidate } from "../ui/quick_open";

describe("Performance, hibernation & latency regression tests", () => {
  let tracker: LeakTracker;

  beforeEach(() => {
    document.body.innerHTML = "";
    mockInvoke.mockClear();
    mockTerms.length = 0;
    webglStats.created = 0;
    webglStats.disposed = 0;
    lastChannelHandler = null;
    tracker = installLeakTracker();
  });

  afterEach(() => {
    vi.useRealTimers();
    tracker.restore();
  });

  it("hibernates hidden terminals: holds <= 256 KiB, writes rarely, loses nothing, detaches WebGL, and restores scroll", async () => {
    vi.useFakeTimers();
    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const baseInt = tracker.activeIntervals();
    const baseRaf = tracker.pendingRafs();
    const inst = plugin.mount(
      host,
      { id: "perf_term_1", type: "terminal", title: "Shell", props: { cwd: "/tmp", isAgent: false } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );

    // Let openRaf run and attach binary Channel
    vi.advanceTimersByTime(32);
    await Promise.resolve();
    expect(lastChannelHandler).not.toBeNull();
    expect(webglStats.created).toBe(1);
    expect(webglStats.disposed).toBe(0);

    const rec = mockTerms[mockTerms.length - 1];
    expect(rec.options.scrollback).toBe(settings.value.terminalScrollback);

    // Hide the View
    inst.setVisible?.(false);
    expect(rec.options.cursorBlink).toBe(false);

    // Blast 2 MiB (32 x 64 KiB) of output while View is hidden
    const chunk64k = new Uint8Array(64 * 1024).fill(65);
    for (let i = 0; i < 32; i++) {
      lastChannelHandler!(chunk64k.buffer);
    }

    // Advance past the time a hidden terminal keeps its WebGL context (10 minutes)
    vi.advanceTimersByTime(601_000);
    // Only one write per full buffer while hidden, and the WebGL context was detached to free memory
    const total = 32 * 64 * 1024;
    const written = () => rec.writes.reduce((acc, b) => acc + b.length, 0);
    expect(rec.writes.length).toBeLessThanOrEqual(total / (256 * 1024));
    expect(total - written()).toBeLessThanOrEqual(256 * 1024);
    expect(webglStats.disposed).toBe(1);

    // Switch back to the View -> WebGL re-attaches, the held rest is written, scroll restored!
    const resizeCallsBeforeReveal = mockInvoke.mock.calls.filter((c) => c[0] === "pty_resize").length;
    inst.resize?.(); // hidden resize must never send phantom SIGWINCH
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "pty_resize").length).toBe(resizeCallsBeforeReveal);

    inst.setVisible?.(true);
    expect(webglStats.created).toBe(2);
    vi.advanceTimersByTime(64);

    // Same dimensions on return -> ZERO phantom pty_resize / SIGWINCH redraws!
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "pty_resize").length).toBe(resizeCallsBeforeReveal);

    expect(written()).toBe(total);
    expect(rec.scrollToBottomCalls).toBeGreaterThan(0);

    // Scrolling up with wheel detaches auto-follow so incoming streaming output never yanks viewport back
    const callsBeforeWheelUp = rec.scrollToBottomCalls;
    const termHost = host.querySelector<HTMLElement>(".term-host")!;
    termHost.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    lastChannelHandler!(new Uint8Array([72, 105, 10]).buffer);
    vi.advanceTimersByTime(64);
    expect(rec.scrollToBottomCalls).toBe(callsBeforeWheelUp);

    inst.dispose();
    expect(tracker.activeIntervals()).toBe(baseInt);
    expect(tracker.pendingRafs()).toBe(baseRaf);
  });

  it("disables xterm cursorBlink on agent terminals even when global cursorBlink is true", () => {
    settings.update({ cursorBlink: true });
    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const inst = plugin.mount(
      host,
      { id: "perf_agent_1", type: "terminal", title: "Antigravity", props: { address: "t1", isAgent: true } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );

    const rec = mockTerms[mockTerms.length - 1];
    expect(rec.options.cursorBlink).toBe(false);

    settings.update({ cursorBlink: true });
    expect(rec.options.cursorBlink).toBe(false);

    inst.setVisible?.(false);
    inst.setVisible?.(true);
    expect(rec.options.cursorBlink).toBe(false);

    inst.dispose();
  });

  it("keeps terminal pinned to bottom when a split re-parents it (spurious scroll reset)", async () => {
    vi.useFakeTimers();
    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const inst = plugin.mount(
      host,
      { id: "perf_split_1", type: "terminal", title: "Shell", props: { cwd: "/tmp" } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    const rec = mockTerms[mockTerms.length - 1];
    const termHost = host.querySelector<HTMLElement>(".term-host")!;
    Object.defineProperty(termHost, "offsetHeight", { configurable: true, get: () => 400 });
    vi.advanceTimersByTime(2000); // past any startup intent window

    // Simulate WebKit resetting .xterm-viewport scrollTop to 0 after DOM re-parent (Ctrl+Shift+E split)
    const before = rec.scrollToBottomCalls;
    rec.buffer.active.viewportY = 0;
    rec.fireScroll();
    vi.advanceTimersByTime(32);
    expect(rec.scrollToBottomCalls).toBeGreaterThan(before);
    expect(rec.buffer.active.viewportY).toBe(rec.buffer.active.baseY);

    // A real user wheel-up still detaches auto-follow
    termHost.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    const afterWheel = rec.scrollToBottomCalls;
    rec.buffer.active.viewportY = 40;
    rec.fireScroll();
    vi.advanceTimersByTime(32);
    expect(rec.scrollToBottomCalls).toBe(afterWheel);

    inst.dispose();
  });

  it("pauses PDF fileStat polling while hidden and leaks 0 timers on dispose", async () => {
    vi.useFakeTimers();
    registerPdfPane();
    const plugin = getPanePlugin("pdf")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const baseInt = tracker.activeIntervals();
    const baseRaf = tracker.pendingRafs();
    const inst = plugin.mount(
      host,
      { id: "perf_pdf_1", type: "pdf", title: "p.pdf", props: { path: "/paper/p.pdf", machine: "devbox" } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );

    await Promise.resolve();
    await Promise.resolve();
    const statCallsBeforeHide = mockInvoke.mock.calls.filter((c) => c[0] === "file_stat").length;

    // Hide PDF pane and advance 20 seconds -> ZERO background SSH file_stat polls!
    inst.setVisible?.(false);
    vi.advanceTimersByTime(20_000);
    const statCallsWhileHidden =
      mockInvoke.mock.calls.filter((c) => c[0] === "file_stat").length - statCallsBeforeHide;
    expect(statCallsWhileHidden).toBe(0);

    // Show PDF pane -> triggers immediate freshness check
    inst.setVisible?.(true);
    await Promise.resolve();
    const statCallsAfterReveal =
      mockInvoke.mock.calls.filter((c) => c[0] === "file_stat").length - statCallsBeforeHide;
    expect(statCallsAfterReveal).toBeGreaterThanOrEqual(1);

    inst.dispose();
    expect(tracker.activeIntervals()).toBe(baseInt);
    expect(tracker.pendingRafs()).toBe(baseRaf);
  });

  it("Ctrl+P intent-aware file scoring stays under 80ms across 5,000 files", () => {
    const dirs = ["src", "src/ui", "src/panes", "code/kernels", "docs/paper", "build", "tests", "scripts"];
    const exts = [".ts", ".rs", ".cu", ".cuh", ".py", ".tex", ".md", ".pdf", ".json"];
    const files: string[] = ["docs/paper/p.pdf", "build/paper.pdf", "code/kernels/attn_kernel.cu", "src/ui/quick_open.ts"];
    for (let i = files.length; i < 5000; i++) {
      const d = dirs[i % dirs.length];
      const e = exts[i % exts.length];
      files.push(`${d}/module_${i}_part_${i % 17}${e}`);
    }

    for (const q of ["paper pdf", "kern cuda", "src/ui qo"]) {
      // Load on the computer can only add time, so the fastest of up to 5 runs is closest to the real cost.
      let best = Infinity;
      for (let run = 0; run < 5 && best >= 80; run++) {
        let hits = 0;
        const t0 = performance.now();
        for (const f of files) {
          if (scoreFileCandidate(q, f) >= 0) hits++;
        }
        best = Math.min(best, performance.now() - t0);
        expect(hits).toBeGreaterThan(0);
      }
      expect(best).toBeLessThan(80);
    }
  });

  it("parses and detects OSC 8 and plain-text code/file links with line ranges for Sash editor", () => {
    const cwd = "/home/dev/cedar";
    // OSC 8 file:// links (with #L line ranges, host prefix, percent-encoding)
    expect(
      parseFileLinkTarget(
        "file:///home/dev/cedar/vendor/libpool/src/core/allocator/blocks/pool_alloc.c#L100-L103",
        cwd,
      ),
    ).toEqual({
      path: "/home/dev/cedar/vendor/libpool/src/core/allocator/blocks/pool_alloc.c",
      line: 100,
      hasLine: true,
    });
    expect(
      parseFileLinkTarget("file://devbox/home/dev/my%20paper/main.tex#L42", cwd),
    ).toEqual({
      path: "/home/dev/my paper/main.tex",
      line: 42,
      hasLine: true,
    });
    expect(parseFileLinkTarget("vscode://file/home/dev/src/app.ts:12:4", cwd)).toEqual({
      path: "/home/dev/src/app.ts",
      line: 12,
      hasLine: true,
    });

    // Relative paths with :line-end and :line
    expect(
      parseFileLinkTarget(
        "vendor/libpool/src/core/allocator/blocks/pool_alloc.c:1679-1719",
        cwd,
      ),
    ).toEqual({
      path: "/home/dev/cedar/vendor/libpool/src/core/allocator/blocks/pool_alloc.c",
      line: 1679,
      hasLine: true,
    });
    expect(parseFileLinkTarget("./src/../src/kernel.cu:645", cwd)).toEqual({
      path: "/home/dev/cedar/src/kernel.cu",
      line: 645,
      hasLine: true,
    });
    expect(parseFileLinkTarget("~/docs/paper.pdf", cwd)).toEqual({
      path: "~/docs/paper.pdf",
      line: undefined,
      hasLine: false,
    });

    // Rejects web URLs
    expect(parseFileLinkTarget("https://github.com/m8/sash/blob/main/src/main.ts", cwd)).toBeNull();

    // Detects exact spans from agent output lines while ignoring web URLs and struct fields
    const line =
      "Despite the comment at vendor/libpool/src/core/allocator/blocks/pool_alloc.c:100-103, pick_block_to_release() (vendor/libpool/src/core/allocator/blocks/pool_alloc.c:1679-1719) pops pool->blocks.in_use; see https://example.com/foo.c:12";
    const found = findTerminalFileLinks(line).map((h) => h.text);
    expect(found).toEqual([
      "vendor/libpool/src/core/allocator/blocks/pool_alloc.c:100-103",
      "vendor/libpool/src/core/allocator/blocks/pool_alloc.c:1679-1719",
    ]);
  });

  it("batches DEC 2026 synchronized output and post-resize redraws into a single atomic write without leaking timers", async () => {
    vi.useFakeTimers();

    // Verify marker scanner across single-chunk and split-escape boundaries
    const enc = new TextEncoder();
    const s1 = scanSyncOutputMarkers(enc.encode("abc\x1b[?20"), false, new Uint8Array(0));
    expect(s1.inSync).toBe(false);
    expect(s1.sawEnd).toBe(false);

    const s2 = scanSyncOutputMarkers(enc.encode("26hhello"), s1.inSync, s1.tail);
    expect(s2.inSync).toBe(true);
    expect(s2.sawEnd).toBe(false);

    const s3 = scanSyncOutputMarkers(enc.encode(" world\x1b[?202"), s2.inSync, s2.tail);
    expect(s3.inSync).toBe(true);
    expect(s3.sawEnd).toBe(false);

    const s4 = scanSyncOutputMarkers(enc.encode("6ldone"), s3.inSync, s3.tail);
    expect(s4.inSync).toBe(false);
    expect(s4.sawEnd).toBe(true);
    expect(s4.sawClear).toBe(false);

    // Clear-screen marker detection (whole + split across chunk boundary) & no repeat trigger from prevTail
    const c1 = scanSyncOutputMarkers(enc.encode("\x1b[2J"), false, new Uint8Array(0));
    expect(c1.sawClear).toBe(true);
    const c2 = scanSyncOutputMarkers(enc.encode("ok"), false, c1.tail);
    expect(c2.sawClear).toBe(false); // must NOT re-trigger from prevTail!
    const c3 = scanSyncOutputMarkers(enc.encode("pre\x1b[3J"), false, new Uint8Array(0));
    expect(c3.sawClear).toBe(true);
    const c4 = scanSyncOutputMarkers(enc.encode("text\x1b[H\x1b"), false, new Uint8Array(0));
    expect(c4.sawClear).toBe(false);
    const c5 = scanSyncOutputMarkers(enc.encode("[Jbody"), false, c4.tail);
    expect(c5.sawClear).toBe(true);

    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);

    const baseInt = tracker.activeIntervals();
    const baseRaf = tracker.pendingRafs();
    const inst = plugin.mount(
      host,
      { id: "perf_sync_1", type: "terminal", title: "Agent", props: { cwd: "/tmp", isAgent: true } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );

    vi.advanceTimersByTime(32);
    await Promise.resolve();
    expect(lastChannelHandler).not.toBeNull();
    const rec = mockTerms[mockTerms.length - 1];
    expect(rec.writes.length).toBe(0);

    // Deliver 3 chunks wrapped in DEC 2026 BSU..ESU -> must NOT paint until ESU arrives!
    lastChannelHandler!(enc.encode("\x1b[?2026h\x1b[2J\x1b[Hframe1 ").buffer);
    vi.advanceTimersByTime(32);
    lastChannelHandler!(enc.encode("frame2 ").buffer);
    vi.advanceTimersByTime(32);
    expect(rec.writes.length).toBe(0);

    lastChannelHandler!(enc.encode("frame3\x1b[?2026l").buffer);
    vi.advanceTimersByTime(32);
    // All 3 chunks must have flushed in 1 atomic write!
    expect(rec.writes.length).toBe(1);
    expect(new TextDecoder().decode(rec.writes[0])).toBe("\x1b[?2026h\x1b[2J\x1b[Hframe1 frame2 frame3\x1b[?2026l");

    // Delayed clear-screen burst (e.g. remote SSH TUI repainting 800ms after Alt+E without DEC 2026):
    // must NOT paint a blank cleared frame; clear + redrawn content flush together in ONE merged write.
    vi.advanceTimersByTime(800);
    lastChannelHandler!(enc.encode("\x1b[2J\x1b[H").buffer);
    vi.advanceTimersByTime(20);
    expect(rec.writes.length).toBe(1); // blank clear still held!
    lastChannelHandler!(enc.encode("redrawn content").buffer);
    vi.advanceTimersByTime(20);
    expect(rec.writes.length).toBe(1); // still settling for remaining gap
    vi.advanceTimersByTime(50);
    expect(rec.writes.length).toBe(2);
    expect(new TextDecoder().decode(rec.writes[1])).toBe("\x1b[2J\x1b[Hredrawn content");

    // Safety timeout: unclosed BSU must still flush after 250ms instead of stalling forever
    lastChannelHandler!(enc.encode("\x1b[?2026hunclosed ").buffer);
    vi.advanceTimersByTime(100);
    expect(rec.writes.length).toBe(2);
    vi.advanceTimersByTime(200);
    expect(rec.writes.length).toBe(3);

    inst.dispose();
    expect(tracker.activeIntervals()).toBe(baseInt);
    expect(tracker.pendingRafs()).toBe(baseRaf);
  });

  it("findBufferMatches locates matches across lines respecting case sensitivity", () => {
    const lines = [
      "CUDA error at line 12",
      "retrying cuda kernel cudaMalloc",
      "done.",
    ];
    expect(findBufferMatches(lines, "cuda", false)).toEqual([
      { row: 0, col: 0, len: 4 },
      { row: 1, col: 9, len: 4 },
      { row: 1, col: 21, len: 4 },
    ]);
    expect(findBufferMatches(lines, "CUDA", true)).toEqual([{ row: 0, col: 0, len: 4 }]);
    expect(findBufferMatches(lines, "", false)).toEqual([]);
  });

  // A cut inside a color code showed "8;124;92mPhotosynthesizing…" in the input line of Claude.
  it("loses no output when a program in a hidden View sends only screen changes", async () => {
    vi.useFakeTimers();
    registerTerminalPane();
    const host = document.body.appendChild(document.createElement("div"));
    const inst = getPanePlugin("terminal")!.mount(
      host,
      { id: "perf_diff_tui", type: "terminal", title: "Claude", props: { cwd: "/tmp", isAgent: true } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    vi.advanceTimersByTime(32);
    await Promise.resolve();
    const rec = mockTerms[mockTerms.length - 1];
    inst.setVisible?.(false);

    let sent = "";
    for (let i = 0; sent.length < 700 * 1024; i++) {
      const change = `\x1b[${(i % 40) + 1};3H\x1b[38;2;248;124;92mPhotosynthesizing ${i}\x1b[39m`;
      sent += change;
      lastChannelHandler!(new TextEncoder().encode(change).buffer);
    }
    inst.setVisible?.(true);
    vi.advanceTimersByTime(64);
    const got = rec.writes.map((w) => new TextDecoder().decode(w)).join("");
    expect(got.length).toBe(sent.length);
    expect(got === sent).toBe(true);
    inst.dispose();
  });

  it("pruneSupersededClearBuffer keeps only the latest inline redraw frame on reveal", async () => {
    const enc = new TextEncoder();
    const dec = new TextDecoder();

    // 1. Multiple full-screen redraws -> keeps only the final clear cluster + frame content
    const frames = [1, 2, 3, 4, 5]
      .map((n) => `\x1b[?2026h\x1b[3J\x1b[2J\x1b[Hframe ${n} content payload here\x1b[?2026l`)
      .join("");
    const pruned = dec.decode(pruneSupersededClearBuffer(enc.encode(frames)));
    expect(pruned).toBe("\x1b[?2026h\x1b[3J\x1b[2J\x1b[Hframe 5 content payload here\x1b[?2026l");

    // 2. Plain scroll output without full-screen clears stays intact
    const plain = enc.encode("line 1\nline 2\nline 3\nline 4\nline 5\n");
    expect(pruneSupersededClearBuffer(plain)).toBe(plain);

    // 3. Alt-screen switch is never truncated
    const alt = enc.encode("\x1b[?1049h\x1b[2J\x1b[Halt screen buffer content");
    expect(pruneSupersededClearBuffer(alt)).toBe(alt);

    // 4. End-to-end hidden reveal integration: hides, accumulates 6 redraws, reveals cleanly
    vi.useFakeTimers();
    registerTerminalPane();
    const plugin = getPanePlugin("terminal")!;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const baseInt = tracker.activeIntervals();
    const baseRaf = tracker.pendingRafs();

    const inst = plugin.mount(
      host,
      { id: "perf_agy_reveal", type: "terminal", title: "Antigravity", props: { cwd: "/tmp", isAgent: true } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    vi.advanceTimersByTime(32);
    await Promise.resolve();
    const rec = mockTerms[mockTerms.length - 1];

    inst.setVisible?.(false);
    for (let i = 1; i <= 6; i++) {
      lastChannelHandler!(
        enc.encode(`\x1b[?2026h\x1b[3J\x1b[2J\x1b[Hagy turn ${i} full screen redraw payload\x1b[?2026l`).buffer,
      );
    }
    expect(rec.writes.length).toBe(0);

    inst.setVisible?.(true);
    expect(rec.writes.length).toBe(1);
    expect(dec.decode(rec.writes[0])).toBe(
      "\x1b[?2026h\x1b[3J\x1b[2J\x1b[Hagy turn 6 full screen redraw payload\x1b[?2026l",
    );
    const mountEl = host.querySelector<HTMLElement>(".term-mount")!;
    expect(mountEl.style.opacity).toBe("");
    expect(rec.scrollToBottomCalls).toBeGreaterThan(0);

    vi.advanceTimersByTime(300);
    inst.dispose();
    expect(tracker.activeIntervals()).toBe(baseInt);
    expect(tracker.pendingRafs()).toBe(baseRaf);
  });

  it("shouldReleaseFreeze holds through blank clear-footer gap and collapsed states", () => {
    expect(shouldReleaseFreeze({ clearSeen: false, bytesAfterClear: 2000, sawEnd: true })).toBe("hold");
    expect(shouldReleaseFreeze({ clearSeen: true, bytesAfterClear: 120, sawEnd: true })).toBe("hold");
    expect(
      shouldReleaseFreeze({ clearSeen: true, bytesAfterClear: 2500, sawEnd: true, collapsed: true }),
    ).toBe("hold");
    expect(shouldReleaseFreeze({ clearSeen: true, bytesAfterClear: 2500, sawEnd: false })).toBe("settle");
    expect(shouldReleaseFreeze({ clearSeen: true, bytesAfterClear: 2500, sawEnd: true })).toBe("immediate");
  });

  it("isBufferCollapsedAfterClear distinguishes agy Phase 1 composer-only wipe from repopulated transcript", () => {
    const fullConv = { filledRows: 42, baseY: 300, rows: 48 };
    // Phase 1: composer box only at row 0 -> collapsed -> hold freeze!
    expect(isBufferCollapsedAfterClear(fullConv, { filledRows: 4, baseY: 0, rows: 48 })).toBe(true);
    // Phase 2: repopulated scrollback or filled viewport -> release!
    expect(isBufferCollapsedAfterClear(fullConv, { filledRows: 42, baseY: 360, rows: 48 })).toBe(false);
    expect(isBufferCollapsedAfterClear(fullConv, { filledRows: 35, baseY: 0, rows: 48 })).toBe(false);
    // Short/empty initial prompt should not be considered collapsed
    expect(
      isBufferCollapsedAfterClear({ filledRows: 5, baseY: 0, rows: 48 }, { filledRows: 4, baseY: 0, rows: 48 }),
    ).toBe(false);
  });

  it("freezeSettleDelayMs scales settle window up for large multi-turn agent redraws", () => {
    expect(freezeSettleDelayMs({ action: "immediate", bytesAfterClear: 2500 })).toBe(40);
    expect(freezeSettleDelayMs({ action: "settle", bytesAfterClear: 2500 })).toBe(120);
    expect(freezeSettleDelayMs({ action: "immediate", bytesAfterClear: 8192 })).toBe(80);
    expect(freezeSettleDelayMs({ action: "settle", bytesAfterClear: 64 * 1024 })).toBe(180);
  });
});

describe("the picture held while an agent redraws after a resize", () => {
  it("keeps the size of the letters and the last line", () => {
    const old = { width: 800, height: 600 }; // 80 x 30, 20 px per row
    expect(heldRowLayout(old, 80, 30, 22, 900)).toEqual({ cellW: 10, cellH: 20, top: 0 }); // taller pane
    expect(heldRowLayout(old, 80, 30, 22, 360)).toEqual({ cellW: 10, cellH: 20, top: -80 }); // 22 rows end at 440
  });
});

describe("terminal address links", () => {
  const live = new Set(["t7", "t5d", "devbox/t4f", "devbox/t7"]);
  const isLive = (a: string) => live.has(a);
  const find = (line: string, machine: string | null = null) =>
    findTerminalAddressLinks(line, machine, isLive).map((x) => [x.text, x.address]);

  it("links addresses of live terminals, and only those", () => {
    expect(find("started worker t5d, watching devbox/t4f")).toEqual([
      ["t5d", "t5d"],
      ["devbox/t4f", "devbox/t4f"],
    ]);
    expect(find("t9 ended; see the test output and tab 2")).toEqual([]);
  });

  it("does not link words, paths or parts of longer names", () => {
    expect(find("the test tab to")).toEqual([]);
    expect(find("/home/dev/t7 and src/t5d.ts and at7 and t7x9-old")).toEqual([]);
  });

  it("a bare address in a terminal on another machine means that machine's terminal first", () => {
    expect(find("peek t7", "devbox")).toEqual([["t7", "devbox/t7"]]);
    expect(find("peek t5d", "devbox")).toEqual([["t5d", "t5d"]]);
  });
});
