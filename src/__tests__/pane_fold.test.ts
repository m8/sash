import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachTitleBarClicks } from "../ui/pane_fold";

const setup = (dir: "col" | "row") => {
  document.body.innerHTML = `<div class="view-layer"><div class="split-box ${dir}"><div class="split-slot">
    <div class="pane-frame"><div class="pane-header"><span class="name"></span><button></button></div></div></div></div></div>`;
  const frame = document.querySelector<HTMLElement>(".pane-frame")!;
  const fold = vi.fn(() => void frame.classList.toggle("folded"));
  const zoom = vi.fn();
  attachTitleBarClicks(frame.querySelector(".pane-header")!, frame, { fold, zoom });
  /** As a browser sends it: click, click, dblclick. */
  const double = (sel: string) => {
    const el = frame.querySelector(sel)!;
    for (const [type, detail] of [["click", 1], ["click", 2], ["dblclick", 2]] as const) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
    }
  };
  return { frame, fold, zoom, double, folded: () => frame.classList.contains("folded") };
};

describe("double-click on a pane's title bar", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers(); // the guard of one test must not reach the next one
    vi.useRealTimers();
  });

  it("folds a stacked pane, and opens a folded one without folding it again", () => {
    const p = setup("col");
    p.double(".name");
    expect(p.folded()).toBe(true);
    p.double(".name");
    expect(p.folded()).toBe(false);
    p.double(".name");
    expect(p.folded()).toBe(true);
    p.frame.querySelector(".name")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(p.folded()).toBe(false);
    expect(p.zoom).not.toHaveBeenCalled();
  });

  it("the second click does not reach the terminal that has just opened", () => {
    const p = setup("col");
    p.frame.classList.add("folded");
    const terminal = document.body.appendChild(document.createElement("div"));
    const press = vi.fn();
    terminal.addEventListener("mousedown", press);
    const down = (detail: number) => terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail }));
    p.frame.querySelector(".name")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    down(2);
    expect(press).toHaveBeenCalledTimes(0);
    down(1); // a new click counts at once
    vi.advanceTimersByTime(500);
    down(2);
    expect(press).toHaveBeenCalledTimes(2);
  });

  it("zooms a pane that has none above or below, and leaves the buttons alone", () => {
    const p = setup("row");
    p.double(".name");
    expect([p.fold.mock.calls.length, p.zoom.mock.calls.length]).toEqual([0, 1]);
    p.double("button");
    expect([p.fold.mock.calls.length, p.zoom.mock.calls.length]).toEqual([0, 1]);
  });
});
