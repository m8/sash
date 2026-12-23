import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { api } from "../api";
import { createDocGroupPane, type DocGroupHandle } from "../panes/doc_group";
import { trackDoc } from "../panes/unsaved";
import { store } from "../store";

describe("document tab menu", () => {
  let group: DocGroupHandle;
  let viewId = "";
  let paneId = "";
  let unsubscribe = () => {};
  const pane = () => {
    const p = store.state.views.find((v) => v.id === viewId)?.panes[paneId];
    return p?.type === "docs" ? p : undefined;
  };
  const titles = () => pane()?.docs.map((d) => d.title) ?? [];
  const open = (title: string) => {
    const tab = [...group.frame.querySelectorAll(".doc-tab-title")].find((t) => t.textContent === title)!;
    tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return [...document.querySelectorAll<HTMLElement>(".ctx-item")];
  };
  const choose = async (title: string, label: string) => {
    open(title).find((i) => i.textContent === label)!.click();
    await Promise.resolve();
  };

  beforeEach(() => {
    const sp = store.addSpace("proj", "box", "/work/proj");
    for (const f of ["a.ts", "b.ts", "c.ts"]) {
      store.openDoc({ kind: "editor", title: f, path: `/work/proj/src/${f}`, machine: "box" }, { spaceId: sp.id });
    }
    const view = store.activeView()!;
    viewId = view.id;
    paneId = view.activePaneId!;
    group = createDocGroupPane(viewId, paneId, { openPdf: () => {}, onSplit: () => {}, onNewTab: () => {}, tabs: { stage: () => "", closePane: () => {}, paneMenu: () => {} } });
    const sync = () => {
      const p = pane();
      if (p) group.sync(p, true);
    };
    sync();
    unsubscribe = store.subscribe(sync);
  });

  afterEach(() => {
    unsubscribe();
    group.dispose();
    expect(document.querySelector(".ctx-menu")).toBeNull();
    store.removeSpace(store.state.activeSpaceId);
    vi.restoreAllMocks();
  });

  it("shows the folder only for files with the same name", () => {
    const folders = () => [...group.frame.querySelectorAll(".doc-tab-folder")].map((f) => f.textContent);
    expect(folders()).toEqual([]);
    store.openDoc({ kind: "editor", title: "a.ts", path: "/work/proj/tests/a.ts", machine: "box" }, { spaceId: store.activeView()!.spaceId });
    expect(folders()).toEqual(["src", "tests"]);
  });

  it("copies the full path and the path inside the Space", async () => {
    const copy = vi.spyOn(api, "clipboardWrite").mockResolvedValue(undefined as never);
    await choose("b.ts", "Copy Path");
    await choose("b.ts", "Copy Relative Path");
    expect(copy.mock.calls.map((c) => c[0])).toEqual(["/work/proj/src/b.ts", "src/b.ts"]);
  });

  it("closes the others, or the tabs to the right", async () => {
    await choose("b.ts", "Close to the Right");
    expect(titles()).toEqual(["a.ts", "b.ts"]);
    expect(open("b.ts").some((i) => i.textContent === "Close to the Right")).toBe(false);
    await choose("a.ts", "Close Others");
    expect(titles()).toEqual(["a.ts"]);
    expect(pane()!.activeDocId).toBe(pane()!.docs[0].id);
  });

  it("asks before closing a file with unsaved text", async () => {
    const id = pane()!.docs[2].id;
    const untrack = trackDoc(id, { title: "c.ts", isDirty: () => true, save: async () => true });
    await choose("a.ts", "Close All");
    expect(titles()).toHaveLength(3);
    const cancel = [...document.querySelectorAll<HTMLElement>(".dialog-foot .btn")].find((b) => b.textContent === "Cancel")!;
    cancel.click();
    await Promise.resolve();
    expect(titles()).toHaveLength(3);
    untrack();
  });

  it("opens the file again in a split and keeps the tab", async () => {
    await choose("a.ts", "Open in Split");
    const docs = Object.values(store.state.views.find((v) => v.id === viewId)!.panes).filter((p) => p.type === "docs");
    expect(docs).toHaveLength(2);
    expect(titles()).toHaveLength(3);
  });
});
