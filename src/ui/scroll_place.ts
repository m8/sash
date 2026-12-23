/**
 * WebKit scrolls an element back to its start when the element moves in the page, for example when the
 * panes change places. These two keep its place.
 */
const places = new WeakMap<Element, { left: number; top: number }>();

/** Remembers where the user scrolled `el`. Returns the function that stops it. */
export function trackScroll(el: HTMLElement): () => void {
  const note = () => void places.set(el, { left: el.scrollLeft, top: el.scrollTop });
  el.dataset.keepScroll = "";
  el.addEventListener("scroll", note, { passive: true });
  return () => el.removeEventListener("scroll", note);
}

/** Call right after `root` moved, before the browser reports the lost place as a scroll. */
export function restoreScroll(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-keep-scroll]")) {
    const at = places.get(el);
    if (!at) continue;
    if (el.scrollTop !== at.top) el.scrollTop = at.top;
    if (el.scrollLeft !== at.left) el.scrollLeft = at.left;
  }
}
