import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../api", async (orig) => {
  const real = await orig<typeof import("../api")>();
  return { ...real, api: { ...real.api, fileReadBytes: vi.fn(async () => new Uint8Array([1, 2, 3])) } };
});

import { getPanePlugin } from "../panes/registry";
import { registerImagePane, stepImageZoom } from "../panes/image";
import { installLeakTracker } from "./leak_tracker";

describe("image viewer zoom", () => {
  it("steps by 25% and stays between 5% and 1600%", () => {
    expect(stepImageZoom(1, 1)).toBe(1.25);
    expect(stepImageZoom(1.25, -1)).toBe(1);
    expect(stepImageZoom(16, 1)).toBe(16);
    expect(stepImageZoom(0.05, -1)).toBe(0.05);
  });

  it("zooms with the keys, the wheel and a double click, and removes its listeners", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    registerImagePane();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const tracker = installLeakTracker();
    const pane = getPanePlugin("image")!.mount(
      host,
      { id: "img1", type: "image", title: "a.png", props: { path: "/tmp/a.png", machine: null } },
      { viewId: "v1", openPdf: vi.fn(), closeSelf: vi.fn() },
    );
    await new Promise((r) => setTimeout(r, 0));
    const wrap = host.querySelector<HTMLElement>(".pdf-pane")!;
    const scroll = host.querySelector<HTMLElement>(".pdf-scroll")!;
    const label = () => [...host.querySelectorAll(".pdf-toolbar button")].map((b) => b.textContent)[1];
    const key = (k: string) => wrap.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

    expect(label()).toBe("Fit");
    key("1");
    expect(label()).toBe("100%");
    key("+");
    expect(label()).toBe("125%");
    key("-");
    key("-");
    expect(label()).toBe("80%");
    const ctrlWheel = new WheelEvent("wheel", { deltaY: -100, cancelable: true });
    Object.defineProperty(ctrlWheel, "ctrlKey", { value: true }); // happy-dom drops ctrlKey from the options
    scroll.dispatchEvent(ctrlWheel);
    expect(label()).toBe("100%");
    scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true })); // plain wheel scrolls
    expect(label()).toBe("100%");
    key("0");
    expect(label()).toBe("Fit");
    scroll.dispatchEvent(new MouseEvent("dblclick"));
    expect(label()).toBe("100%");

    scroll.dispatchEvent(new MouseEvent("mousedown", { button: 0, cancelable: true })); // a drag is open at dispose
    pane.dispose();
    expect(tracker.leakedListeners()).toEqual([]);
    tracker.restore();
  });
});
