import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({})),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { api } from "../api";
import { store } from "../store";
import { memoryExtension } from "../extensions/builtins/memory";
import { parseLastSync } from "../extensions/builtins/memory_section";
import { quotaExtension } from "../extensions/builtins/quota";
import { extensions } from "../extensions/sdk";
import { registerRailSection } from "../ui/rail_sections";
import { createSidebar } from "../ui/sidebar";

const onOpenMemory = vi.fn();
extensions.register(
  memoryExtension({ root: () => ({ machine: "box", dir: "/home/test/.config/agents" }), onOpen: onOpenMemory }),
  "built-in",
);
extensions.setEnabled("memory", true);
extensions.register(quotaExtension, "built-in");
extensions.setEnabled("quota", true);

function makeSidebar() {
  return createSidebar(callbacks());
}

function callbacks() {
  return {
    onNewSpace: vi.fn(),
    onEditSpace: vi.fn(),
    onRemoveSpace: vi.fn(),
    onPinSessionSpace: vi.fn(),
    onNewTerminal: vi.fn(),
    onNewAgent: vi.fn(),
    onOpenAgent: vi.fn(),
    onKillSession: vi.fn(),
    onInterruptAgent: vi.fn(),
    onOpenSettings: vi.fn(),
  };
}

describe("sidebar Agents section", () => {
  it("resizes by dragging the split handle, persists, and resets on double-click", () => {
    localStorage.removeItem("workbench.agentsHeight");
    const sidebar = makeSidebar();
    document.body.appendChild(sidebar.el);
    const split = sidebar.el.querySelector<HTMLElement>(".rail-split")!;
    const agents = sidebar.el.querySelector<HTMLElement>(".rail-agents")!;
    expect(split.nextElementSibling).toBe(agents);
    agents.getBoundingClientRect = () => ({ height: 200 }) as DOMRect;
    sidebar.el.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;

    // Dragging up by 100px makes Agents 100px taller.
    split.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientY: 500, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 400 }));
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(agents.style.flex).toBe("0 0 300px");
    expect(localStorage.getItem("workbench.agentsHeight")).toBe("300");

    // After mouseup, moves no longer resize.
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 100 }));
    expect(agents.style.flex).toBe("0 0 300px");

    split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(agents.style.flex).toBe("");
    expect(localStorage.getItem("workbench.agentsHeight")).toBeNull();
    sidebar.el.remove();
  });

  it("clicking the Agents header collapses it to the bottom and back", () => {
    localStorage.removeItem("workbench.agentsCollapsed");
    const sidebar = makeSidebar();
    const head = sidebar.el.querySelector<HTMLElement>(".rail-agents-head")!;
    const agents = sidebar.el.querySelector<HTMLElement>(".rail-agents")!;
    const split = sidebar.el.querySelector<HTMLElement>(".rail-split")!;
    head.click();
    expect(agents.classList.contains("collapsed")).toBe(true);
    expect(split.style.display).toBe("none");
    expect(localStorage.getItem("workbench.agentsCollapsed")).toBe("1");
    head.click();
    expect(agents.classList.contains("collapsed")).toBe(false);
    expect(split.style.display).toBe("");
  });

  it("says what an unconnected machine is doing", () => {
    const sidebar = makeSidebar();
    const state = () => sidebar.el.querySelector(".machine-group.offline .machine-state")?.textContent ?? null;
    const set = (s: string) => {
      store.setHcData([], [{ name: "box3", state: s } as never]);
      sidebar.render();
    };
    set("unreachable");
    expect(state()).toBe("reconnecting…");
    store.setMachineAuthUrl("box3", "https://login.example/a");
    sidebar.render();
    expect(state()).toBe("login needed");
    set("connected");
    expect(state()).toBeNull();
    store.setHcData([], []);
    sidebar.el.remove();
  });

  it("keeps the agents of a machine that stops answering, marked offline", () => {
    const far = { address: "box2/t1", name: "far", state: "live", cwd: "/far", agent: "claude", status: "working" };
    const near = { address: "t1", name: "near", state: "live", cwd: "/near", agent: "claude", status: "working" };
    const sidebar = makeSidebar();
    const rows = () =>
      [...sidebar.el.querySelectorAll<HTMLElement>(".agent-row")]
        .map((r) => `${r.querySelector(".agent-name")!.textContent}${r.classList.contains("offline") ? " offline" : ""}`)
        .sort();
    const set = (terms: unknown[], state: string) => {
      store.setHcData(terms as never, [{ name: "box2", state } as never]);
      sidebar.render();
    };
    set([near, far], "connected");
    expect(rows()).toEqual(["far", "near"]);
    for (let i = 0; i < 2; i++) {
      set([near], "unreachable"); // hc lists no terminals of a machine it cannot reach
      expect(rows()).toEqual(["far offline", "near"]);
    }
    expect(sidebar.el.querySelector(".agent-row.offline .agent-age")!.textContent).toBe("offline");
    set([near, far], "connected");
    expect(rows()).toEqual(["far", "near"]);
    set([near], "connected"); // really closed there
    expect(rows()).toEqual(["near"]);
    store.setHcData([], []);
    sidebar.el.remove();
  });

  it("Memory is one row: status in the header, details on hover, click opens the Space", async () => {
    const at = Math.floor(Date.now() / 1000);
    const readSpy = vi.spyOn(api, "fileReadText").mockImplementation(async (path: string) =>
      path.endsWith("last-sync") ? `${at} ok` : "2026-12-16\n==========\n\n## demo\n- [10:51] claude@box: hi\n",
    );
    const syncSpy = vi.spyOn(api, "memorySync").mockResolvedValue(`${at} ok`);
    const listSpy = vi.spyOn(api, "listDir").mockResolvedValue(["2026-12-16.md"]);
    localStorage.removeItem("workbench.memorySeen");
    onOpenMemory.mockClear();
    store.setHcData([], [{ name: "peer", state: "connected" } as never]);
    const sidebar = createSidebar(callbacks());
    await new Promise((r) => setTimeout(r, 0));
    const mem = sidebar.el.querySelector<HTMLElement>(".rail-memory")!;
    const head = mem.querySelector<HTMLElement>(".rail-memory-head")!;
    expect(mem.children.length).toBe(1); // header only, no extra lines
    expect(mem.querySelector(".memory-status")!.textContent).toMatch(/^1 new · \d\d:\d\d$/);
    expect(head.title).toContain("Newest: [demo] 10:51 claude@box: hi");
    // Sync updates this machine, then every connected peer's copy, then this machine again.
    expect(syncSpy.mock.calls.map((c) => c[1])).toEqual(["box", "peer", "box"]);
    store.setHcData([], []);

    head.click();
    expect(onOpenMemory).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));
    // Opening the log counts as reading it: nothing is new afterwards.
    expect(mem.querySelector(".memory-status")!.textContent).toMatch(/^\d\d:\d\d$/);
    mem.querySelector<HTMLElement>(".memory-refresh-btn")!.click();
    expect(onOpenMemory).toHaveBeenCalledTimes(1); // refresh does not open the Space

    // Memory sits at the bottom: right below Agents, above Quotas.
    expect(mem.previousElementSibling?.classList.contains("rail-agents")).toBe(true);
    expect(mem.nextElementSibling?.classList.contains("rail-quota")).toBe(true);
    readSpy.mockRestore();
    syncSpy.mockRestore();
    listSpy.mockRestore();
  });

  it("reorders bottom sections by dragging a header, persists it, and does not toggle", () => {
    localStorage.removeItem("workbench.railSectionOrder");
    localStorage.removeItem("workbench.agentsCollapsed");
    const sidebar = makeSidebar();
    const order = () =>
      [...sidebar.el.children].map((c) => (c as HTMLElement).dataset.section).filter(Boolean);
    expect(order()).toEqual(["agents", "memory", "quotas"]);
    const quotas = sidebar.el.querySelector<HTMLElement>('[data-section="quotas"]')!;
    const agents = sidebar.el.querySelector<HTMLElement>('[data-section="agents"]')!;
    agents.getBoundingClientRect = () => ({ top: 100, height: 100 }) as DOMRect;
    sidebar.el.querySelector<HTMLElement>('[data-section="memory"]')!.getBoundingClientRect = () =>
      ({ top: 200, height: 100 }) as DOMRect;
    quotas.getBoundingClientRect = () => ({ top: 300, height: 50 }) as DOMRect;

    // Drag the Quotas header above Agents.
    const head = quotas.firstElementChild as HTMLElement;
    head.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientY: 310, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 110 }));
    window.dispatchEvent(new MouseEvent("mouseup"));
    head.click(); // the click after a drag must not toggle
    expect(order()).toEqual(["quotas", "agents", "memory"]);
    expect(JSON.parse(localStorage.getItem("workbench.railSectionOrder")!)).toEqual(["quotas", "agents", "memory"]);
    expect(agents.classList.contains("collapsed")).toBe(false);

    // A new sidebar restores the saved order.
    expect([...makeSidebar().el.children].map((c) => (c as HTMLElement).dataset.section).filter(Boolean)).toEqual([
      "quotas",
      "agents",
      "memory",
    ]);
    localStorage.removeItem("workbench.railSectionOrder");
  });

  it("Memory sync status line", () => {
    const now = new Date(2026, 11, 16, 12, 0);
    const at = Math.floor(new Date(2026, 11, 16, 11, 5).getTime() / 1000);
    expect(parseLastSync(`${at} ok`, now)).toMatchObject({ ok: true, text: "Synced 11:05" });
    expect(parseLastSync(`${at} error ssh: connect timed out`, now)).toMatchObject({
      ok: false,
      text: "Sync failed 11:05",
      reason: "ssh: connect timed out",
    });
    expect(parseLastSync("").text).toBe("Never synced");
  });
});

