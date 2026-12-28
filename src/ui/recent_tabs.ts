import { selectTab, tabsOf, type PaneTab } from "../panes/pane_tabs";
import { store, type ViewModel } from "../store";
import { h } from "./dom";
import { viewIcon, viewName } from "./view_label";

// Ctrl+Tab: back to the place used before, in any Space. A place is another View, or a tab behind the one in
// front in the open View. What is on the screen already is left out. While the key is held, a list shows them.

interface Place {
  key: string;
  icon: string;
  name: string;
  space: string;
  go: () => void;
}

const LIST_DELAY = 150; // a short press shows no list

const keyOf = (t: PaneTab) => t.docId ?? t.address ?? t.paneId;

/** Every tab of a View once: the panes of one place in the layout share their row of tabs. */
const allTabs = (v: ViewModel) =>
  [...new Map(Object.keys(v.panes).flatMap((id) => tabsOf(v, id)).map((t) => [keyOf(t), t])).values()];

/** The places used since the start, the last one first. */
let used: string[] = [];
let open: { places: Place[]; at: number; el: HTMLElement | null; timer: number } | null = null;

const note = () => {
  const view = store.activeView();
  if (!view) return;
  const front = allTabs(view).filter((t) => t.front).map(keyOf);
  if (used[0] === view.id && front.every((k, i) => used[i + 1] === k)) return;
  used = [...new Set([view.id, ...front, ...used])].slice(0, 200);
};

/** What is open now, then the places used last, then the other tabs of this View, then the other Views. */
function recentPlaces(): Place[] {
  const { spaces, views, mruViews, terminals } = store.state;
  const now = store.activeView();
  if (!now) return [];
  const spaceOf = (v: ViewModel) => spaces.find((s) => s.id === v.spaceId);
  const view = (v: ViewModel): Place => ({
    key: v.id,
    icon: viewIcon(v),
    name: viewName(v, terminals, true),
    space: spaceOf(v)?.name ?? "",
    go: () => store.selectView(v.id),
  });
  const tabs = allTabs(now)
    .filter((t) => !t.front)
    .map((t): Place => ({ key: keyOf(t), icon: t.icon, name: t.title, space: spaceOf(now)?.name ?? "", go: () => selectTab(now.id, t) }));
  const age = (id: string) => (mruViews.includes(id) ? mruViews.indexOf(id) : mruViews.length);
  const others = views
    .filter((v) => {
      const sp = spaceOf(v);
      // Empty Views, and the Spaces that the sidebar does not show, only after a visit.
      return v !== now && sp && (used.includes(v.id) || (v.root && !sp.hidden && !sp.memory));
    })
    .sort((a, b) => age(a.id) - age(b.id))
    .map(view);
  const all = [...tabs, ...others];
  const last = used.flatMap((key) => all.find((p) => p.key === key) ?? []);
  return [view(now), ...new Set([...last, ...all])];
}

function draw() {
  if (!open) return;
  open.el ??= document.body.appendChild(h("div", "recent-list"));
  open.el.replaceChildren(
    ...open.places.map((p, i) => {
      const row = h("div", `recent-row${i === open!.at ? " active" : ""}`);
      row.append(
        h("span", "recent-icon", { innerHTML: p.icon }),
        h("span", "recent-name", { textContent: p.name }),
        h("span", "recent-space", { textContent: p.space }),
      );
      row.onmousedown = (e) => {
        e.preventDefault();
        if (open) open.at = i;
        endRecent();
      };
      return row;
    }),
  );
  open.el.children[open.at]?.scrollIntoView?.({ block: "nearest" });
}

/** Goes `delta` places on in the list. `endRecent` opens the chosen one. */
export function stepRecent(delta: number) {
  if (!open) {
    note();
    const places = recentPlaces();
    if (places.length < 2) return;
    open = { places, at: 0, el: null, timer: window.setTimeout(draw, LIST_DELAY) };
  }
  const n = open.places.length;
  open.at = (open.at + delta + n) % n;
  if (open.el) draw();
}

export function endRecent(choose = true) {
  if (!open) return;
  const { places, at, el, timer } = open;
  open = null;
  window.clearTimeout(timer);
  el?.remove();
  if (choose && at > 0) places[at].go();
}

export const recentIsOpen = () => open !== null;

/** Follows what the user looks at. */
export function trackRecent(): () => void {
  note();
  const stop = store.subscribe(note);
  return () => {
    stop();
    endRecent(false);
    used = [];
  };
}
