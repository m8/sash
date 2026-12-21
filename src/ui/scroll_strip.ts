import { h } from "./dom";
// Scrolling columns (the idea comes from the niri window manager): columns of fixed width on a
// horizontal strip. Adding, closing or widening one column never changes the size of another, so
// terminals keep their width and agents do not redraw their text.

export interface StripColumn {
  /** Changes when the content of the column must be built again. */
  key: string;
  /** Share of the visible width. */
  width: number;
  paneIds: string[];
  build: () => HTMLElement;
  onWidth: (width: number) => void;
  /** Shown in the map. */
  title: string;
  active: boolean;
  onSelect: () => void;
}

export interface ScrollStrip {
  el: HTMLElement;
  /** Small drawing of all columns for the top bar, with a frame around the visible part. Empty when all fit. */
  map: HTMLElement;
  /** Applies the columns. `park` runs before dropped columns go away. True when a size or place changed. */
  sync: (cols: StripColumn[], park: () => void) => boolean;
  holds: (paneId: string) => boolean;
  reveal: (paneId: string, smooth: boolean) => void;
  dispose: () => void;
}

const SNAPS = [1 / 3, 0.5, 2 / 3, 1];
const SNAP_RANGE = 0.022;
/** Width in the map of one full window, and of the whole map at most, in pixels. */
const MAP_SCREEN = 44;
const MAP_MAX = 180;

interface GhostLine {
  showGhost: (
    vertical: boolean,
    x: number,
    y: number,
    len: number,
    opts?: { snapped?: boolean; ratio?: number; label?: string },
  ) => void;
  hideGhost: () => void;
}

/** Scroll position that shows the column completely, with the least movement. */
export function revealOffset(scroll: number, visible: number, left: number, width: number): number {
  if (left < scroll || width >= visible) return left;
  return Math.max(scroll, left + width - visible);
}

