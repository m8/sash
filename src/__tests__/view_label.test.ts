import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import type { HcTerminal } from "../api";
import type { LayoutNode, PaneModel, ViewModel } from "../store";
import { viewIcons, viewName, viewStage } from "../ui/view_label";

const term = (id: string, isAgent: boolean): PaneModel => ({
  id, type: "terminal", title: isAgent ? "Claude" : "atlas", address: id, machine: null, cwd: "/home/dev/atlas", isAgent, agent: isAgent ? "claude" : null,
});
const docs: PaneModel = {
  id: "d", type: "docs", activeDocId: "2",
  docs: ["a.ts", "b.ts"].map((title, i) => ({ id: String(i + 1), kind: "editor", title, path: `/${title}`, machine: null })),
};
const view = (name: string, ...panes: PaneModel[]): ViewModel => ({
  id: "v", spaceId: "s", name, activePaneId: null, explorerMode: null,
  panes: Object.fromEntries(panes.map((p) => [p.id, p])),
  root: panes.map((p): LayoutNode => ({ kind: "leaf", paneId: p.id })).reduceRight<LayoutNode | null>(
    (b, a) => (b ? { kind: "split", id: a.kind, dir: "row", ratio: 0.5, a, b } : a), null),
});
const live = (address: string, over: Partial<HcTerminal> = {}): HcTerminal => ({ address, state: "live", ...over });

describe("View tab", () => {
  it("is named after the agent's task, then the open file, then the folder", () => {
    const task = [live("t1", { title: "✳ undo close" }), live("t2", { foreground: { cwd: "/home/dev/atlas/src/" } })];
    expect(viewName(view("Main", term("t2", false), docs, term("t1", true)), task)).toBe("Claude: undo close");
    expect(viewName(view("Main", term("t1", true)), [live("t1", { title: "Claude Code" })])).toBe("Claude");
    expect(viewName(view("View 2", term("t2", false), docs), task)).toBe("b.ts");
    expect(viewName(view("Shell", term("t2", false)), task)).toBe("src");
    expect(viewName(view("Main"), task)).toBe("Main");
  });

  it("keeps a name the user gave", () => {
    expect(viewName(view("release", term("t1", true)), [live("t1", { title: "undo close" })])).toBe("release");
  });

  it("shows one icon per pane, in layout order", () => {
    expect(viewIcons(view("Main", docs, term("t1", true), term("t2", false)))).toEqual(["files", "agent", "terminal"]);
  });

  it("marks waiting before working before finished", () => {
    const v = view("Main", term("t1", true), term("t2", true));
    const stage = (a: string, b: string, unseen = true) =>
      viewStage(v, [live("t1", { status: a }), live("t2", { status: b })], (t) => unseen && t.status === "done");
    expect(stage("working", "blocked")).toBe("blocked");
    expect(stage("done", "working")).toBe("working");
    expect(stage("done", "idle")).toBe("done");
    expect(stage("done", "idle", false)).toBe("");
  });
});
