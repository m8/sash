import { afterEach, describe, expect, it, vi } from "vitest";
import { settings } from "../settings";
import { animatePanes, animationsOn, followMotionSetting, paneRects } from "../ui/motion";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height }) as DOMRect;
function pane(r: DOMRect) {
  const el = document.createElement("div");
  const cancel = vi.fn();
  const animate = vi.fn((_frames: Keyframe[], _timing: KeyframeAnimationOptions) => ({ cancel }) as unknown as Animation);
  el.getBoundingClientRect = () => r;
  el.animate = animate as unknown as typeof el.animate;
  return { el, animate, cancel, place: (n: DOMRect) => (el.getBoundingClientRect = () => n) };
}

describe("pane animation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts each pane at its old place and fades a new one in", () => {
    const a = pane(rect(0, 0, 800, 600));
    const still = pane(rect(0, 600, 800, 100));
    const before = paneRects(new Map([["a", a.el], ["s", still.el]]));
    a.place(rect(400, 0, 400, 600)); // a new pane was split off at the left
    const b = pane(rect(0, 0, 400, 600));
    const now = new Map([["a", a.el], ["b", b.el], ["s", still.el]]);
    animatePanes(before, now);
    expect(a.animate.mock.calls[0][0][0].transform).toBe("translate(-400px, 0px) scale(2, 1)");
    expect(b.animate.mock.calls[0][0][0].opacity).toBe(0);
    expect(still.animate).not.toHaveBeenCalled();

    // The next change replaces a running animation.
    animatePanes(before, now);
    expect(a.cancel).toHaveBeenCalledTimes(1);
  });

  it("the switch in Settings wins over the desktop, in both directions", () => {
    const run = () => {
      const a = pane(rect(0, 0, 100, 100));
      animatePanes(new Map([["a", rect(5, 5, 50, 50)]]), new Map([["a", a.el]]));
      return a.animate.mock.calls.length;
    };
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect([animationsOn(), run()]).toEqual([false, 0]);
    settings.update({ animations: true });
    expect([animationsOn(), run()]).toEqual([true, 1]);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    settings.update({ animations: false });
    expect([animationsOn(), run()]).toEqual([false, 0]);
    settings.update({ animations: null });
    expect([animationsOn(), run()]).toEqual([true, 1]);
  });

  it("moves a pane that folds or opens without squashing its text", () => {
    const p = pane(rect(0, 600, 800, 32));
    const before = paneRects(new Map([["p", p.el]]));
    p.place(rect(0, 300, 800, 332));
    animatePanes(before, new Map([["p", p.el]]));
    expect(p.animate.mock.calls[0][0][0].transform).toBe("translate(0px, 300px)");
  });

  it("the switch also stops the transitions of the style sheet", () => {
    const stop = followMotionSetting();
    const off = () => document.documentElement.classList.contains("no-motion");
    settings.update({ animations: false });
    expect(off()).toBe(true);
    settings.update({ animations: true });
    expect(off()).toBe(false);
    stop();
    settings.update({ animations: null });
  });

  it("does nothing without an earlier place, for a hidden pane, or with reduced motion", () => {
    const a = pane(rect(0, 0, 100, 100));
    animatePanes(new Map(), new Map([["a", a.el]]));
    const hidden = pane(rect(0, 0, 0, 0));
    animatePanes(new Map([["h", rect(0, 0, 9, 9)]]), new Map([["h", hidden.el]]));
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    animatePanes(new Map([["a", rect(5, 5, 50, 50)]]), new Map([["a", a.el]]));
    expect(a.animate).not.toHaveBeenCalled();
    expect(hidden.animate).not.toHaveBeenCalled();
  });
});
