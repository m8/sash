/**
 * WebKitGTK sends a touchpad wheel event every 7 ms, two or three per frame, and Monaco runs a full scroll
 * update for each one. Chromium merges them into one event per frame, which is why VS Code feels smoother.
 * This does the same for one editor: it sums the events of a frame and scrolls once.
 * The distance is what Monaco itself would scroll: wheelDelta / 120 × 50 pixels.
 */
export interface WheelTarget {
  getDomNode(): HTMLElement | null;
  getScrollTop(): number;
  getScrollLeft(): number;
  setScrollPosition(pos: { scrollTop?: number; scrollLeft?: number }, type?: number): void;
}

// Popups inside the editor scroll on their own: suggestions, hovers, peek views, find results.
const OWN_SCROLL = ".monaco-list, .monaco-hover, .suggest-widget, .zone-widget, .peekview-widget, .find-widget";

const IMMEDIATE = 1; // monaco.editor.ScrollType.Immediate

export function coalesceWheel(
  editor: WheelTarget,
  raf: (fn: FrameRequestCallback) => number = requestAnimationFrame,
  cancel: (id: number) => void = cancelAnimationFrame,
): () => void {
  const node = editor.getDomNode();
  if (!node) return () => {};
  let dx = 0;
  let dy = 0;
  let frame = 0;

  const flush = () => {
    frame = 0;
    const pos: { scrollTop?: number; scrollLeft?: number } = {};
    if (dy) pos.scrollTop = editor.getScrollTop() + dy;
    if (dx) pos.scrollLeft = editor.getScrollLeft() + dx;
    dx = dy = 0;
    editor.setScrollPosition(pos, IMMEDIATE);
  };

  const onWheel = (e: WheelEvent) => {
    // Lines or pages (a mouse in some setups), zoom keys and popups: Monaco handles them as before.
    if (e.deltaMode !== 0 || e.ctrlKey || e.metaKey) return;
    if ((e.target as HTMLElement | null)?.closest?.(OWN_SCROLL)) return;
    const legacy = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };
    let x = legacy.wheelDeltaX !== undefined ? (-legacy.wheelDeltaX / 120) * 50 : e.deltaX * 1.25;
    let y = legacy.wheelDeltaY !== undefined ? (-legacy.wheelDeltaY / 120) * 50 : e.deltaY * 1.25;
    if (Math.abs(y) >= Math.abs(x)) x = 0;
    else y = 0;
    if (e.shiftKey && !x) [x, y] = [y, 0];
    if (e.altKey) [x, y] = [x * 5, y * 5]; // Monaco's fast scrolling
    if (!x && !y) return;
    e.preventDefault();
    e.stopPropagation();
    dx += x;
    dy += y;
    if (!frame) frame = raf(flush);
  };

  node.addEventListener("wheel", onWheel, { capture: true, passive: false });
  return () => {
    node.removeEventListener("wheel", onWheel, { capture: true });
    if (frame) cancel(frame);
    frame = 0;
  };
}
