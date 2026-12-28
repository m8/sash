import type { PaneTab } from "../panes/pane_tabs";
import { selectTab, tabsOf } from "../panes/pane_tabs";
import { store } from "../store";

const keyOf = (t: PaneTab) => t.docId ?? t.address ?? t.paneId;

/** The tabs of the pane with the keyboard. */
const paneTabs = () => {
  const view = store.activeView();
  return view?.activePaneId ? { view, tabs: tabsOf(view, view.activePaneId) } : null;
};

/**
 * Ctrl+Tab: the tabs of the pane in use, the one used last first. A pane with one tab: the Views of the Space.
 * What it steps through, and the order, stay the same until `end`, when the key is released.
 */
export function createRecentTabs() {
  let used: string[] = [];
  let order: string[] | null = null;
  let views = false;

  const note = () => {
    const view = store.activeView();
    if (order || views || !view) return;
    // Also what the other panes show: it was seen, though the user did not click there.
    const shown = Object.keys(view.panes).flatMap((id) => tabsOf(view, id).filter((t) => t.front).map(keyOf));
    const front = paneTabs()?.tabs.find((t) => t.front);
    used = [...new Set([...(front ? [keyOf(front)] : []), ...used, ...shown])].slice(0, 100);
  };
  const unsubscribe = store.subscribe(note);
  note();

  return {
    step: (delta: number) => {
      const here = views ? null : paneTabs();
      const front = here?.tabs.find((t) => t.front);
      if (!here || !front || here.tabs.length < 2) {
        views = true;
        return store.stepRecentView(delta);
      }
      const keys = here.tabs.map(keyOf);
      order = [...new Set(order ?? [keyOf(front), ...used, ...keys])].filter((k) => keys.includes(k));
      const next = order[(order.indexOf(keyOf(front)) + delta + order.length) % order.length];
      selectTab(here.view.id, here.tabs.find((t) => keyOf(t) === next)!);
    },
    end: () => {
      if (views) store.endRecentViews();
      order = null;
      views = false;
      note();
    },
    dispose: unsubscribe,
  };
}
