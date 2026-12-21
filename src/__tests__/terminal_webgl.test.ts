import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const addons: Array<{ lose: () => void; disposed: boolean; released: boolean; lost: boolean; canvas?: HTMLCanvasElement }> = [];
const redraws: number[] = [];

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    buffer = { active: { baseY: 0, viewportY: 0, type: "normal", getLine: () => (picture.text ? { translateToString: () => picture.text } : null) } };
    onRender = (cb: () => void) => {
      picture.rendered.push(cb);
      return { dispose() {} };
    };
    screen = document.createElement("div");
    open(el: HTMLElement) {
      this.screen.className = "xterm-screen";
      el.appendChild(this.screen);
    }
    loadAddon(a: { activate?: (t: unknown) => void }) {
      a.activate?.(this);
    }
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {}
    onData = () => ({ dispose() {} });
    onScroll = () => ({ dispose() {} });
    scrollToBottom() {}
    write() {}
    writeln() {}
    refresh() {
      redraws.push(Date.now());
    }
    focus() {}
    dispose() {
      this.screen.remove();
    }
  },
}));
const picture = { text: "", empty: false, rendered: [] as (() => void)[] };
const fitState = { proposed: undefined as { cols: number; rows: number } | undefined, fits: 0 };
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    proposeDimensions = () => fitState.proposed;
    fit() {
      fitState.fits++;
    }
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    canvas = document.createElement("canvas");
    state = { lose: () => {}, disposed: false, released: false, lost: false, canvas: undefined as HTMLCanvasElement | undefined };
    onContextLoss(cb: () => void) {
      this.state.lose = cb;
    }
    activate(term: { screen: HTMLElement }) {
      addons.push(this.state);
      const loseContext = () => (this.state.released = true);
      this.state.canvas = this.canvas;
      this.canvas.width = 10;
      this.canvas.height = 240;
      this.canvas.getContext = (() => ({ getExtension: () => ({ loseContext }), isContextLost: () => this.state.lost, readPixels: (...a: unknown[]) => { if (!picture.empty) (a[6] as Uint8Array)[5] = 255; } })) as never;
      term.screen.appendChild(this.canvas);
    }
    dispose() {
      this.state.disposed = true;
      this.canvas.remove();
    }
  },
}));

import { getPanePlugin } from "../panes/registry";
import { MAX_WEBGL_CONTEXTS, registerTerminalPane } from "../panes/terminal";

const mount = () => {
  registerTerminalPane();
  const box = document.createElement("div");
  document.body.appendChild(box);
  return getPanePlugin("terminal")!.mount(
    box,
    { id: "p1", type: "terminal", title: "t", props: { address: "t1", isAgent: true } },
    { viewId: "v", openPdf() {}, openFile() {}, closeSelf() {} } as never,
  );
};

