import { settings } from "../settings";

/**
 * Panes glide to their new place when the layout changes. The layout itself changes at once, so a terminal
 * resizes only once; only the finished picture is moved and scaled, which the compositor does without
 * the page's thread.
 */
export type PaneFrames = Map<string, HTMLElement>;
export type PaneRects = Map<string, DOMRect>;

const TIMING: KeyframeAnimationOptions = { duration: 100, easing: "cubic-bezier(0.2, 0, 0, 1)" };
/** The switch in Settings; until the user touches it, the desktop's "reduce animations" setting counts. */
export function animationsOn(): boolean {
  return settings.value.animations ?? !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Keeps the CSS transitions in step with the switch. Returns the way to stop. */
export function followMotionSetting(): () => void {
  const apply = () => document.documentElement.classList.toggle("no-motion", !animationsOn());
  apply();
  return settings.subscribe(apply);
}

/** A side panel that was just opened comes in from the left. */
export function slideIn(el: HTMLElement) {
  if (!animationsOn() || typeof el.animate !== "function") return;
  el.animate([{ transform: "translateX(-16px)", opacity: 0 }, { transform: "none", opacity: 1 }], TIMING);
}

const running = new WeakMap<HTMLElement, Animation>();

/** Where the panes are on the screen now, also in the middle of an animation. */
export function paneRects(frames: PaneFrames): PaneRects {
  const rects: PaneRects = new Map();
  for (const [id, el] of frames) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) rects.set(id, r);
  }
  return rects;
}

/** Call after the layout changed. A pane that was not in `before` is new and fades in. */
export function animatePanes(before: PaneRects, frames: PaneFrames) {
  if (before.size === 0 || !animationsOn()) return;
  for (const el of frames.values()) running.get(el)?.cancel();
  // Read all places first, then start: reading after a write would lay out the page again for each pane.
  const after = paneRects(frames);
  for (const [id, to] of after) {
    const el = frames.get(id)!;
    if (typeof el.animate !== "function") return;
    const from = before.get(id);
    let start: Keyframe;
    if (!from) {
      start = { transform: "scale(0.96)", opacity: 0 };
    } else {
      const [dx, dy] = [from.left - to.left, from.top - to.top];
      const same = Math.abs(dx) + Math.abs(dy) + Math.abs(from.width - to.width) + Math.abs(from.height - to.height) < 1;
      if (same) continue;
      // A pane that folds to its title bar, or opens from it, only moves: scaled, its text would be squashed.
      const h = from.height / to.height;
      const scale = h > 0.2 && h < 5 ? ` scale(${from.width / to.width}, ${h})` : "";
      start = { transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px)${scale}` };
    }
    const end: Keyframe = from ? { transformOrigin: "0 0", transform: "none" } : { transform: "none", opacity: 1 };
    running.set(el, el.animate([start, end], TIMING));
  }
}
