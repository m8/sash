import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import type { HcTerminal } from "../api";
import { store } from "../store";
import { createSidebar, spaceNews } from "../ui/sidebar";

const agent = (address: string, status: string, over: Partial<HcTerminal> = {}): HcTerminal => ({
  address, state: "live", agent: "claude-code", status, turn: 1, ...over,
});
const news = (...ts: HcTerminal[]) => spaceNews(ts, (t) => t.status === "done", () => "4m");

describe("news of a Space", () => {
  it("shows the most urgent state and counts all agents with news", () => {
    const w = agent("t1", "working", { title: "✳ undo close" });
    expect(news(w)).toEqual({ stage: "working", text: "undo close", count: 1 });
    expect(news(w, agent("t2", "blocked"), agent("t3", "idle"))).toEqual({ stage: "blocked", text: "Waiting for you", count: 2 });
    expect(news(agent("t2", "done"))).toEqual({ stage: "done", text: "Finished 4m ago", count: 1 });
    expect(news(agent("t3", "idle"))).toBeNull();
    expect(news(agent("t1", "working", { offline: true }))).toBeNull(); // only the last known state
  });
});

describe("Space rows", () => {
  beforeEach(() => localStorage.clear());
  it("show working, then finished until the Space is opened", () => {
    const a = store.addSpace("atlas", null, "/home/dev/atlas");
    store.openTerminalPane({ spaceId: a.id, title: "Claude", address: "t1", machine: null, cwd: "/home/dev/atlas", isAgent: true });
    const b = store.addSpace("birch", null, "/home/dev/birch");
    store.selectSpace(b.id);
    const bar = createSidebar({} as Parameters<typeof createSidebar>[0]);
    const row = () => bar.el.querySelector<HTMLElement>(`[data-space-id="${a.id}"]`)!;
    const show = (t: HcTerminal) => {
      store.setHcData([t], []);
      bar.render();
    };
    show(agent("t1", "working", { title: "fix the count" }));
    expect(row().querySelector(".space-swatch.working")).not.toBeNull();
    expect(row().querySelector(".space-news")!.textContent).toBe("fix the count");
    show(agent("t1", "done"));
    expect(row().querySelector(".space-news")!.textContent).toBe("Finished just now");
    store.selectSpace(a.id);
    bar.render();
    expect(row().querySelector(".space-swatch.done, .space-news")).toBeNull(); // in the same draw, not the next one
  });
});