describe("terminal WebGL context", () => {
  beforeEach(() => {
    addons.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("draws again after a lost context, and keeps the DOM renderer after a second loss", () => {
    const pane = mount();
    addons[0].lose();
    expect(addons[0].disposed).toBe(true);
    expect(addons).toHaveLength(2);
    addons[1].lose();
    expect(addons[1].disposed).toBe(true);
    expect(addons).toHaveLength(2);
    pane.dispose();
  });

  it("gives the context back when the View is hidden and when the pane closes", () => {
    const pane = mount();
    pane.setVisible!(false);
    vi.advanceTimersByTime(601_000);
    expect(addons[0].released).toBe(true);
    pane.setVisible!(true);
    expect(addons).toHaveLength(2);
    pane.dispose();
    expect(addons[1].released).toBe(true);
  });

  // WebKit takes the context of a terminal that did not draw for a while and may give it back. xterm
  // then draws with empty letter textures, and the pane stays blank until a resize.
  it("builds a new renderer when the context is given back, or was lost while the pane was hidden", () => {
    const pane = mount();
    addons[0].canvas!.dispatchEvent(new Event("webglcontextrestored"));
    expect(addons[0].disposed).toBe(true);
    expect(addons).toHaveLength(2);

    pane.setVisible!(false);
    addons[1].lost = true; // lost without an event
    pane.setVisible!(true);
    expect(addons[1].disposed).toBe(true);
    expect(addons).toHaveLength(3);

    pane.setVisible!(false);
    vi.advanceTimersByTime(11_000);
    addons[2].canvas!.dispatchEvent(new Event("webglcontextlost"));
    expect(addons[2].disposed).toBe(true);
    expect(addons).toHaveLength(3); // hidden: no new context yet
    pane.setVisible!(true);
    expect(addons).toHaveLength(4);
    pane.dispose();
  });

  // A new context delays the first drawn frame by about 250 ms, so a short visit elsewhere keeps it.
  it("keeps the context of a hidden View, up to the limit of contexts", () => {
    const first = mount();
    first.setVisible!(false);
    vi.advanceTimersByTime(60_000);
    first.setVisible!(true);
    expect(addons).toHaveLength(1);
    expect(addons[0].released).toBe(false);

    first.setVisible!(false);
    const second = mount();
    second.setVisible!(false);
    const others = Array.from({ length: MAX_WEBGL_CONTEXTS - 1 }, () => mount());
    expect(addons[0].released).toBe(true); // hidden first, given back first
    expect(addons[1].released).toBe(false);
    for (const p of [first, second, ...others]) p.dispose();
  });

  // Measured in WebKitGTK: after a size change the WebGL picture is empty until the next output.
  // An idle agent sends none, so the pane stayed blank until the user resized it again.
  it("draws the screen again one frame after a size change", () => {
    const size = { configurable: true, get: () => 500 };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", size);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", size);
    try {
      const pane = mount();
      vi.advanceTimersByTime(100);
      redraws.length = 0;
      const at = Date.now();
      pane.resize!();
      vi.advanceTimersByTime(40);
      expect(redraws.some((t) => t > at)).toBe(true);
      pane.dispose();
    } finally {
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  it("draws the screen again, also after the first frames, when a hidden pane comes back", () => {
    const size = { configurable: true, get: () => 500 };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", size);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", size);
    try {
      const pane = mount();
      fitState.proposed = { cols: 80, rows: 24 }; // the pane keeps its size, so no fit draws it
      vi.advanceTimersByTime(1000);
      pane.setVisible!(false);
      vi.advanceTimersByTime(5000);
      pane.setVisible!(true);
      vi.advanceTimersByTime(60); // the draws in the first frames can be lost in WebKit
      redraws.length = 0;
      vi.advanceTimersByTime(440);
      expect(redraws.length).toBeGreaterThanOrEqual(2);
      pane.dispose();
    } finally {
      fitState.proposed = undefined;
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  // Reproduced on the test machine (5 of 5 runs): a pane that is moved in the page at the same size,
  // as every layout rebuild does, shows an empty picture until something draws it again.
  it("draws the screen again when the pane was moved and kept its size", () => {
    const size = { configurable: true, get: () => 500 };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", size);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", size);
    try {
      const pane = mount();
      fitState.proposed = { cols: 80, rows: 24 };
      vi.advanceTimersByTime(1000);
      redraws.length = 0;
      pane.resize!(); // what main.ts calls after a rebuild of the layout
      vi.advanceTimersByTime(500);
      expect(redraws.length).toBeGreaterThanOrEqual(3);
      pane.dispose();
    } finally {
      fitState.proposed = undefined;
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  // Measured: a pane that collapsed for 80 ms sent "201x1" to Claude, which then redrew twice.
  it("does not fit a terminal into a pane of a few pixels", () => {
    const size = { configurable: true, get: () => 500 };
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", size);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", size);
    try {
      const pane = mount();
      vi.advanceTimersByTime(100);
      fitState.fits = 0;
      fitState.proposed = { cols: 201, rows: 1 };
      pane.resize!();
      expect(fitState.fits).toBe(0);
      fitState.proposed = { cols: 201, rows: 62 };
      const before = addons.length;
      pane.resize!();
      expect(fitState.fits).toBe(1);
      // WebKit can leave the picture empty after such a moment, so the renderer is built again.
      expect(addons.length).toBe(before + 1);
      expect(addons[before - 1].disposed).toBe(true);
      window.dispatchEvent(new Event("sash:redraw-terminals"));
      expect(addons.length).toBe(before + 2);
      pane.dispose();
    } finally {
      fitState.proposed = undefined;
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  // Seen on the laptop: a pane stays blank although the screen has text and no context was lost.
  it("builds a new renderer when the drawn picture is empty, and then leaves WebGL", () => {
    picture.text = "some text on the screen";
    picture.rendered.length = 0;
    try {
      const pane = mount();
      const drawn = () => picture.rendered.forEach((cb) => cb());
      pane.resize!();
      vi.advanceTimersByTime(500);
      drawn(); // a picture with text: nothing to do
      expect(addons).toHaveLength(1);
      picture.empty = true;
      pane.resize!();
      vi.advanceTimersByTime(500);
      drawn();
      expect(addons).toHaveLength(2);
      vi.advanceTimersByTime(500);
      drawn(); // the new renderer drew an empty picture as well
      expect(addons[1].disposed).toBe(true);
      expect(addons).toHaveLength(2);
      pane.dispose();
    } finally {
      picture.text = "";
      picture.empty = false;
    }
  });

  // Addon 0.19 reads `_core._store`, which only xterm 6 has. Its dispose() then throws and the pane stays blank.
  it("uses a WebGL addon that fits the installed xterm", () => {
    const read = (p: string) => readFileSync(`node_modules/@xterm/${p}`, "utf8");
    const fields = read("addon-webgl/lib/addon-webgl.js").match(/_core\._\w+(?=\._isDisposed|[^\w.])/g) ?? [];
    const xterm = read("xterm/lib/xterm.js");
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) expect(xterm).toContain(f.slice("_core.".length));
  });
});
