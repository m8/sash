import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import type { HcMachine, HcTerminal } from "../api";
import { backgroundAgents, isHelpersPane, registerHelpersPane } from "../panes/helpers";
import { createTabBar, tabsOf } from "../panes/pane_tabs";
import { getPanePlugin, registerPane, type PaneContext } from "../panes/registry";
import { collectLeafIds, store } from "../store";
import { viewStage } from "../ui/view_label";

const agent = (address: string, parent: string | null = null, over: Partial<HcTerminal> = {}): HcTerminal => ({
  address, parent, agent: "claude-code", state: "live", status: "working", ...over,
});
const up: HcMachine[] = [{ name: "box3", state: "connected" }];
const tick = (terminals: HcTerminal[], machines = up) => {
  store.setHcData(terminals, machines);
  store.syncHelperPanes();
};
const view = () => store.activeView()!;
const helperPane = () => Object.values(view().panes).find(isHelpersPane);
let parentPane = "";

beforeEach(() => {
  store.setHcData([], up);
  store.state.views = []; // the same addresses are used in each test
  const sp = store.addSpace("atlas", "box3", `/home/dev/${Math.random()}`);
  store.selectSpace(sp.id);
  store.openTerminalPane({ title: "Claude", address: "box3/t1", machine: "box3", cwd: "/home/dev/atlas", isAgent: true });
  parentPane = view().activePaneId!;
});

describe("the pane of started agents", () => {
  const one = [agent("box3/t1"), agent("box3/t2", "box3/t1", { name: "review" })];

  it("opens below the agent that started them, once, and leaves the focus", () => {
    tick([agent("box3/t1")]);
    expect(helperPane()).toBeUndefined();
    tick(one);
    expect(view().root).toMatchObject({ kind: "split", dir: "col", ratio: 0.6, a: { paneId: parentPane }, b: { paneId: helperPane()!.id } });
    expect(view().activePaneId).toBe(parentPane);
    tick([...one, agent("box3/t3", "box3/t2")]); // started by a started agent
    expect(collectLeafIds(view().root)).toHaveLength(2);
  });

  it("opens folded, and a tab, the button or the menu opens it", () => {
    tick(one);
    const p = helperPane()!;
    expect(p.folded).toBe(true);
    store.selectHelper(view().id, p.id, "box3/t2");
    expect(p.folded).toBe(false);
    store.togglePaneFold(view().id, p.id);
    expect(p.folded).toBe(true);
    expect(view().activePaneId).toBe(parentPane); // the keyboard goes back
    store.closePane(view().id, p.id);
    store.openHelpersPane(view().id, parentPane);
    expect(helperPane()!.folded).toBe(false);
  });

  it("does not leave a View of title bars only", () => {
    const parent = view().panes[parentPane];
    if (parent.type === "terminal") parent.folded = true;
    tick(one);
    expect(helperPane()!.folded).toBe(false);
  });

  it("does not open for a shell, nor for a program that is no agent", () => {
    tick([agent("box3/t1"), agent("box3/t2", "box3/t1", { agent: "bash", status: null })]);
    tick([agent("box3/t1", null, { agent: "zsh", status: null }), agent("box3/t3", "box3/t1")]);
    expect(helperPane()).toBeUndefined();
  });

  it("stays closed until the agent starts a new one", () => {
    tick(one);
    store.closePane(view().id, helperPane()!.id);
    tick(one);
    expect(helperPane()).toBeUndefined();
    tick([...one, agent("box3/t4", "box3/t1")]);
    expect(helperPane()).toBeDefined();
  });

  it("closes after the last one ended, but not while the machine is away", () => {
    tick(one);
    tick([], [{ name: "box3", state: "unreachable" }]);
    expect(helperPane()).toBeDefined();
    store.focusPane(view().id, helperPane()!.id);
    tick([agent("box3/t1")]);
    expect(helperPane()).toBeUndefined();
    expect(view().activePaneId).toBe(parentPane);
  });

  it("does not switch the View when it opens in another one", () => {
    const first = view().id;
    store.createView(view().spaceId, "View 2");
    const second = view().id;
    tick(one);
    expect(view().id).toBe(second);
    expect(Object.values(store.state.views.find((v) => v.id === first)!.panes).some(isHelpersPane)).toBe(true);
  });

  it("opening such an agent goes to its tab instead of a second pane", () => {
    tick([...one, agent("box3/t3", "box3/t1")]);
    store.openTerminalPane({ title: "Claude", address: "box3/t3", machine: "box3", cwd: null, isAgent: true });
    expect(helperPane()!.props.active).toBe("box3/t3");
    expect(view().activePaneId).toBe(helperPane()!.id);
    expect(Object.keys(view().panes)).toHaveLength(2);
  });

  it("marks the View when a started agent waits for the user", () => {
    const list = [agent("box3/t1"), agent("box3/t2", "box3/t1", { status: "blocked" })];
    tick(list);
    expect(viewStage(view(), list, () => false)).toBe("blocked");
  });
});

