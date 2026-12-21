import { describe, expect, it, vi } from "vitest";
import { coalesceWheel } from "../panes/wheel_coalesce";

const wheel = (target: EventTarget, init: WheelEventInit & { wheelDeltaY?: number; wheelDeltaX?: number }) => {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  if (init.wheelDeltaY !== undefined) Object.defineProperty(e, "wheelDeltaY", { value: init.wheelDeltaY });
  if (init.wheelDeltaX !== undefined) Object.defineProperty(e, "wheelDeltaX", { value: init.wheelDeltaX });
  if (init.ctrlKey) Object.defineProperty(e, "ctrlKey", { value: true }); // jsdom drops it from the init
  target.dispatchEvent(e);
  return e;
};

function setup() {
  const node = document.createElement("div");
  const text = document.createElement("div");
  const list = document.createElement("div");
  list.className = "suggest-widget";
  node.append(text, list);
  document.body.append(node);
  let top = 100;
  const editor = {
    getDomNode: () => node,
    getScrollTop: () => top,
    getScrollLeft: () => 0,
    setScrollPosition: vi.fn((p: { scrollTop?: number }) => {
      if (p.scrollTop !== undefined) top = p.scrollTop;
    }),
  };
  const frames: FrameRequestCallback[] = [];
  const raf = (fn: FrameRequestCallback) => frames.push(fn);
  const cancel = vi.fn();
  const stop = coalesceWheel(editor, raf, cancel);
  const runFrame = () => frames.splice(0).forEach((f) => f(0));
  return { node, text, list, editor, runFrame, stop, cancel, top: () => top };
}

describe("wheel events, one scroll per frame", () => {
  it("sums the events of a frame and scrolls once, as far as Monaco would", () => {
    const t = setup();
    // Three touchpad events as WebKitGTK sends them, 7 ms apart (values from a real recording).
    for (const w of [-115, -110, -126]) expect(wheel(t.text, { deltaY: w / -3, wheelDeltaY: w }).defaultPrevented).toBe(true);
    expect(t.editor.setScrollPosition).not.toHaveBeenCalled();
    t.runFrame();
    expect(t.editor.setScrollPosition).toHaveBeenCalledTimes(1);
    expect(t.top()).toBeCloseTo(100 + ((115 + 110 + 126) / 120) * 50);
    t.stop();
  });

  it("leaves popups, zoom keys and line-based wheels to Monaco", () => {
    const t = setup();
    expect(wheel(t.list, { deltaY: 30, wheelDeltaY: -90 }).defaultPrevented).toBe(false);
    expect(wheel(t.text, { deltaY: 30, wheelDeltaY: -90, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(wheel(t.text, { deltaY: 3, deltaMode: 1, wheelDeltaY: -120 }).defaultPrevented).toBe(false);
    t.runFrame();
    expect(t.editor.setScrollPosition).not.toHaveBeenCalled();
    t.stop();
  });

  it("stops listening when the editor closes, and drops a pending frame", () => {
    const t = setup();
    wheel(t.text, { deltaY: 30, wheelDeltaY: -90 });
    t.stop();
    expect(t.cancel).toHaveBeenCalled();
    expect(wheel(t.text, { deltaY: 30, wheelDeltaY: -90 }).defaultPrevented).toBe(false);
  });
});