describe("agent rows", () => {
  it("keeps the pressed agent row until the click, although an update arrives meanwhile", async () => {
    const sp = store.addSpace("busy", null, "/busy");
    store.openTerminalPane({ spaceId: sp.id, title: "A", address: "ag1", machine: null, cwd: "/busy", isAgent: true, agent: "claude" });
    const view = store.viewsInSpace(sp.id)[0];
    const update = (turn: number) =>
      store.setHcData([{ address: "ag1", name: "a", state: "live", cwd: "/busy", agent: "claude", status: "working", turn }], []);
    update(1);
    const sidebar = makeSidebar();
    document.body.appendChild(sidebar.el);
    sidebar.render();
    const unsub = store.subscribe(() => sidebar.render());
    const row = () => [...sidebar.el.querySelectorAll<HTMLElement>(".agent-row")].find((r) => r.textContent!.includes("busy"))!;
    const other = store.addSpace("other", null, "/other");
    store.selectSpace(other.id);

    const pressed = row();
    pressed.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
    update(2);
    expect(row()).toBe(pressed);
    pressed.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
    pressed.click();
    expect(store.activeView()?.id).toBe(view.id);
    expect(row()).not.toBe(pressed);

    // Without a click, the delayed redraw still happens after the release.
    const again = row();
    again.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
    update(3);
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(row()).toBe(again);
    await new Promise((r) => setTimeout(r, 5));
    expect(row()).not.toBe(again);

    unsub();
    sidebar.el.remove();
    store.removeSpace(sp.id);
    store.removeSpace(other.id);
    store.setHcData([], []);
  });

  it("the quota section is an extension: off by default, and it comes and goes with the switch", () => {
    expect(quotaExtension.defaultEnabled).toBe(false);
    const sidebar = makeSidebar();
    const quota = () => sidebar.el.querySelector(".rail-quota");
    expect(quota()).not.toBeNull();
    extensions.setEnabled("quota", false);
    expect(quota()).toBeNull();
    extensions.setEnabled("quota", true);
    expect(quota()?.getAttribute("data-section")).toBe("quotas");
    expect(sidebar.el.lastElementChild?.classList.contains("rail-quota")).toBe(false); // above the footer
    sidebar.el.remove();
  });

  it("a section that fails to build does not stop the other sections", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const sidebar = makeSidebar();
    const offBad = registerRailSection({
      id: "bad",
      create: () => {
        throw new Error("boom");
      },
    });
    const good = document.createElement("div");
    good.className = "rail-good";
    good.append(document.createElement("div"));
    const offGood = registerRailSection({ id: "good", create: () => ({ el: good, dispose: () => {} }) });
    expect(sidebar.el.querySelector(".rail-good")).not.toBeNull();
    expect(sidebar.el.querySelector('[data-section="bad"]')).toBeNull();
    offGood();
    offBad();
    expect(sidebar.el.querySelector(".rail-good")).toBeNull();
    err.mockRestore();
    sidebar.el.remove();
  });
});