describe("its tabs", () => {
  it("can be dragged out as a pane of their own", () => {
    tick([agent("box3/t1"), agent("box3/t2", "box3/t1", { name: "review" }), agent("box3/t3", "box3/t1")]);
    const p = helperPane()!;
    store.moveTab(view().id, { paneId: p.id, address: "box3/t2" }, parentPane, "right");
    expect(view().panes[view().activePaneId!]).toMatchObject({ type: "terminal", address: "box3/t2", title: "review", isAgent: true });
    expect(tabsOf(view(), p.id).map((t) => t.address)).toEqual(["box3/t3"]);
  });

  it("connect only the tab in front, keep it when hidden, and free all in the end", () => {
    const log: string[] = [];
    registerPane({
      type: "terminal",
      label: "Terminal",
      mount: (_el, p) => {
        const a = String(p.props.address);
        log.push(`mount ${a}`);
        return { setVisible: (v) => log.push(`${v ? "show" : "hide"} ${a}`), dispose: () => log.push(`dispose ${a}`) };
      },
    });
    registerHelpersPane();
    const list = [agent("box3/t1"), agent("box3/t2", "box3/t1", { name: "review" }), agent("box3/t3", "box3/t1", { status: "done" })];
    tick(list);
    const p = helperPane()!;
    const body = document.createElement("div");
    const bar = createTabBar(view().id, p.id, { stage: (t) => t.status ?? "", closePane: () => {}, paneMenu: () => {} });
    bar.sync();
    const unsub = store.subscribe(() => bar.sync());
    const inst = getPanePlugin("helpers")!.mount(
      body, { id: p.id, type: "helpers", title: p.title, props: p.props },
      { viewId: view().id, openPdf: () => {}, closeSelf: () => {} } as PaneContext,
    );
    const tabs = () => [...bar.el.querySelectorAll<HTMLElement>(".doc-tab")];
    expect(tabs().map((t) => t.textContent)).toEqual(["review", "box3/t3"]);
    expect(bar.el.querySelector(".doc-tab-icon.done")).not.toBeNull();
    expect(log).toEqual([]); // folded: nothing is connected
    store.togglePaneFold(view().id, p.id);
    expect(log).toEqual(["mount box3/t2", "show box3/t2"]);

    log.length = 0;
    tabs()[1].click();
    expect(log.filter((x) => x !== "show box3/t3")).toEqual(["mount box3/t3", "hide box3/t2"]);
    expect(tabs()[1].classList.contains("active")).toBe(true);

    log.length = 0;
    tick([list[0], list[1]]); // t3 ended: back to the first tab
    expect(log).toContain("dispose box3/t3");
    expect(log.at(-1)).toBe("show box3/t2");
    expect(body.children).toHaveLength(1);

    log.length = 0;
    inst.dispose();
    store.setHcData([], up);
    expect(log).toEqual(["dispose box3/t2"]);
    unsub();
  });
});

describe("agents without a tab", () => {
  it("lists the live agents of the Space that no pane shows", () => {
    const sp = store.activeSpace();
    const here = { cwd: `${sp.cwd}/paper` };
    const names = () => backgroundAgents(sp.id, store.state.terminals, store.state.views).map((t) => t.address);
    tick([
      agent("box3/t1", null, here), // has a pane
      agent("box3/t2", "box3/t1", here), // in the pane of started agents
      agent("box3/t3", null, here),
      agent("box3/t4", null, { cwd: "/home/dev", foreground: { cwd: sp.cwd } }), // went to the folder after its start
      agent("box3/t5", null, { ...here, state: "finished" }),
      agent("box3/t6", null, { ...here, agent: "bash", status: undefined }),
      agent("box3/t7", null, { cwd: "/srv/other" }),
      agent("t8", null, here), // the same folder on another machine
    ]);
    expect(names()).toEqual(["box3/t3", "box3/t4"]);
    store.closePane(view().id, parentPane); // the agent keeps running
    expect(names()).toContain("box3/t1");
  });
});

