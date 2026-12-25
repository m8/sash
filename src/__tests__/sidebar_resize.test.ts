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
    onQuickSpace: vi.fn(),
    onEditSpace: vi.fn(),
    onRemoveSpace: vi.fn(),
    onNewTerminal: vi.fn(),
    onNewAgent: vi.fn(),
    onOpenSettings: vi.fn(),
  };
}

describe("sidebar sections", () => {
  it("the + of a machine makes a Space at once, the + of the list opens the dialog", () => {
    const cbs = callbacks();
    const sidebar = createSidebar(cbs);
    store.setHcData([], [{ name: "box3", state: "connected" } as never]);
    sidebar.render();
    const plus = [...sidebar.el.querySelectorAll<HTMLButtonElement>(".machine-group .section-add")];
    plus.forEach((b) => b.click());
    expect(cbs.onQuickSpace.mock.calls).toEqual([[null], ["box3"]]);
    expect(cbs.onNewSpace).not.toHaveBeenCalled();
    sidebar.el.querySelector<HTMLButtonElement>(".rail-top-head .section-add")!.click();
    expect(cbs.onNewSpace).toHaveBeenCalledTimes(1);
    store.setHcData([], []);
    sidebar.el.remove();
  });

  it("each home Space is a new one with its own name", () => {
    const made = [store.addHomeSpace(null, "/home/dev"), store.addHomeSpace(null, "/home/dev"), store.addHomeSpace("box3", "/home/dev")];
    expect(made.map((sp) => [sp.name, sp.machine, sp.cwd])).toEqual([
      ["space", null, "/home/dev"],
      ["space 2", null, "/home/dev"],
      ["space", "box3", "~"],
    ]);
    expect(store.activeSpace().id).toBe(made[2].id);
    made.forEach((sp) => store.removeSpace(sp.id));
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
    const sp = store.addSpace("far", "box2", "/far");
    const far = { address: "box2/t1", name: "far", state: "live", cwd: "/far", agent: "claude", status: "working" };
    const sidebar = makeSidebar();
    const working = () => sidebar.el.querySelector(`[data-space-id="${sp.id}"] .space-swatch.working`) !== null;
    const set = (terms: unknown[], state: string) => {
      store.setHcData(terms as never, [{ name: "box2", state } as never]);
      sidebar.render();
    };
    set([far], "connected");
    expect(working()).toBe(true);
    for (let i = 0; i < 2; i++) {
      set([], "unreachable"); // hc lists no terminals of a machine it cannot reach
      expect(store.state.terminals.map((t) => t.offline)).toEqual([true]);
      expect(working()).toBe(false); // only the last known state
    }
    set([far], "connected");
    expect(working()).toBe(true);
    set([], "connected"); // really closed there
    expect(store.state.terminals).toEqual([]);
    store.removeSpace(sp.id);
    store.setHcData([], []);
    sidebar.el.remove();
  });

  it("Memory is one row: quiet while the sync works, says when it fails, click opens the Space", async () => {
    const at = Math.floor(Date.now() / 1000);
    const syncSpy = vi.spyOn(api, "memorySync").mockResolvedValue(`${at} ok`);
    onOpenMemory.mockClear();
    store.setHcData([], [{ name: "peer", state: "connected" } as never]);
    const sidebar = createSidebar(callbacks());
    const settle = () => new Promise((r) => setTimeout(r, 0));
    await settle();
    const mem = sidebar.el.querySelector<HTMLElement>(".rail-memory")!;
    const head = mem.querySelector<HTMLElement>(".rail-memory-head")!;
    const status = mem.querySelector(".memory-status")!;
    expect(mem.children.length).toBe(1); // header only, no extra lines
    expect(status.textContent).toBe("");
    expect(head.title).toMatch(/^Synced \d\d:\d\d\n/);
    // Sync updates this machine, then every connected peer's copy, then this machine again.
    expect(syncSpy.mock.calls.map((c) => c[1])).toEqual(["box", "peer", "box"]);
    store.setHcData([], []);

    head.click();
    expect(onOpenMemory).toHaveBeenCalledTimes(1);
    syncSpy.mockResolvedValue(`${at} error no network`);
    mem.querySelector<HTMLElement>(".memory-refresh-btn")!.click();
    await settle();
    expect(onOpenMemory).toHaveBeenCalledTimes(1); // the button does not open the Space
    expect(status.textContent).toBe("Sync failed");
    expect(head.title).toContain("no network");
    syncSpy.mockResolvedValue(`${at - 3 * 86400} error old`);
    mem.querySelector<HTMLElement>(".memory-refresh-btn")!.click();
    await settle();
    expect(status.textContent).toBe("Sync failed"); // without the date
    syncSpy.mockResolvedValue("0 error never synced");
    mem.querySelector<HTMLElement>(".memory-refresh-btn")!.click();
    await settle();
    expect(status.textContent).toBe("Never synced");

    // Memory sits at the bottom, between the Extensions row and Quotas, and both rows end with their refresh icon.
    expect(mem.previousElementSibling?.textContent).toMatch(/^Extensions/);
    const quota = mem.nextElementSibling!;
    expect(quota.classList.contains("rail-quota")).toBe(true);
    expect(head.lastElementChild?.classList.contains("memory-refresh-btn")).toBe(true);
    expect(quota.querySelector(".rail-quota-head")!.lastElementChild?.classList.contains("quota-refresh-btn")).toBe(true);
    syncSpy.mockRestore();
  });

  it("reorders bottom sections by dragging a header, persists it, and does not toggle", () => {
    localStorage.removeItem("workbench.railSectionOrder");
    const sidebar = makeSidebar();
    const order = () =>
      [...sidebar.el.children].map((c) => (c as HTMLElement).dataset.section).filter(Boolean);
    expect(order()).toEqual(["memory", "quotas"]);
    const quotas = sidebar.el.querySelector<HTMLElement>('[data-section="quotas"]')!;
    sidebar.el.querySelector<HTMLElement>('[data-section="memory"]')!.getBoundingClientRect = () =>
      ({ top: 200, height: 100 }) as DOMRect;
    quotas.getBoundingClientRect = () => ({ top: 300, height: 50 }) as DOMRect;

    // Drag the Quotas header above Memory.
    const head = quotas.firstElementChild as HTMLElement;
    const before = quotas.className;
    head.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientY: 310, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 210 }));
    window.dispatchEvent(new MouseEvent("mouseup"));
    head.click(); // the click after a drag must not toggle
    expect(order()).toEqual(["quotas", "memory"]);
    expect(quotas.className).toBe(before);

    // A new sidebar restores the saved order, also one saved when there was still an Agents section.
    localStorage.setItem("workbench.railSectionOrder", '["quotas","agents","memory"]');
    expect([...makeSidebar().el.children].map((c) => (c as HTMLElement).dataset.section).filter(Boolean)).toEqual([
      "quotas",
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

describe("Space rows", () => {
  it("keeps the pressed row until the click, although an update arrives meanwhile", async () => {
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
    const row = () => sidebar.el.querySelector<HTMLElement>(`[data-space-id="${sp.id}"]`)!;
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

  it("Settings is the last row: one click opens it once, on the row or on its icon", () => {
    const cbs = callbacks();
    const sidebar = createSidebar(cbs);
    const row = sidebar.el.lastElementChild as HTMLElement;
    expect(row.textContent).toBe("Settings");
    row.click();
    row.querySelector("button")!.click();
    expect(cbs.onOpenSettings).toHaveBeenCalledTimes(2);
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
