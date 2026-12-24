/**
 * The mouse on the title bar of a terminal pane. Double-click folds a pane that has another one above or
 * below it; side by side there is nothing to fold into, so it zooms. One click opens a folded pane.
 */
export function attachTitleBarClicks(header: HTMLElement, frame: HTMLElement, act: { fold: () => void; zoom: () => void }) {
  const onControl = (e: Event) => Boolean((e.target as HTMLElement).closest("button"));
  /** The first click of a double-click has just opened the pane: the second must not fold it again. */
  let opened = false;
  header.addEventListener("click", (e) => {
    if (e.detail < 2) opened = false;
    // Not when the click brought another tab to the front: then this frame has left the layout.
    if (!frame.classList.contains("folded") || !frame.closest(".view-layer") || onControl(e)) return;
    opened = true;
    swallowSecondClick();
    act.fold();
  });
  header.addEventListener("dblclick", (e) => {
    if (opened || onControl(e) || (e.target as HTMLElement).closest(".doc-tab")) return;
    if (frame.matches(".split-box.col > .split-slot > .pane-frame")) act.fold();
    else act.zoom();
  });
}

/** The opened pane moves away under the mouse: the rest of a double-click would select a line in the terminal. */
function swallowSecondClick() {
  const stop = (e: MouseEvent) => {
    if (e.detail < 2) return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("mousedown", stop, true);
  window.setTimeout(() => window.removeEventListener("mousedown", stop, true), 500);
}
