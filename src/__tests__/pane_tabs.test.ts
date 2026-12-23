import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { selectTab, tabsOf } from "../panes/pane_tabs";
import { collectLeafIds, collectLeaves, collectPaneIds, store, visiblePanes } from "../store";
import { smartNavigate } from "../ui/shortcuts";

const view = () => store.activeView()!;
let n = 0;
const terminal = (over: Partial<Parameters<typeof store.openTerminalPane>[0]> = {}) => {
  store.openTerminalPane({ title: "sh", address: `box3/p${++n}`, machine: "box3", cwd: `/home/dev/f${n}`, isAgent: false, ...over });
  return view().activePaneId!;
};
const file = (name: string, split = false) => {
  store.openDoc({ kind: "editor", title: name, path: `/home/dev/atlas/${name}`, machine: "box3" }, { splitNewPane: split });
  return view().activePaneId!;
};
const titles = (paneId: string) => tabsOf(view(), paneId).map((t) => (t.front ? `[${t.title}]` : t.title));
/** Every pane has exactly one place, and the active pane is in front. */
const check = () => {
  expect(collectPaneIds(view().root).sort()).toEqual(Object.keys(view().panes).sort());
  for (const l of collectLeaves(view().root)) {
    if (l.tabs) expect(l.tabs.length > 1 && l.tabs.includes(l.paneId)).toBe(true);
  }
  if (view().activePaneId) expect(collectLeafIds(view().root)).toContain(view().activePaneId);
};

let a = "";
beforeEach(() => {
  store.state.views = [];
  n = 0;
  const sp = store.addSpace("atlas", "box3", `/home/dev/${Math.random()}`);
  store.selectSpace(sp.id);
  a = terminal();
});

describe("several terminals in one pane", () => {
  it("opens a terminal as a tab, and the tab in front is the visible pane", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    check();
    expect(collectLeafIds(view().root)).toEqual([b]);
    expect(titles(b)).toEqual(["f1", "[f2]"]);
    selectTab(view().id, tabsOf(view(), b)[0]);
    expect(visiblePanes(view()).map((p) => p.id)).toEqual([a]);
    check();
  });

  it("opening a terminal that is behind another tab brings it to the front", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    terminal({ address: "box3/p1" });
    expect(visiblePanes(view()).map((p) => p.id)).toEqual([a]);
    expect(Object.keys(view().panes)).toEqual([a, b]);
  });

  it("closing the front tab shows its neighbour, and undo puts it back in its place", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    const c = terminal({ asTab: true, targetPaneId: a });
    const other = terminal({ targetPaneId: a, dir: "row" });
    store.focusPane(view().id, b);
    store.rememberClosed(view().id, b);
    store.closePane(view().id, b);
    expect(view().activePaneId).toBe(c);
    expect(collectLeafIds(view().root)).toEqual([c, other]);
    check();
    store.restoreClosed(store.takeClosed()!);
    expect(collectPaneIds(view().root)).toEqual([a, b, c, other]);
    expect(view().activePaneId).toBe(b);
    check();
  });

  it("undo of a closed View brings back the hidden tabs too", () => {
    terminal({ asTab: true, targetPaneId: a });
    const id = view().id;
    store.createView(view().spaceId, "View 2");
    store.rememberClosed(id);
    store.closeView(id);
    store.restoreClosed(store.takeClosed()!);
    expect(titles(a)).toEqual(["f1", "[f2]"]);
    check();
  });

  it("the arrow keys step through the tabs", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    smartNavigate("left");
    expect(view().activePaneId).toBe(a);
    smartNavigate("right");
    expect(view().activePaneId).toBe(b);
  });

  it("a zoomed pane stays zoomed when its tab changes", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    terminal({ targetPaneId: a, dir: "row" });
    store.focusPane(view().id, b);
    store.toggleZoomPane();
    store.focusPane(view().id, a);
    expect(view().zoomedPaneId).toBe(a);
    store.closePane(view().id, a);
    expect(view().zoomedPaneId).toBe(b);
  });
});