describe("moving to another tab or Space", () => {
  it("moves a terminal into another tab of the Space, and an empty tab closes", () => {
    const a = view();
    const b = store.createView(a.spaceId);
    store.openTerminalPane({ title: "shell", address: "box3/t9", machine: "box3", cwd: "/home/dev", isAgent: false });
    store.moveTerminal(a.id, parentPane, { viewId: b.id });
    expect(store.viewsInSpace(a.spaceId)).toEqual([b]);
    expect(view()).toBe(b);
    expect(Object.values(b.panes).map((p) => p.type === "terminal" && p.address)).toEqual(["box3/t9", "box3/t1"]);
    expect(collectLeafIds(b.root)).toHaveLength(2);
    store.moveTerminal(b.id, b.activePaneId!, { spaceId: b.spaceId }); // back to a tab of its own
    expect(store.viewsInSpace(b.spaceId)).toHaveLength(2);
    expect(collectLeafIds(view().root)).toHaveLength(1);
  });

  it("merges two tabs: both layouts stay, side by side or stacked", () => {
    const a = view();
    store.openDoc({ kind: "editor", title: "a.ts", path: "/home/dev/a.ts", machine: null });
    store.openDoc({ kind: "editor", title: "b.ts", path: "/home/dev/b.ts", machine: null });
    const b = store.createView(a.spaceId);
    store.openTerminalPane({ title: "shell", address: "box3/t9", machine: "box3", cwd: "/home/dev", isAgent: false });
    const [oldRoot, oldDocs] = [b.root, store.docIds({ viewId: a.id })];
    store.mergeViews(a.id, b.id);
    expect(store.viewsInSpace(b.spaceId)).toEqual([b]);
    expect(view()).toBe(b);
    expect(b.root).toMatchObject({ kind: "split", dir: "row", a: oldRoot, b: { kind: "split" } });
    expect(collectLeafIds(b.root).sort()).toEqual(Object.keys(b.panes).sort());
    for (const [id, p] of Object.entries(b.panes)) expect(p.id).toBe(id);
    const docs = Object.values(b.panes).find((p) => p.type === "docs")!;
    expect(docs).toMatchObject({ docs: [{ title: "a.ts" }, { title: "b.ts" }] });
    if (docs.type === "docs") expect(docs.docs.find((d) => d.id === docs.activeDocId)?.title).toBe("b.ts");
    expect(store.docIds({ viewId: b.id }).some((d) => oldDocs.includes(d))).toBe(false);

    const c = store.createView(b.spaceId); // an empty one adds nothing
    store.mergeViews(c.id, b.id, "outer-top");
    expect(collectLeafIds(b.root)).toHaveLength(3);
    const d = store.createView(b.spaceId);
    store.mergeViews(b.id, d.id, "outer-top"); // into an empty one
    expect(collectLeafIds(d.root)).toHaveLength(3);
  });

  it("moves a whole tab with everything in it", () => {
    const from = store.activeSpace();
    const to = store.addSpace("birch", "box3", `/home/dev/${Math.random()}`);
    store.selectSpace(from.id);
    const v = view();
    store.moveViewToSpace(v.id, to.id);
    expect(store.state.activeSpaceId).toBe(to.id);
    expect(view()).toBe(v);
    expect(v.panes[parentPane]).toMatchObject({ address: "box3/t1" });
    store.selectSpace(from.id);
    expect(view().spaceId).toBe(from.id); // the Space that lost its last tab still opens
  });

  it("moves one terminal of a split, with the agents it started", () => {
    const from = store.activeSpace();
    const to = store.addSpace("cedar", null, `/home/dev/${Math.random()}`);
    store.selectSpace(from.id);
    store.openTerminalPane({ title: "shell", address: "box3/t9", machine: "box3", cwd: from.cwd, isAgent: false });
    const old = view();
    const both = [agent("box3/t1"), agent("box3/t2", "box3/t1"), agent("box3/t9", null, { agent: "bash", status: undefined })];
    tick(both);
    store.moveTerminal(old.id, parentPane, { spaceId: to.id });
    tick(both);
    expect(Object.values(old.panes).map((p) => p.type === "terminal" && p.address)).toEqual(["box3/t9"]);
    expect(view().spaceId).toBe(to.id);
    expect(Object.values(view().panes).find((p) => p.type === "terminal")).toMatchObject({ address: "box3/t1", machine: "box3" });
    expect(helperPane()!.props.parent).toBe("box3/t1");
    expect(collectLeafIds(view().root)).toHaveLength(2);
  });
});
