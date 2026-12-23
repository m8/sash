import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { createDocGroupPane, type DocGroupHandle } from "../panes/doc_group";
import { registerPane, type PaneContext } from "../panes/registry";
import { collectLeafIds, store, type PaneModel } from "../store";

type Docs = Extract<PaneModel, { type: "docs" }>;

describe("moving a tab to another pane", () => {
  const groups = new Map<string, DocGroupHandle>();
  const mounted: string[] = [];
  const disposed: string[] = [];
  const contexts = new Map<string, PaneContext>();
  let unsubscribe = () => {};
  let first = "";
  const view = () => store.activeView()!;
  const docs = (id: string) => view().panes[id] as Docs;
  const titles = (id: string) => docs(id).docs.map((d) => d.title);
  const tab = (id: string, title: string) => docs(id).docs.find((d) => d.title === title)!.id;

  // As main.ts does: end closed panes first, then draw the others.
  const draw = () => {
    for (const [id, g] of groups) {
      if (view().panes[id]) continue;
      groups.delete(id);
      g.dispose();
    }
    for (const p of Object.values(view().panes)) {
      if (p.type !== "docs") continue;
      if (!groups.has(p.id)) groups.set(p.id, createDocGroupPane(view().id, p.id, { openPdf: () => {}, onSplit: () => {}, onNewTab: () => {}, tabs: { stage: () => "", closePane: () => {}, paneMenu: () => {} } }));
      groups.get(p.id)!.sync(p, true);
    }
  };

  beforeEach(() => {
    mounted.length = disposed.length = 0;
    registerPane({
      type: "pdf",
      label: "Test viewer",
      mount: (el, pane, ctx) => {
        mounted.push(pane.title);
        contexts.set(pane.title, ctx);
        el.dataset.viewer = pane.title;
        return { dispose: () => void disposed.push(pane.title) };
      },
    });
    const sp = store.addSpace("proj", "box", "/work/proj");
    for (const f of ["a.pdf", "b.pdf", "c.pdf"]) {
      store.openDoc({ kind: "pdf", title: f, path: `/work/proj/${f}`, machine: "box" }, { spaceId: sp.id });
    }
    first = view().activePaneId!;
    draw();
    unsubscribe = store.subscribe(draw);
  });

  afterEach(() => {
    unsubscribe();
    for (const g of groups.values()) g.dispose();
    groups.clear();
    store.removeSpace(store.state.activeSpaceId);
  });

  it("gives the tab its own pane and keeps its viewer", () => {
    document.body.append(groups.get(first)!.frame);
    const el = document.querySelector('[data-viewer="b.pdf"]');
    store.moveTab(view().id, { paneId: first, docId: tab(first, "b.pdf") }, first, "right");
    const own = view().activePaneId!;
    expect(collectLeafIds(view().root)).toEqual([first, own]);
    expect([titles(first), titles(own)]).toEqual([["a.pdf", "c.pdf"], ["b.pdf"]]);
    expect(groups.get(own)!.frame.contains(el)).toBe(true);
    expect([mounted.length, disposed]).toEqual([3, []]);
    contexts.get("b.pdf")!.closeSelf(); // closes it in the pane where it is now
    return Promise.resolve().then(() => {
      expect(view().panes[own]).toBeUndefined();
      expect(disposed).toEqual(["b.pdf"]);
    });
  });

  it("joins the tabs of another pane, and an empty pane closes", () => {
    store.moveTab(view().id, { paneId: first, docId: tab(first, "c.pdf") }, first, "left");
    const own = view().activePaneId!;
    expect(collectLeafIds(view().root)).toEqual([own, first]);
    store.moveTab(view().id, { paneId: own, docId: tab(own, "c.pdf") }, first, "tab");
    expect(Object.keys(view().panes)).toEqual([first]);
    expect(titles(first)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    expect(docs(first).docs.find((d) => d.id === docs(first).activeDocId)?.title).toBe("c.pdf");
    expect([mounted.length, disposed]).toEqual([3, []]);
  });

  it("does nothing in the middle of its own pane or of a pane without tabs", () => {
    const before = JSON.stringify(view());
    store.moveTab(view().id, { paneId: first, docId: tab(first, "a.pdf") }, first, "tab");
    store.moveTab(view().id, { paneId: first, docId: tab(first, "a.pdf") }, "gone", "left");
    expect(JSON.stringify(view())).toBe(before);
  });

  it("ends every viewer once when its tab closes", () => {
    store.moveTab(view().id, { paneId: first, docId: tab(first, "a.pdf") }, null, "outer-right");
    store.closePane(view().id, view().activePaneId!);
    store.closePane(view().id, first);
    expect([...disposed].sort()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
  });
});