export function createScrollStrip(ghost: GhostLine): ScrollStrip {
  const el = h("div", "scroll-strip");
  const map = h("div", "scroll-map");
  const mapView = h("div", "scroll-map-view");
  map.appendChild(mapView);

  let shown: Array<{ key: string; el: HTMLElement; col: StripColumn }> = [];
  let endDrag: (() => void) | null = null;

  const reveal = (hit: { el: HTMLElement }, smooth: boolean) => {
    const left = revealOffset(el.scrollLeft, el.clientWidth, hit.el.offsetLeft, hit.el.offsetWidth);
    if (Math.abs(left - el.scrollLeft) > 1) el.scrollTo({ left, behavior: smooth ? "smooth" : "auto" });
  };

  const paintMapView = () => {
    const all = el.scrollWidth;
    const part = all > 0 ? el.clientWidth / all : 1;
    map.style.display = part < 0.995 ? "flex" : "none";
    mapView.style.width = `${part * 100}%`;
    mapView.style.left = all > 0 ? `${(el.scrollLeft / all) * 100}%` : "0";
  };

  const paintMap = () => {
    // Boxes are updated in place: a rebuilt box would lose a click that is in progress.
    const boxes = [...map.querySelectorAll<HTMLButtonElement>(".scroll-map-col")];
    while (boxes.length > shown.length) boxes.pop()!.remove();
    while (boxes.length < shown.length) {
      const i = boxes.length;
      const b = document.createElement("button");
      b.onclick = () => {
        const hit = shown[i];
        if (!hit) return;
        hit.col.onSelect();
        reveal(hit, true);
      };
      map.insertBefore(b, mapView);
      boxes.push(b);
    }
    shown.forEach((s, i) => {
      boxes[i].className = `scroll-map-col${s.col.active ? " active" : ""}`;
      boxes[i].title = s.col.title;
      boxes[i].style.flexGrow = String(s.col.width);
    });
    const screens = shown.reduce((sum, s) => sum + s.col.width, 0);
    map.style.width = `${Math.round(Math.min(MAP_MAX, screens * MAP_SCREEN))}px`;
    paintMapView();
  };

  const onWheel = (e: WheelEvent) => {
    // Sideways movement over a terminal or a pane header. Editors scroll their own long lines.
    const t = e.target as HTMLElement | null;
    const header = t?.closest(".pane-header");
    if (!header && !t?.closest(".term-host")) return;
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey || header ? e.deltaY : 0;
    if (!dx) return;
    e.preventDefault();
    e.stopPropagation();
    el.scrollLeft += dx;
  };
  el.addEventListener("wheel", onWheel, { capture: true, passive: false });
  el.addEventListener("scroll", paintMapView);
  const ro = new ResizeObserver(paintMapView);
  ro.observe(el);

  const startDrag = (ev: MouseEvent, colEl: HTMLElement, handle: HTMLElement) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const rect = colEl.getBoundingClientRect();
    const total = Math.max(1, el.clientWidth);
    let width = rect.width / total;
    let moved = false;
    handle.classList.add("dragging");
    document.body.classList.add("is-resizing");
    document.body.style.cursor = "col-resize";
    const onMove = (m: MouseEvent) => {
      moved = true;
      width = Math.min(1, Math.max(0.2, (m.clientX - rect.left) / total));
      const snap = m.shiftKey ? undefined : SNAPS.find((s) => Math.abs(width - s) <= SNAP_RANGE);
      if (snap) width = snap;
      ghost.showGhost(true, rect.left + width * total, rect.top, rect.height, {
        snapped: Boolean(snap),
        ratio: width,
        label: `${Math.round(width * 100)}%`,
      });
    };
    const stop = (commit: boolean) => {
      endDrag = null;
      ghost.hideGhost();
      handle.classList.remove("dragging");
      document.body.classList.remove("is-resizing");
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onBlur);
      if (commit && moved) shown.find((s) => s.el === colEl)?.col.onWidth(width);
    };
    const onUp = () => stop(true);
    const onBlur = () => stop(false);
    endDrag = onBlur;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onBlur);
  };

  const buildColumn = (col: StripColumn): HTMLElement => {
    const colEl = h("div", "scroll-col");
    const slot = h("div", "split-slot");
    slot.style.flex = "1 1 0px";
    slot.appendChild(col.build());
    const handle = h("div", "split-handle row", {
      title: "Drag to change this column's width (hold Shift for free) · Double-click for half",
    });
    handle.onmousedown = (ev) => startDrag(ev, colEl, handle);
    handle.ondblclick = () => shown.find((s) => s.el === colEl)?.col.onWidth(0.5);
    colEl.append(slot, handle);
    return colEl;
  };

  return {
    el,
    map,
    sync: (cols, park) => {
      const old = new Map(shown.map((s) => [s.key, s]));
      const wanted = new Set(cols.map((c) => c.key));
      const dropped = shown.filter((s) => !wanted.has(s.key));
      let changed = dropped.length > 0;
      shown = shown.filter((s) => wanted.has(s.key));
      if (dropped.length > 0) {
        park();
        for (const s of dropped) s.el.remove();
      }
      shown = cols.map((col, i) => {
        const colEl = old.get(col.key)?.el ?? buildColumn(col);
        if (el.children[i] !== colEl) {
          el.insertBefore(colEl, el.children[i] ?? null);
          changed = true;
        }
        const basis = `${+(col.width * 100).toFixed(3)}%`;
        if (colEl.dataset.width !== basis) {
          colEl.dataset.width = basis;
          colEl.style.flex = `0 0 ${basis}`;
          changed = true;
        }
        return { key: col.key, el: colEl, col };
      });
      // A lone column has nothing to resize against.
      el.classList.toggle("single", cols.length === 1);
      paintMap();
      return changed;
    },
    holds: (paneId) => shown.some((s) => s.col.paneIds.includes(paneId)),
    reveal: (paneId, smooth) => {
      const hit = shown.find((s) => s.col.paneIds.includes(paneId));
      if (hit && el.isConnected) reveal(hit, smooth);
    },
    dispose: () => {
      endDrag?.();
      ro.disconnect();
      map.remove();
      el.removeEventListener("wheel", onWheel, { capture: true });
      el.removeEventListener("scroll", paintMapView);
    },
  };
}