describe("a folded pane with tabs", () => {
  it("opens when a tab is chosen, and stays open when the front tab closes", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    terminal({ targetPaneId: a, dir: "col" });
    store.focusPane(view().id, b);
    store.togglePaneFold(view().id, b);
    expect(view().panes[b]).toMatchObject({ folded: true });
    store.focusPane(view().id, a);
    expect(view().panes[a]).toMatchObject({ folded: false });
    store.closePane(view().id, a);
    expect(view().panes[b]).toMatchObject({ folded: false });
  });
});

describe("moving", () => {
  it("a tab gets its own pane and joins another one again", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    store.moveTab(view().id, { paneId: b }, b, "left"); // dragged to an edge of the pane that shows it
    expect(collectLeafIds(view().root)).toEqual([b, a]);
    check();
    store.moveTab(view().id, { paneId: b }, a, "tab");
    expect(titles(a)).toEqual(["f1", "[f2]"]);
    check();
  });

  it("files next to a terminal join the files there, or make their own", () => {
    const docs = file("one.ts");
    store.moveTab(view().id, { paneId: a }, docs, "tab");
    expect(titles(docs)).toEqual(["one.ts", "[f1]"]);
    const other = file("two.ts", true);
    store.moveTab(view().id, tabsOf(view(), other)[0], a, "tab");
    expect(titles(docs)).toEqual(["one.ts", "[two.ts]", "f1"]);
    expect(view().activePaneId).toBe(docs);
    check();
  });

  it("a file joins a pane that has only terminals", () => {
    file("one.ts");
    const docs = file("two.ts");
    store.moveTab(view().id, tabsOf(view(), docs)[1], a, "tab");
    expect(titles(a)).toEqual(["f1", "[two.ts]"]);
    expect(titles(docs)).toEqual(["[one.ts]"]);
    check();
  });

  it("a pane moves, swaps and joins with all its tabs", () => {
    const b = terminal({ asTab: true, targetPaneId: a });
    const c = terminal({ targetPaneId: b, dir: "row" });
    store.movePane(view().id, b, c, "swap");
    expect(collectPaneIds(view().root)).toEqual([c, a, b]);
    store.movePane(view().id, b, null, "outer-left");
    expect(collectPaneIds(view().root)).toEqual([a, b, c]);
    check();
    store.movePane(view().id, b, c, "tab");
    expect(titles(c)).toEqual(["f3", "f1", "[f2]"]);
    check();
  });

  it("does nothing where the tab already is, and nothing to the only pane", () => {
    const before = JSON.stringify(view().root);
    store.moveTab(view().id, { paneId: a }, a, "right");
    store.moveTab(view().id, { paneId: a }, null, "outer-left");
    store.movePane(view().id, a, null, "outer-left");
    expect(JSON.stringify(view().root)).toBe(before);
    terminal({ asTab: true, targetPaneId: a });
    const two = JSON.stringify(view().root);
    store.moveTab(view().id, { paneId: a }, a, "tab");
    expect(JSON.stringify(view().root)).toBe(two);
  });

  it("the grid layouts and the scrolling columns keep the tabs", () => {
    terminal({ asTab: true, targetPaneId: a });
    terminal({ targetPaneId: a, dir: "row" });
    terminal({ dir: "col" });
    for (const preset of ["grid", "rows", "main-stack", "cols", "equalize", "scroll"] as const) {
      store.applyGridLayout(view().id, preset);
      check();
      expect(titles(a)).toHaveLength(2);
    }
    store.setColumnWidth(view().id, a, 0.8);
    store.focusPane(view().id, a);
    store.closePane(view().id, a);
    expect(Object.values(view().columnWidths!)).toContain(0.8);
    check();
  });
});

it("a layout saved before panes had tabs works as it is", () => {
  view().root = { kind: "split", id: "s", dir: "row", ratio: 0.5, a: { kind: "leaf", paneId: a }, b: { kind: "leaf", paneId: "x" } };
  view().panes.x = { id: "x", type: "docs", docs: [{ id: "d", kind: "editor", title: "x.ts", path: "/x.ts", machine: null }], activeDocId: "d" };
  store.moveTab(view().id, { paneId: "x", docId: "d" }, a, "tab");
  expect(titles(a)).toEqual(["f1", "[x.ts]"]);
  check();
});
