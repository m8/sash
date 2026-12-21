/**
 * A click counts only when press and release happen on the same element. A list that is rebuilt in
 * between (background updates arrive at any time) loses the click. `run` therefore delays a redraw
 * while the left button is held inside `el`; only the latest one is kept.
 */
export function pressGuard(el: HTMLElement): { run: (draw: () => void) => void } {
  let held = false;
  let pending: (() => void) | null = null;

  const release = () => {
    held = false;
    window.removeEventListener("mouseup", release, true);
    window.removeEventListener("dragend", release, true);
    window.removeEventListener("blur", release);
    // The click event follows mouseup directly, so it still finds the old rows.
    window.setTimeout(() => {
      if (held || !pending) return;
      const draw = pending;
      pending = null;
      draw();
    }, 0);
  };

  el.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0 || held) return;
      held = true;
      window.addEventListener("mouseup", release, true);
      window.addEventListener("dragend", release, true);
      window.addEventListener("blur", release);
    },
    true,
  );

  return {
    run: (draw) => {
      pending = held ? draw : null;
      if (!held) draw();
    },
  };
}
