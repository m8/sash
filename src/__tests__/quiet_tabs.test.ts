import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import type { HcTerminal } from "../api";
import { store } from "../store";
import { noteViews, openQuietModal, quietSince, quietViews, QUIET_MS } from "../ui/quiet_tabs";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const term = (over: Partial<HcTerminal>): HcTerminal => ({ address: "t1", state: "live", agent: "claude-code", status: "idle", ...over });
const viewOf = (address: string) => store.state.views.find((v) => Object.values(v.panes).some((p) => p.type === "terminal" && p.address === address))!;

describe("quiet tabs", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    store.state.views = [];
    const sp = store.addSpace("atlas", null, "/home/dev/atlas");
    store.openTerminalPane({ spaceId: sp.id, title: "Claude", address: "t1", machine: null, cwd: "/home/dev/atlas", isAgent: true });
    store.addSpace("birch", null, "/home/dev/birch"); // another View is in front now
    noteViews(T0);
  });
  const since = (t: HcTerminal, now: number) => {
    store.setHcData([t], [], true);
    return quietSince(viewOf("t1"), now);
  };

  it("needs two hours without a look and without work", () => {
    expect(since(term({}), T0 + QUIET_MS - 1)).toBeNull();
    expect(since(term({}), T0 + QUIET_MS)).toBe(T0);
    // the agent finished an hour after the last look
    expect(since(term({ status: "done", status_ms: T0 + HOUR }), T0 + QUIET_MS)).toBeNull();
    expect(since(term({ status: "done", status_ms: T0 + HOUR }), T0 + 3 * HOUR)).toBe(T0 + HOUR);
    expect(since(term({ status: "blocked" }), T0 + QUIET_MS)).toBe(T0); // it waits, nothing happens
  });

  it("is never quiet while something runs, or when that is not known", () => {
    const late = T0 + 9 * HOUR;
    expect(since(term({ status: "working" }), late)).toBeNull();
    expect(since(term({ agent: "make", status: null }), late)).toBeNull(); // a program in a shell
    expect(since(term({ offline: true }), late)).toBeNull();
    expect(since(term({ agent: "zsh", status: null }), late)).toBe(T0);
    store.setHcData([term({}), term({ address: "t2", parent: "t1", status: "working" })], [], true);
    expect(quietSince(viewOf("t1"), late)).toBeNull(); // an agent it started still works
    store.setHcData([], [], true);
    expect(quietSince(viewOf("t1"), late)).toBeNull(); // hc has not answered
  });

  it("starts again after a look, and after a program ended", () => {
    store.setHcData([term({ agent: "make", status: null })], [], true);
    noteViews(T0 + 5 * HOUR);
    expect(since(term({ agent: "zsh", status: null }), T0 + 6 * HOUR)).toBeNull();
    expect(since(term({ agent: "zsh", status: null }), T0 + 7 * HOUR)).toBe(T0 + 5 * HOUR);
    const v = viewOf("t1");
    store.selectView(v.id);
    noteViews(T0 + 8 * HOUR);
    expect(quietSince(v, T0 + 20 * HOUR)).toBeNull(); // in front
  });

  it("lists them for review, and goes away with the last one", () => {
    store.setHcData([term({ status: "blocked" })], [], true);
    vi.spyOn(Date, "now").mockReturnValue(T0 + 3 * HOUR);
    expect(quietViews().map((q) => q.view.id)).toEqual([viewOf("t1").id]);
    const closeView = vi.fn((id: string) => store.closeView(id));
    openQuietModal({ isUnseen: () => false, closeView });
    const row = document.querySelector(".quiet-row")!;
    expect(row.textContent).toBe("ClaudeWaiting for you · atlas3h");
    row.querySelector("button")!.click();
    expect(closeView).toHaveBeenCalledOnce();
    expect(document.querySelector(".quiet-modal")).toBeNull();
    vi.mocked(Date.now).mockRestore();
  });
});
