import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { collectLeafIds, store, type PaneModel } from "../store";

const term = (address: string, dir?: "row" | "col", isAgent = true) => {
  store.openTerminalPane({ title: address, address, machine: null, cwd: "/w", isAgent, dir });
  return store.activeView()!.activePaneId!;
};
const undo = () => {
  const item = store.takeClosed();
  if (item) store.restoreClosed(item);
  return item;
};
const layout = () => JSON.stringify(store.activeView()!.root);

describe("undo close", () => {
  beforeEach(() => {
    while (store.takeClosed());
    const sp = store.addSpace("w", null, `/w/${Math.random()}`);
    store.selectSpace(sp.id);
  });

  it("puts a pane back into the same split", () => {
    term("a1");
    const b = term("a2", "col");
    term("a3", "row");
    const v = store.activeView()!;
    const before = layout();
    store.rememberClosed(v.id, b);
    store.closePane(v.id, b);
    expect(layout()).not.toBe(before);
    undo();
    expect(layout()).toBe(before);
    expect(v.activePaneId).toBe(b);
  });

  it("puts a pane beside the active one when the layout changed meanwhile", () => {
    const a = term("b1");
    const b = term("b2", "row");
    const v = store.activeView()!;
    store.rememberClosed(v.id, b);
    store.closePane(v.id, b);
    const c = term("b3", "col");
    undo();
    expect(collectLeafIds(v.root).sort()).toEqual([a, b, c].sort());
    expect(Object.keys(v.panes).sort()).toEqual([a, b, c].sort());
  });

  it("brings a View back at its place, and replaces the empty View left behind", () => {
    term("c1");
    const v = store.activeView()!;
    const sp = v.spaceId;
    store.rememberClosed(v.id);
    store.closeView(v.id);
    expect(store.viewsInSpace(sp).map((x) => x.root)).toEqual([null]);
    undo();
    expect(store.viewsInSpace(sp).map((x) => x.id)).toEqual([v.id]);
    expect(store.activeView()!.id).toBe(v.id);
  });

  it("the last pane of a View brings the View back with it", () => {
    term("d1");
    const second = store.createView(undefined, "Second");
    const p = term("d2");
    store.rememberClosed(second.id, p);
    store.closePane(second.id, p);
    expect(store.state.views.some((x) => x.id === second.id)).toBe(false);
    undo();
    expect(store.activeView()).toMatchObject({ id: second.id, name: "Second", activePaneId: p });
  });

  it("a stopped shell comes back without its address, with the folder it was in", () => {
    term("e1");
    const p = term("e2", "row", false);
    const v = store.activeView()!;
    store.rememberClosed(v.id, p, { [p]: "/w/deep" });
    store.closePane(v.id, p);
    expect(store.takeClosed()!.view.panes[p]).toMatchObject({ address: null, cwd: "/w/deep" });
  });

  it("does not open an agent twice when it is already open again", () => {
    term("f1");
    const p = term("f2");
    const v = store.activeView()!;
    store.rememberClosed(v.id, p);
    store.closePane(v.id, p);
    const again = term("f2");
    undo();
    const hits = Object.values(v.panes).filter((x: PaneModel) => x.type === "terminal" && x.address === "f2");
    expect(hits.map((x) => x.id)).toEqual([again]);
    expect(v.activePaneId).toBe(again);
  });

  it("the last closed file tab brings its pane back with the file", () => {
    term("g1");
    store.openDoc({ kind: "editor", title: "a.ts", path: "/w/a.ts", machine: null });
    const v = store.activeView()!;
    const pane = v.activePaneId!;
    const docs = v.panes[pane] as Extract<PaneModel, { type: "docs" }>;
    store.closeDoc(v.id, pane, docs.docs[0].id);
    expect(v.panes[pane]).toBeUndefined();
    undo();
    expect((v.panes[pane] as typeof docs).docs.map((d) => d.path)).toEqual(["/w/a.ts"]);
  });

  it("skips a View whose Space is gone, and keeps only the last ten", () => {
    term("h1");
    const v = store.activeView()!;
    for (let i = 0; i < 12; i++) store.rememberClosed(v.id);
    let n = 0;
    while (store.takeClosed()) n++;
    expect(n).toBe(10);
    store.rememberClosed(v.id);
    store.removeSpace(v.spaceId);
    expect(store.takeClosed()).toBeNull();
  });
});
